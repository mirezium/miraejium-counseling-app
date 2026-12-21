import { DEFAULT_SETTINGS } from './config.js?v=20261221e';
import { normalizeClientList, normalizeRecord, sanitizeRecordForSave } from './record.js?v=20261221e';

const DB_NAME = 'miraejium_counseling_db';
const DB_VERSION = 1;
const STORE_LOGS = 'logs';
const STORE_META = 'meta';

const SETTINGS_KEY = 'miraejium_settings_v1';
const CLIENTS_KEY = 'miraejium_clients_v1';
const COUNSELORS_KEY = 'miraejium_counselors_v1';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_LOGS)) {
        const store = db.createObjectStore(STORE_LOGS, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * 저장된 설정 마이그레이션.
 * 구버전 기본값(sharedPcMode: false)으로 저장된 브라우저는, 사용자가 일부러
 * 끈 것인지 구분할 수 없어 보안 기본값을 켜짐으로 상향하고 1회 안내를 남긴다.
 * 안내를 확인하거나 설정에서 다시 끄면 그 선택이 유지된다.
 */
export function migrateSettings(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { settings: { ...DEFAULT_SETTINGS }, changed: false };
  }
  const rawPath = String(parsed.defaultFolderPath || '').trim();
  const normalizedPath =
    !rawPath || rawPath === '구글프로그램/상담일지' || rawPath === '구글프로그램 > 상담일지'
      ? DEFAULT_SETTINGS.defaultFolderPath
      : rawPath;
  const settings = {
    ...DEFAULT_SETTINGS,
    ...parsed,
    googleClientId: String(parsed.googleClientId || '').trim() || DEFAULT_SETTINGS.googleClientId,
    defaultFolderPath: normalizedPath,
  };
  let changed = false;
  if (Number(parsed.settingsVersion || 0) < 4) {
    // 자동완성 기본 방식은 로컬 AI(Ollama) 요약이다. 사용자가 규칙 방식을
    // 직접 골라 저장한 경우(analyzerEngine: 'builtin')는 그대로 존중한다.
    if (parsed.analyzerEngine === undefined) settings.analyzerEngine = 'ollama';
    settings.settingsVersion = 4;
    changed = true;
  }
  if (Number(parsed.settingsVersion || 0) < 3) {
    // 연결 도우미 사용이 기본값이다. 기존 ainotePort·토큰은 그대로 유지하고,
    // 사용자가 직접 끈 경우(ainoteUseHelper: false)도 그대로 존중한다.
    if (parsed.ainoteUseHelper === undefined) settings.ainoteUseHelper = true;
    if (parsed.ainoteHelperPort === undefined) settings.ainoteHelperPort = 46589;
    if (Number(settings.settingsVersion || 0) < 3) settings.settingsVersion = 3;
    changed = true;
  }
  if (Number(parsed.settingsVersion || 0) < 2) {
    changed = true;
    if (parsed.sharedPcMode === false) {
      settings.sharedPcMode = true;
      settings.sharedPcModeNoticePending = true;
    }
  }
  return { settings, changed };
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const { settings, changed } = migrateSettings(JSON.parse(raw));
    if (changed) {
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      } catch {}
    }
    return settings;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

let memoryClients = null;
let memoryCounselors = null;
const isSharedPcMode = () => loadSettings().sharedPcMode === true;

/** 로그아웃·잠금 시 메모리에만 둔 목록도 비운다(다음 로그인 사용자에게 넘어가지 않게). */
export function clearMemoryLists() {
  memoryClients = null;
  memoryCounselors = null;
}

/**
 * 공용 PC 모드 전환을 저장소에도 즉시 반영한다.
 * 켜면 목록을 메모리로 옮기고 브라우저 저장소의 평문 목록을 지우며,
 * 끄면 현재 목록을 브라우저 저장소에 남긴다. 기존 로컬 일지(IndexedDB)는
 * 임의로 지우지 않으므로, 필요하면 설정의 전체 삭제로 지워야 한다.
 */
export function applySharedPcMode(shared) {
  if (shared) {
    loadClients();
    loadCounselorHistory();
    localStorage.removeItem(CLIENTS_KEY);
    localStorage.removeItem(COUNSELORS_KEY);
  } else {
    if (memoryClients) localStorage.setItem(CLIENTS_KEY, JSON.stringify(memoryClients));
    if (memoryCounselors) localStorage.setItem(COUNSELORS_KEY, JSON.stringify(memoryCounselors));
  }
}

export function loadClients() {
  if (memoryClients) return memoryClients;
  try {
    const raw = localStorage.getItem(CLIENTS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    const normalized = normalizeClientList(list);
    if (isSharedPcMode()) {
      // 공용 PC: 메모리에만 두고 브라우저 저장소의 평문 목록은 지운다.
      memoryClients = normalized;
      localStorage.removeItem(CLIENTS_KEY);
    }
    return normalized;
  } catch {
    return [];
  }
}

export function saveClients(list) {
  const next = normalizeClientList(list).slice(0, 200);
  if (isSharedPcMode()) {
    memoryClients = next;
    localStorage.removeItem(CLIENTS_KEY);
  } else {
    localStorage.setItem(CLIENTS_KEY, JSON.stringify(next));
  }
  return next;
}

/** 대상자 프리셋 저장. entry는 {name, code} 또는 구 형식 문자열. */
export function saveClientPreset(entry) {
  const [normalized] = normalizeClientList([entry]);
  if (!normalized) return loadClients();
  const rest = loadClients().filter(
    (item) =>
      !(normalized.code && item.code === normalized.code) &&
      !(normalized.name && item.name === normalized.name)
  );
  return saveClients([normalized, ...rest]);
}

export function mergeClients(entries) {
  return saveClients([...(entries || []), ...loadClients()]);
}

export function loadCounselorHistory() {
  if (memoryCounselors) return memoryCounselors;
  try {
    const raw = localStorage.getItem(COUNSELORS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    const normalized = Array.isArray(list) ? list : [];
    if (isSharedPcMode()) {
      memoryCounselors = normalized;
      localStorage.removeItem(COUNSELORS_KEY);
    }
    return normalized;
  } catch {
    return [];
  }
}

export function saveCounselorHistory(name) {
  const trimmed = (name || '').trim();
  if (!trimmed) return loadCounselorHistory();
  const list = loadCounselorHistory().filter((item) => item !== trimmed);
  list.unshift(trimmed);
  const next = list.slice(0, 20);
  if (isSharedPcMode()) {
    memoryCounselors = next;
    localStorage.removeItem(COUNSELORS_KEY);
  } else {
    localStorage.setItem(COUNSELORS_KEY, JSON.stringify(next));
  }
  return next;
}

export async function saveLogRecord(record) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_LOGS, 'readwrite');
    const store = tx.objectStore(STORE_LOGS);
    const item = {
      ...sanitizeRecordForSave(record, { includeRaw: record.includeRawInSave === true }),
      updatedAt: new Date().toISOString(),
    };
    store.put(item);
    tx.oncomplete = () => resolve(item);
    tx.onerror = () => reject(tx.error);
  });
}

export async function listLogRecords() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_LOGS, 'readonly');
    const store = tx.objectStore(STORE_LOGS);
    const req = store.getAll();
    req.onsuccess = () => {
      const items = (req.result || []).sort((a, b) =>
        (b.updatedAt || '').localeCompare(a.updatedAt || '')
      );
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteLogRecord(id) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_LOGS, 'readwrite');
    tx.objectStore(STORE_LOGS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function wipeAllLocalSensitiveData() {
  memoryClients = null;
  memoryCounselors = null;
  localStorage.removeItem(CLIENTS_KEY);
  localStorage.removeItem(COUNSELORS_KEY);
  clearDraft();
  const db = await openDatabase();
  await new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_LOGS, STORE_META], 'readwrite');
    tx.objectStore(STORE_LOGS).clear();
    tx.objectStore(STORE_META).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// =====================================================
// AES-GCM 비밀번호 암호화 백업 / 복원 (로컬 Web Crypto)
// =====================================================
function toBase64(uint8) {
  let bin = '';
  for (let i = 0; i < uint8.length; i++) {
    bin += String.fromCharCode(uint8[i]);
  }
  return btoa(bin);
}

function fromBase64(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function deriveKey(password, saltBytes) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 150000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptBackupPayload(payloadObj, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const plaintext = new TextEncoder().encode(JSON.stringify(payloadObj));
  const cipherBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );
  return {
    format: 'miraejium-encrypted-backup-v1',
    createdAt: new Date().toISOString(),
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(cipherBuffer)),
  };
}

export async function decryptBackupPayload(encryptedObj, password) {
  if (!encryptedObj || encryptedObj.format !== 'miraejium-encrypted-backup-v1') {
    throw new Error('지원하지 않는 백업 파일 형식입니다.');
  }
  if (!encryptedObj.salt || !encryptedObj.iv || !encryptedObj.ciphertext) {
    throw new Error('백업 파일에 암호화 정보가 부족합니다.');
  }
  const salt = fromBase64(encryptedObj.salt);
  const iv = fromBase64(encryptedObj.iv);
  const ciphertext = fromBase64(encryptedObj.ciphertext);
  const key = await deriveKey(password, salt);
  const plainBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    ciphertext
  );
  return JSON.parse(new TextDecoder().decode(plainBuffer));
}

// =====================================================
// 자동 임시저장 (sessionStorage: 탭 종료 시 사라짐, 만료 시각 포함)
// =====================================================
const DRAFT_KEY = 'miraejium_draft_v1';

export function saveDraft(record, { ttlMs = 2 * 60 * 60 * 1000, ownerEmail = '' } = {}) {
  try {
    sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        savedAt: Date.now(),
        expiresAt: Date.now() + ttlMs,
        ownerEmail: String(ownerEmail || '').trim().toLowerCase(),
        // 삭제된 양식 항목이 임시저장에 남지 않게 정규화한다(상태는 복원용으로 유지).
        record: normalizeRecord(record),
      })
    );
  } catch {
    // 저장 공간 부족 등은 임시저장만 건너뛴다.
  }
}

export function loadDraft() {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.record) return null;
    if (parsed.expiresAt && Date.now() > parsed.expiresAt) {
      clearDraft();
      return null;
    }
    return {
      savedAt: parsed.savedAt || 0,
      ownerEmail: String(parsed.ownerEmail || '').trim().toLowerCase(),
      record: normalizeRecord(parsed.record),
    };
  } catch {
    return null;
  }
}

/** 임시저장은 작성한 직원 계정으로 다시 로그인했을 때만 복원한다. */
export function draftBelongsTo(draft, email) {
  const loginEmail = String(email || '').trim().toLowerCase();
  if (!draft || !loginEmail) return false;
  const owner =
    draft.ownerEmail ||
    String(draft.record?.counselorEmail || draft.record?.createdByEmail || '').trim().toLowerCase();
  return Boolean(owner) && owner === loginEmail;
}

export function clearDraft() {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {}
}

/** 복호화된 백업 구조 검증. 통과하면 정규화된 payload를 반환한다. */
export function validateBackupPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('백업 파일 구조가 올바르지 않습니다.');
  }
  if (!Array.isArray(payload.logs)) {
    throw new Error('백업 파일에 상담일지 목록(logs)이 없습니다.');
  }
  const logs = payload.logs.map((log, idx) => {
    if (!log || typeof log !== 'object' || !log.id) {
      throw new Error(`백업 파일 ${idx + 1}번째 일지에 id가 없어 복원을 중단합니다.`);
    }
    return normalizeRecord(log);
  });
  return {
    logs,
    clients: normalizeClientList(payload.clients || []),
    counselors: Array.isArray(payload.counselors)
      ? payload.counselors.map((c) => String(c).trim()).filter(Boolean).slice(0, 20)
      : [],
  };
}
