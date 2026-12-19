import { DEFAULT_SETTINGS } from './config.js?v=20261219a';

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

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    const rawPath = (parsed.defaultFolderPath || '').trim();
    const normalizedPath =
      !rawPath || rawPath === '구글프로그램/상담일지' || rawPath === '구글프로그램 > 상담일지'
        ? DEFAULT_SETTINGS.defaultFolderPath
        : rawPath;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      googleClientId: parsed.googleClientId?.trim() || DEFAULT_SETTINGS.googleClientId,
      defaultFolderPath: normalizedPath,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function loadClients() {
  try {
    const raw = localStorage.getItem(CLIENTS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveClientPreset(name) {
  const trimmed = (name || '').trim();
  if (!trimmed) return loadClients();
  const list = loadClients().filter((item) => item !== trimmed);
  list.unshift(trimmed);
  const next = list.slice(0, 200);
  localStorage.setItem(CLIENTS_KEY, JSON.stringify(next));
  return next;
}

export function mergeClients(names) {
  const set = new Set([...(names || []), ...loadClients()].map((s) => String(s).trim()).filter(Boolean));
  const next = Array.from(set).slice(0, 200);
  localStorage.setItem(CLIENTS_KEY, JSON.stringify(next));
  return next;
}

export function loadCounselorHistory() {
  try {
    const raw = localStorage.getItem(COUNSELORS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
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
  localStorage.setItem(COUNSELORS_KEY, JSON.stringify(next));
  return next;
}

export async function saveLogRecord(record) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_LOGS, 'readwrite');
    const store = tx.objectStore(STORE_LOGS);
    const item = {
      ...record,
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
  localStorage.removeItem(CLIENTS_KEY);
  localStorage.removeItem(COUNSELORS_KEY);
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
