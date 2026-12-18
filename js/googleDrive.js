import { AUDIO_EXTENSIONS, TEXT_EXTENSIONS, ALLOWED_EMAIL_DOMAIN } from './config.js?v=20261218b';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_SCOPES =
  'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile';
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
        const verified = userInfo.verified_email !== false;

        if (!verified || !isAllowedStaffEmail(email, allowedDomain)) {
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
    const errText = await resp.text().catch(() => '');
    throw new Error(`구글 드라이브 요청 오류 (${resp.status}): ${errText || resp.statusText}`);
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
    (nameLower.startsWith('상담일지_') && nameLower.endsWith('.json'))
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

/**
 * 공유드라이브 -> 구글프로그램 -> 상담일지 폴더 ID 자동 탐색
 */
export async function resolveSharedFolderPath(pathSegments = ['구글프로그램', '상담일지']) {
  if (!Array.isArray(pathSegments) || pathSegments.length === 0) return null;

  // 1) 첫 번째 세그먼트가 공유 드라이브 자체 이름인 경우 확인
  let sharedDrives = [];
  try {
    const drivesResp = await driveFetch(`${DRIVE_API_BASE}/drives?pageSize=50`);
    const drivesData = await drivesResp.json();
    sharedDrives = drivesData.drives || [];
  } catch {
    sharedDrives = [];
  }

  const matchedDrive = sharedDrives.find(
    (d) => (d.name || '').trim() === pathSegments[0].trim()
  );

  if (matchedDrive) {
    let parentId = matchedDrive.id;
    const walkedNames = [matchedDrive.name];
    let ok = true;

    for (let i = 1; i < pathSegments.length; i++) {
      const targetName = escapeDriveQueryValue(pathSegments[i].trim());
      const params = new URLSearchParams({
        q: `trashed = false and mimeType = 'application/vnd.google-apps.folder' and name = '${targetName}' and '${parentId}' in parents`,
        corpora: 'drive',
        driveId: matchedDrive.id,
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        pageSize: '10',
        fields: 'files(id,name)',
      });
      const resp = await driveFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
      const data = await resp.json();
      const hit = data.files?.[0];
      if (!hit) {
        ok = false;
        break;
      }
      parentId = hit.id;
      walkedNames.push(hit.name);
    }

    if (ok) {
      return {
        id: parentId,
        name: walkedNames[walkedNames.length - 1],
        pathLabel: `공유드라이브 > ${walkedNames.join(' > ')}`,
      };
    }
  }

  // 2) 일반 폴더 계층(공유 드라이브 내부 폴더 또는 내 드라이브 폴더)으로 순차 탐색
  let currentParents = null;
  const walkedNames = [];

  for (const segment of pathSegments) {
    const targetName = escapeDriveQueryValue(segment.trim());
    const qParts = [
      'trashed = false',
      "mimeType = 'application/vnd.google-apps.folder'",
      `name = '${targetName}'`,
    ];
    if (currentParents && currentParents.length > 0) {
      const parentClause = currentParents.map((pid) => `'${pid}' in parents`).join(' or ');
      qParts.push(`(${parentClause})`);
    }
    const params = new URLSearchParams({
      q: qParts.join(' and '),
      corpora: 'allDrives',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      pageSize: '20',
      fields: 'files(id,name,driveId)',
    });
    const resp = await driveFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
    const data = await resp.json();
    const hits = data.files || [];
    if (hits.length === 0) {
      return null;
    }
    currentParents = hits.map((h) => h.id);
    walkedNames.push(hits[0].name);
  }

  return {
    id: currentParents[0],
    name: walkedNames[walkedNames.length - 1],
    pathLabel: walkedNames.join(' > '),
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
    pageSize: '100',
    orderBy: 'folder,modifiedTime desc',
    corpora: 'allDrives',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    fields: 'files(id,name,mimeType,size,modifiedTime,appProperties,parents)',
  });

  const resp = await driveFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
  const data = await resp.json();
  const files = (data.files || []).map((file) => ({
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

  const text = await resp.text();
  if (category === 'logs') {
    return { kind: 'log', json: JSON.parse(text), fileName: file.name };
  }
  return { kind: 'text', text, fileName: file.name };
}

/**
 * Multipart upload로 JSON 또는 텍스트 파일 생성/업데이트
 */
async function upsertDriveJsonFile({ fileId = '', name, folderId = '', dataObj, appProperties = {} }) {
  const cleanFolderId = extractFolderId(folderId);
  const metadata = {
    name,
    mimeType: 'application/json',
    appProperties,
  };
  if (!fileId && cleanFolderId) {
    metadata.parents = [cleanFolderId];
  }

  const boundary = `-------miraejium_${Date.now()}`;
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(dataObj, null, 2),
    `--${boundary}--`,
  ].join('\r\n');

  const baseUrl = fileId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(fileId)}?uploadType=multipart&supportsAllDrives=true`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&supportsAllDrives=true`;

  const resp = await driveFetch(baseUrl, {
    method: fileId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  return resp.json();
}

function sanitizeFileSegment(str) {
  return (str || '미지정')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 30);
}

/**
 * 완성된 상담일지를 시설 구글 드라이브에 저장 (동일 ID 파일이 있으면 업데이트)
 */
export async function saveCounselingLogToDrive(logRecord, saveFolderId) {
  const datePart = sanitizeFileSegment(logRecord.date || '날짜미상');
  const clientPart = sanitizeFileSegment(logRecord.client || '대상자미상');
  const fileName = `상담일지_${datePart}_${clientPart}_${logRecord.id.slice(0, 8)}.json`;

  const saved = await upsertDriveJsonFile({
    fileId: logRecord.driveFileId || '',
    name: fileName,
    folderId: saveFolderId,
    dataObj: logRecord,
    appProperties: {
      miraejiumType: 'counseling_log',
      counselingDate: logRecord.date || '',
      counselor: (logRecord.counselor || '').slice(0, 40),
    },
  });

  return saved.id;
}

/**
 * 2인 공유용 대상자 목록 파일(_miraejium_clients.json) 드라이브 동기화
 */
export async function syncClientsWithDrive(localClients, folderId) {
  const cleanFolderId = extractFolderId(folderId);
  const qParts = [
    'trashed = false',
    `name = '${CLIENTS_SYNC_FILENAME}'`,
  ];
  if (cleanFolderId) {
    qParts.push(`'${cleanFolderId}' in parents`);
  }

  const params = new URLSearchParams({
    q: qParts.join(' and '),
    pageSize: '5',
    corpora: 'allDrives',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    fields: 'files(id,name)',
  });

  const listResp = await driveFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
  const listData = await listResp.json();
  const existing = listData.files?.[0];

  let remoteClients = [];
  if (existing) {
    try {
      const dlResp = await driveFetch(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(existing.id)}?alt=media&supportsAllDrives=true`
      );
      const parsed = await dlResp.json();
      if (Array.isArray(parsed.clients)) {
        remoteClients = parsed.clients;
      }
    } catch {
      remoteClients = [];
    }
  }

  const merged = Array.from(
    new Set([...(localClients || []), ...remoteClients].map((s) => String(s).trim()).filter(Boolean))
  ).slice(0, 200);

  await upsertDriveJsonFile({
    fileId: existing?.id || '',
    name: CLIENTS_SYNC_FILENAME,
    folderId: cleanFolderId,
    dataObj: {
      updatedAt: new Date().toISOString(),
      clients: merged,
    },
    appProperties: {
      miraejiumType: 'clients_registry',
    },
  });

  return merged;
}
