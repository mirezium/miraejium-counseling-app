import { AUDIO_EXTENSIONS, TEXT_EXTENSIONS, ALLOWED_EMAIL_DOMAIN } from './config.js?v=20261221g';
import {
  buildWordDocumentHtml,
  buildWordFileName,
  extractRecordFromWordHtml,
} from './printTemplate.js?v=20261221g';
import { normalizeClientList } from './record.js?v=20261221g';
import { isDocxFile, extractDocxText } from './transcriptImport.js?v=20261221g';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
// 주의: auth/drive(전체) 스코프를 유지하는 이유 — 이 앱은 앱이 만들지 않은
// 기존 공유폴더의 녹음·텍스트·일지를 탐색/열람해야 한다. drive.file 스코프는
// 앱이 만들었거나 Picker로 사용자가 연 파일만 접근할 수 있어 기존 공유폴더
// 탐색이 깨진다. 대신 폴더 확정 실패 시 전체 탐색으로 폴백하지 않고 중단하며
// (fail-closed), Workspace 내부 전용 OAuth 앱 + 폴더 ACL 최소권한이 전제다.
// 프로필 스코프는 이름 표시에만 쓰여 제거했다(이메일만 요청).
const DRIVE_SCOPES =
  'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email';
const CLIENTS_SYNC_FILENAME = '_miraejium_clients.json';

let accessToken = null;
let tokenExpiresAt = 0;
let tokenClient = null;
let activeClientId = '';

/**
 * 구글 드라이브 폴더 URL 또는 순수 폴더 ID에서 ID 추출
 */
export function extractFolderId(rawInput) {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return '';
  const folderMatch = /\/folders\/([a-zA-Z0-9_-]+)/.exec(trimmed);
  if (folderMatch) return folderMatch[1];
  const idParamMatch = /[?&]id=([a-zA-Z0-9_-]+)/.exec(trimmed);
  if (idParamMatch) return idParamMatch[1];
  return trimmed;
}

export function isDriveAuthenticated() {
  return Boolean(accessToken && Date.now() < tokenExpiresAt - 15000);
}

export function clearDriveAuth() {
  if (accessToken && window.google?.accounts?.oauth2?.revoke) {
    window.google.accounts.oauth2.revoke(accessToken, () => {});
  }
  accessToken = null;
  tokenExpiresAt = 0;
}

export function isAllowedStaffEmail(email, allowedDomain = ALLOWED_EMAIL_DOMAIN) {
  const normalized = (email || '').trim().toLowerCase();
  const domain = (allowedDomain || '').trim().toLowerCase();
  if (!normalized || !domain) return false;
  return normalized.endsWith(`@${domain}`);
}

/**
 * Google Identity Services OAuth 2.0 토큰 요청 + @mirezium.com 직원 도메인 검증
 */
export function authenticateDrive(
  clientId,
  { prompt = 'select_account', allowedDomain = ALLOWED_EMAIL_DOMAIN } = {}
) {
  return new Promise((resolve, reject) => {
    if (!clientId) {
      reject(new Error('설정에서 Google OAuth Client ID를 먼저 입력해 주세요.'));
      return;
    }
    if (!window.google?.accounts?.oauth2) {
      reject(new Error('Google 로그인 스크립트를 불러오는 중입니다. 인터넷 연결을 확인 후 다시 시도해 주세요.'));
      return;
    }

    if (!tokenClient || activeClientId !== clientId) {
      activeClientId = clientId;
      tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPES,
        hd: allowedDomain,
        callback: () => {},
      });
    }

    tokenClient.callback = async (resp) => {
      if (resp.error) {
        reject(new Error(resp.error_description || resp.error));
        return;
      }
      accessToken = resp.access_token;
      tokenExpiresAt = Date.now() + (Number(resp.expires_in || 3600) * 1000);
      try {
        const userInfo = await fetchGoogleUserInfo();
        const email = (userInfo.email || '').trim();
        const verified = userInfo.verified_email === true;
        const hdOk = (userInfo.hd || '').trim().toLowerCase() === allowedDomain.toLowerCase();

        if (!verified || !hdOk || !isAllowedStaffEmail(email, allowedDomain)) {
          clearDriveAuth();
          reject(
            new Error(
              `접근 권한이 없습니다 (${email || '이메일 확인 불가'}). @${allowedDomain} 직원 계정으로만 로그인할 수 있습니다.`
            )
          );
          return;
        }

        resolve({
          token: accessToken,
          email,
          name: (userInfo.name || '').trim(),
          hd: (userInfo.hd || '').trim(),
        });
      } catch (err) {
        clearDriveAuth();
        reject(new Error(`계정 정보 확인에 실패했습니다: ${err.message}`));
      }
    };

    tokenClient.error_callback = (err) => {
      reject(new Error(err?.message || '구글 로그인 창이 닫혔거나 인증에 실패했습니다.'));
    };

    tokenClient.requestAccessToken({ prompt });
  });
}

async function driveFetch(url, options = {}) {
  if (!accessToken) {
    throw new Error('먼저 상단의 [드라이브 연결] 버튼을 눌러 로그인해 주세요.');
  }
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${accessToken}`);
  const resp = await fetch(url, { ...options, headers });
  if (!resp.ok) {
    // 오류 본문에 파일명 등 메타데이터가 섞일 수 있어 그대로 표시하지 않는다.
    const err = new Error(`구글 드라이브 요청 오류 (${resp.status})`);
    err.status = resp.status;
    throw err;
  }
  return resp;
}

async function fetchGoogleUserInfo() {
  const resp = await driveFetch('https://www.googleapis.com/oauth2/v2/userinfo');
  return resp.json();
}

export function classifyDriveFile(file) {
  const nameLower = (file.name || '').toLowerCase();
  const mimeLower = (file.mimeType || '').toLowerCase();

  if (mimeLower === 'application/vnd.google-apps.folder') {
    return 'folder';
  }
  if (
    file.appProperties?.miraejiumType === 'counseling_log' ||
    (nameLower.startsWith('상담일지_') && (nameLower.endsWith('.doc') || nameLower.endsWith('.json')))
  ) {
    return 'logs';
  }
  if (
    mimeLower.startsWith('audio/') ||
    AUDIO_EXTENSIONS.some((ext) => nameLower.endsWith(ext))
  ) {
    return 'audio';
  }
  if (
    mimeLower === 'application/vnd.google-apps.document' ||
    mimeLower === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mimeLower.startsWith('text/') ||
    TEXT_EXTENSIONS.some((ext) => nameLower.endsWith(ext))
  ) {
    return 'text';
  }
  return 'other';
}

function escapeDriveQueryValue(val) {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'");
}

function normalizeFolderKey(val) {
  return String(val || '').replace(/\s+/g, '').toLowerCase();
}

async function listChildFolders(parentIds = [], { driveId = '' } = {}) {
  const qParts = ['trashed = false', "mimeType = 'application/vnd.google-apps.folder'"];
  if (parentIds && parentIds.length > 0) {
    const parentClause = parentIds.map((pid) => `'${pid}' in parents`).join(' or ');
    qParts.push(`(${parentClause})`);
  }

  const params = new URLSearchParams({
    q: qParts.join(' and '),
    pageSize: '200',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    fields: 'files(id,name,driveId,parents)',
  });
  if (driveId) {
    params.set('corpora', 'drive');
    params.set('driveId', driveId);
  } else {
    params.set('corpora', 'allDrives');
  }

  const resp = await driveFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
  const data = await resp.json();
  return data.files || [];
}

function matchFoldersByName(folders, targetSegment) {
  const exactTrimmed = targetSegment.trim();
  const exactHits = folders.filter((f) => (f.name || '').trim() === exactTrimmed);
  if (exactHits.length > 0) return exactHits;

  const targetKey = normalizeFolderKey(exactTrimmed);
  return folders.filter((f) => normalizeFolderKey(f.name) === targetKey);
}

/**
 * 공유드라이브 -> Google 프로그램 -> 상담일지 폴더 ID 자동 탐색
 */
export async function resolveSharedFolderPath(pathSegments = ['Google 프로그램', '상담일지']) {
  if (!Array.isArray(pathSegments) || pathSegments.length === 0) return null;

  const cleanedSegments = pathSegments
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  if (
    cleanedSegments.length > 1 &&
    (cleanedSegments[0] === '공유드라이브' || cleanedSegments[0] === '공유 드라이브')
  ) {
    cleanedSegments.shift();
  }
  if (cleanedSegments.length === 0) return null;

  let sharedDrives = [];
  try {
    const drivesResp = await driveFetch(`${DRIVE_API_BASE}/drives?pageSize=100`);
    const drivesData = await drivesResp.json();
    sharedDrives = drivesData.drives || [];
  } catch {
    sharedDrives = [];
  }

  // 1) 첫 번째 세그먼트가 공유 드라이브 자체 이름인 경우 (예: 공유드라이브 'Google 프로그램' > 폴더 '상담일지')
  const matchedDrive = sharedDrives.find(
    (d) => normalizeFolderKey(d.name) === normalizeFolderKey(cleanedSegments[0])
  );

  if (matchedDrive) {
    let parentId = matchedDrive.id;
    const walkedNames = [matchedDrive.name];
    let ok = true;

    for (let i = 1; i < cleanedSegments.length; i++) {
      const children = await listChildFolders([parentId], { driveId: matchedDrive.id });
      const hits = matchFoldersByName(children, cleanedSegments[i]);
      if (hits.length !== 1) {
        // 없거나 같은 이름이 여러 개면 임의로 고르지 않는다.
        ok = false;
        break;
      }
      parentId = hits[0].id;
      walkedNames.push(hits[0].name);
    }

    if (ok) {
      return {
        id: parentId,
        name: walkedNames[walkedNames.length - 1],
        pathLabel: `공유드라이브 > ${walkedNames.join(' > ')}`,
      };
    }
  }

  // 2) 임의의 공유 드라이브 내부 루트 폴더에서 순차 탐색 (예: 공유드라이브 > 'Google 프로그램' > '상담일지')
  const driveMatches = [];
  for (const drive of sharedDrives) {
    let currentParents = [drive.id];
    const walkedNames = [];
    let ok = true;

    for (const seg of cleanedSegments) {
      const children = await listChildFolders(currentParents, { driveId: drive.id });
      const hits = matchFoldersByName(children, seg);
      if (hits.length === 0) {
        ok = false;
        break;
      }
      currentParents = hits.map((h) => h.id);
      walkedNames.push(hits[0].name);
    }

    if (ok && currentParents.length === 1) {
      driveMatches.push({
        id: currentParents[0],
        name: walkedNames[walkedNames.length - 1],
        pathLabel: `공유드라이브(${drive.name}) > ${walkedNames.join(' > ')}`,
      });
    }
  }
  if (driveMatches.length === 1) return driveMatches[0];
  if (driveMatches.length > 1) return null; // 어느 공유드라이브인지 모호하면 중단

  // 3) 전체 드라이브 폴더 계층(공유 드라이브 깊은 하위 폴더 또는 내 드라이브)에서 순차 탐색
  let currentParents = null;
  const walkedNames = [];

  for (const seg of cleanedSegments) {
    let candidates = [];
    if (currentParents) {
      candidates = await listChildFolders(currentParents);
    } else {
      const escaped = escapeDriveQueryValue(seg);
      const exactParams = new URLSearchParams({
        q: `trashed = false and mimeType = 'application/vnd.google-apps.folder' and name = '${escaped}'`,
        corpora: 'allDrives',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        pageSize: '50',
        fields: 'files(id,name,driveId,parents)',
      });
      const resp = await driveFetch(`${DRIVE_API_BASE}/files?${exactParams.toString()}`);
      const data = await resp.json();
      candidates = data.files || [];

    }

    const hits = matchFoldersByName(candidates, seg);
    if (hits.length === 0) {
      return null;
    }
    // 공유 드라이브(driveId 보유)에 속한 폴더를 우선 선택
    hits.sort((a, b) => Number(Boolean(b.driveId)) - Number(Boolean(a.driveId)));
    currentParents = hits.map((h) => h.id);
    walkedNames.push(hits[0].name);
  }

  if (!currentParents || currentParents.length !== 1) {
    // 같은 이름 폴더가 여러 개면 관리자가 폴더 URL을 직접 지정해야 한다.
    return null;
  }
  return {
    id: currentParents[0],
    name: walkedNames[walkedNames.length - 1],
    pathLabel: `공유드라이브 > ${walkedNames.join(' > ')}`,
  };
}

/**
 * 시설 구글 드라이브 폴더 내 녹음 / 텍스트 / 저장된 상담일지 / 하위 폴더 목록 조회
 */
export async function listDriveFiles({
  folderId = '',
  filter = 'all',
  queryText = '',
  includeFolders = true,
} = {}) {
  const cleanFolderId = extractFolderId(folderId);
  if (!cleanFolderId) {
    throw new Error(
      '조회할 폴더가 확정되지 않아 전체 드라이브 탐색을 중단했습니다. [설정 / 보안]에서 폴더 URL을 확인해 주세요.'
    );
  }
  const qParts = ['trashed = false'];

  if (!includeFolders) {
    qParts.push("mimeType != 'application/vnd.google-apps.folder'");
  }
  if (cleanFolderId) {
    qParts.push(`'${cleanFolderId}' in parents`);
  }
  if (queryText.trim()) {
    const escaped = escapeDriveQueryValue(queryText.trim());
    qParts.push(`name contains '${escaped}'`);
  }

  const params = new URLSearchParams({
    q: qParts.join(' and '),
    pageSize: '200',
    orderBy: 'folder,modifiedTime desc',
    corpora: 'allDrives',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,appProperties,parents)',
  });

  const allFiles = [];
  for (let page = 0; page < 5; page++) {
    const resp = await driveFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
    const data = await resp.json();
    allFiles.push(...(data.files || []));
    if (!data.nextPageToken) break;
    params.set('pageToken', data.nextPageToken);
  }
  const files = allFiles.map((file) => ({
    ...file,
    category: classifyDriveFile(file),
  }));

  return files.filter((f) => {
    if (f.category === 'folder') {
      return includeFolders && !queryText.trim();
    }
    if (filter === 'all') {
      return f.category === 'audio' || f.category === 'text';
    }
    return f.category === filter;
  });
}

/**
 * 구글 드라이브 파일 다운로드 (오디오 Blob 또는 텍스트 문자열)
 * - Google Docs 문서인 경우 text/plain으로 export
 */
export async function downloadDriveFile(file) {
  if (file.mimeType === 'application/vnd.google-apps.document') {
    const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}/export?mimeType=text/plain&supportsAllDrives=true`;
    const resp = await driveFetch(url);
    const text = await resp.text();
    return { kind: 'text', text, fileName: `${file.name}.txt` };
  }

  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`;
  const resp = await driveFetch(url);
  const category = classifyDriveFile(file);

  if (category === 'audio') {
    const blob = await resp.blob();
    return { kind: 'audio', blob, fileName: file.name, mimeType: file.mimeType || blob.type };
  }

  if (category === 'text' && isDocxFile(file.name, file.mimeType)) {
    const text = await extractDocxText(await resp.arrayBuffer());
    return { kind: 'text', text, fileName: file.name };
  }

  const text = await resp.text();
  if (category === 'logs') {
    const embedded = extractRecordFromWordHtml(text);
    if (embedded) {
      return { kind: 'log', json: embedded, fileName: file.name };
    }
    try {
      return { kind: 'log', json: JSON.parse(text), fileName: file.name };
    } catch {
      throw new Error('이 워드 파일에는 앱 편집 데이터가 포함되어 있지 않아 텍스트로만 확인할 수 있습니다.');
    }
  }
  return { kind: 'text', text, fileName: file.name };
}

/**
 * Multipart upload로 파일 생성/업데이트 (JSON 또는 Word .doc)
 */
async function upsertDriveFile({
  fileId = '',
  name,
  folderId = '',
  mimeType = 'application/json',
  contentText = '',
  appProperties = {},
  removeParentIds = [],
}) {
  const cleanFolderId = extractFolderId(folderId);
  const metadata = {
    name,
    mimeType,
    appProperties,
  };
  if (!fileId) {
    if (!cleanFolderId) {
      throw new Error('저장 폴더가 확정되지 않아 루트 저장을 중단했습니다.');
    }
    metadata.parents = [cleanFolderId];
  }

  const boundary = `-------miraejium_${Date.now()}`;
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${mimeType}; charset=UTF-8`,
    '',
    contentText,
    `--${boundary}--`,
  ].join('\r\n');

  let moveQuery = '';
  if (fileId && cleanFolderId) {
    moveQuery = `&addParents=${encodeURIComponent(cleanFolderId)}`;
    if (removeParentIds.length) {
      moveQuery += `&removeParents=${removeParentIds.map(encodeURIComponent).join(',')}`;
    }
  }
  const baseUrl = fileId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(fileId)}?uploadType=multipart&supportsAllDrives=true&fields=id,name,modifiedTime,parents${moveQuery}`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,modifiedTime,parents`;

  const resp = await driveFetch(baseUrl, {
    method: fileId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  return resp.json();
}

/** 지정 폴더 아래 연도(YYYY) 하위폴더를 찾거나 만든다. 모호하면 중단한다. */
async function ensureYearFolder(parentFolderId, year) {
  const params = new URLSearchParams({
    q: `trashed = false and mimeType = 'application/vnd.google-apps.folder' and '${parentFolderId}' in parents and name = '${year}'`,
    corpora: 'allDrives',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    pageSize: '10',
    fields: 'files(id,name)',
  });
  const resp = await driveFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
  const data = await resp.json();
  const hits = data.files || [];
  if (hits.length > 1) {
    throw new Error(`연도 폴더(${year})가 여러 개 있어 저장을 중단했습니다. 드라이브에서 중복 폴더를 정리해 주세요.`);
  }
  if (hits.length === 1) return hits[0].id;
  const createResp = await driveFetch(`${DRIVE_API_BASE}/files?supportsAllDrives=true`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: year,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentFolderId],
    }),
  });
  const created = await createResp.json();
  if (!created.id) throw new Error('연도 폴더를 만들지 못해 저장을 중단했습니다.');
  return created.id;
}

async function findExistingLogFile(recordId, folderIds) {
  if (!recordId) return null;
  const parentClause = folderIds.filter(Boolean).map((id) => `'${id}' in parents`).join(' or ');
  const q = [
    'trashed = false',
    `appProperties has { key='miraejiumRecordId' and value='${escapeDriveQueryValue(recordId)}' }`,
    parentClause ? `(${parentClause})` : '',
  ].filter(Boolean).join(' and ');
  const params = new URLSearchParams({
    q,
    corpora: 'allDrives',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    pageSize: '5',
    fields: 'files(id,name,modifiedTime,parents)',
  });
  const resp = await driveFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
  const data = await resp.json();
  const hits = data.files || [];
  if (hits.length > 1) {
    throw new Error('같은 일지의 드라이브 파일이 여러 개 있어 저장을 중단했습니다. 드라이브에서 중복 파일을 정리해 주세요.');
  }
  return hits[0] || null;
}

async function fetchFileModifiedTime(fileId) {
  const resp = await driveFetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,modifiedTime,parents&supportsAllDrives=true`
  );
  return resp.json();
}

/**
 * 완성된 상담일지를 상담일지/YYYY 폴더에 Word(.doc)로 저장.
 * - 원문은 includeRaw를 명시한 경우에만 내장 데이터에 포함
 * - 같은 레코드 ID의 기존 파일을 찾아 중복 생성을 막고, 수정 충돌을 검사
 */
export async function saveCounselingLogToDrive(
  logRecord,
  saveFolderId,
  { includeRaw = false, force = false } = {}
) {
  const cleanFolderId = extractFolderId(saveFolderId);
  if (!cleanFolderId) {
    throw new Error(
      "저장할 대상 폴더(공유드라이브 > Google 프로그램 > 상담일지)를 찾지 못했습니다. 드라이브 공유 권한을 확인하거나 [설정 / 보안]에서 폴더 URL을 직접 입력해 주세요."
    );
  }
  const year = /^\d{4}/.test(logRecord.date || '') ? logRecord.date.slice(0, 4) : String(new Date().getFullYear());
  const yearFolderId = await ensureYearFolder(cleanFolderId, year);

  let targetFileId = '';
  let existingModifiedTime = '';
  if (logRecord.driveFileId) {
    targetFileId = logRecord.driveFileId;
  } else {
    const existing = await findExistingLogFile(logRecord.id, [yearFolderId, cleanFolderId]);
    if (existing) {
      targetFileId = existing.id;
      existingModifiedTime = existing.modifiedTime || '';
    }
  }
  let removeParentIds = [];
  if (targetFileId) {
    try {
      const remote = await fetchFileModifiedTime(targetFileId);
      existingModifiedTime = remote.modifiedTime || existingModifiedTime;
      removeParentIds = (remote.parents || []).filter((pid) => pid !== yearFolderId);
    } catch (err) {
      if (err.status !== 404) throw err;
      // 기록된 파일이 삭제된 경우: 같은 레코드 ID의 다른 파일을 찾고, 없으면 새로 만든다.
      targetFileId = '';
      existingModifiedTime = '';
      const existing = await findExistingLogFile(logRecord.id, [yearFolderId, cleanFolderId]);
      if (existing) {
        targetFileId = existing.id;
        existingModifiedTime = existing.modifiedTime || '';
        removeParentIds = (existing.parents || []).filter((pid) => pid !== yearFolderId);
      }
    }
  }
  if (targetFileId && !force) {
    const expected = logRecord.driveModifiedTime || '';
    // 수정 시각을 모르는 기존 파일을 찾은 경우도 덮어쓰기 전에 확인한다.
    if (!expected || (existingModifiedTime && expected !== existingModifiedTime)) {
      const err = new Error('드라이브 파일이 다른 곳에서 먼저 수정되었습니다. 덮어쓰기 전에 확인해 주세요.');
      err.code = 'DRIVE_CONFLICT';
      err.remoteModifiedTime = existingModifiedTime;
      throw err;
    }
  }

  const fileName = buildWordFileName(logRecord, { includeUniqueSuffix: true });
  const recordToEmbed = { ...logRecord, driveFolderId: yearFolderId };
  const wordHtml = `\ufeff${buildWordDocumentHtml(recordToEmbed, { includeEmbeddedRecord: true, includeRaw })}`;

  const saved = await upsertDriveFile({
    fileId: targetFileId,
    name: fileName,
    folderId: yearFolderId,
    mimeType: 'application/msword',
    contentText: wordHtml,
    removeParentIds,
    appProperties: {
      miraejiumType: 'counseling_log',
      miraejiumRecordId: String(logRecord.id || '').slice(0, 100),
      counselingDate: logRecord.date || '',
      revision: String(logRecord.revision || 0),
    },
  });

  return {
    fileId: saved.id,
    folderId: yearFolderId,
    parentFolderId: cleanFolderId,
    fileName,
    modifiedTime: saved.modifiedTime || '',
  };
}

async function findClientsSyncFile(folderId) {
  const params = new URLSearchParams({
    q: `trashed = false and name = '${CLIENTS_SYNC_FILENAME}' and '${folderId}' in parents`,
    corpora: 'allDrives',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    pageSize: '5',
    fields: 'files(id,name,modifiedTime)',
  });
  const resp = await driveFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
  const data = await resp.json();
  const hits = data.files || [];
  if (hits.length > 1) {
    throw new Error('대상자 목록 파일이 여러 개 있어 동기화를 중단했습니다. 드라이브에서 중복 파일을 정리해 주세요.');
  }
  return hits[0] || null;
}

async function readClientsSyncFile(fileId) {
  const resp = await driveFetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`
  );
  const parsed = await resp.json(); // 파싱 실패 시 throw -> 호출자가 덮어쓰지 않음
  if (!parsed || !Array.isArray(parsed.clients)) {
    throw new Error('대상자 목록 파일 형식이 올바르지 않아 동기화를 중단했습니다.');
  }
  return parsed.clients;
}

/** 대상자 목록 읽기 전용 조회 (로그인 시 사용, 드라이브에 쓰지 않음). */
export async function fetchClientsFromDrive(folderId) {
  const cleanFolderId = extractFolderId(folderId);
  if (!cleanFolderId) throw new Error('대상자 목록 폴더가 확정되지 않았습니다.');
  const existing = await findClientsSyncFile(cleanFolderId);
  if (!existing) return [];
  return readClientsSyncFile(existing.id);
}

/**
 * 대상자 목록 동기화(쓰기). 명시적으로 목록을 저장할 때만 호출한다.
 * 원격 파일 파싱에 실패하면 빈 목록으로 덮어쓰지 않고 중단한다.
 */
export async function syncClientsWithDrive(localClients, folderId) {
  const cleanFolderId = extractFolderId(folderId);
  if (!cleanFolderId) {
    throw new Error('대상자 목록을 저장할 폴더가 확정되지 않아 동기화를 중단했습니다.');
  }
  const existing = await findClientsSyncFile(cleanFolderId);
  const remoteClients = existing ? await readClientsSyncFile(existing.id) : [];

  const merged = normalizeClientList([...remoteClients, ...(localClients || [])]);
  if (merged.length > 200) {
    throw new Error(`대상자 목록이 200명을 초과(${merged.length}명)해 동기화를 중단했습니다. 목록을 정리해 주세요.`);
  }

  await upsertDriveFile({
    fileId: existing?.id || '',
    name: CLIENTS_SYNC_FILENAME,
    folderId: cleanFolderId,
    mimeType: 'application/json',
    contentText: JSON.stringify({ updatedAt: new Date().toISOString(), clients: merged }, null, 2),
    appProperties: { miraejiumType: 'clients_registry' },
  });

  return merged;
}

/**
 * 완성된 일지 목록용: 저장 폴더 아래 연도 폴더(상담일지/YYYY/)와
 * 저장 폴더 바로 아래에 있는 상담일지 파일을 모두 조회한다.
 * 폴더가 확정되지 않으면 전체 탐색으로 폴백하지 않고 중단한다(fail-closed).
 * 같은 이름의 연도 폴더가 여러 개면 임의로 고르지 않고 중단한다.
 */
export async function listSavedLogFiles(saveFolderId) {
  const cleanFolderId = extractFolderId(saveFolderId);
  if (!cleanFolderId) {
    throw new Error(
      '일지 폴더가 확정되지 않아 전체 드라이브 탐색을 중단했습니다. [설정 / 보안]에서 폴더 URL을 확인해 주세요.'
    );
  }
  const rootItems = await listDriveFiles({
    folderId: cleanFolderId,
    filter: 'logs',
    includeFolders: true,
  });
  const files = rootItems.filter((f) => f.category === 'logs');
  const yearFolders = rootItems.filter(
    (f) => f.category === 'folder' && /^\d{4}$/.test(String(f.name || '').trim())
  );
  const seenYears = new Set();
  for (const folder of yearFolders) {
    const year = String(folder.name).trim();
    if (seenYears.has(year)) {
      throw new Error(`연도 폴더(${year})가 여러 개 있어 목록 조회를 중단했습니다. 드라이브에서 중복 폴더를 정리해 주세요.`);
    }
    seenYears.add(year);
  }
  for (const folder of yearFolders) {
    const yearItems = await listDriveFiles({
      folderId: folder.id,
      filter: 'logs',
      includeFolders: false,
    });
    files.push(...yearItems.filter((f) => f.category === 'logs'));
  }
  return files;
}
