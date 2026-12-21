/**
 * 완성된 일지 목록 합치기·필터·선택 요약 (순수 함수, 테스트 가능)
 * 목록에는 상담 내용 본문을 담지 않는다. 드라이브 항목은 메타데이터만 보관하고,
 * 본문은 열기·인쇄 시점에 다시 불러온다.
 */
import { maskClientName, normalizeRecord } from './record.js?v=20261221g';

/** 목록 표시용 대상자: 가명 코드 우선, 없으면 중간 글자 가린 이름. */
export function clientDisplayLabel(record) {
  const code = String(record?.clientCode || '').trim();
  if (code) return code;
  const masked = maskClientName(record?.client || '');
  return masked || '대상자 미입력';
}

function entryKey(record, driveFile) {
  if (record?.id) return `id:${record.id}`;
  if (driveFile?.id) return `drive:${driveFile.id}`;
  return '';
}

/**
 * 일지 1건을 목록 항목으로 바꾼다.
 * location: 'local' | 'drive'. 드라이브 항목은 본문(content/result/notes/raw)을 버린다.
 */
export function toLogListEntry({ record, location, driveFile = null } = {}) {
  const r = normalizeRecord(record || {});
  const key = entryKey(r, driveFile);
  if (!key) return null;
  return {
    key,
    recordId: r.id || '',
    date: r.date || '',
    client: r.client || '',
    clientCode: r.clientCode || '',
    clientLabel: clientDisplayLabel(r),
    topic: r.topic || '',
    counselor: r.counselor || '',
    updatedAt: r.updatedAt || driveFile?.modifiedTime || '',
    locations: [location],
    localRecord: location === 'local' ? r : null,
    driveFile:
      location === 'drive' && driveFile
        ? {
            id: driveFile.id,
            name: driveFile.name || '',
            mimeType: driveFile.mimeType || '',
            modifiedTime: driveFile.modifiedTime || '',
            parents: Array.isArray(driveFile.parents) ? [...driveFile.parents] : [],
          }
        : null,
  };
}

function compareEntries(a, b) {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1; // 최신순
  const au = String(a.updatedAt || '');
  const bu = String(b.updatedAt || '');
  if (au !== bu) return au < bu ? 1 : -1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * 로컬+드라이브 항목을 합친다. 같은 일지(같은 레코드 ID 또는 같은 드라이브 파일)는
 * 하나로 합치고 저장 위치를 함께 표시한다. 최신순 정렬.
 */
export function mergeLogEntries(entries) {
  const byKey = new Map();
  const byDriveFileId = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !entry.key) continue;
    let existing = byKey.get(entry.key);
    if (!existing && entry.driveFile?.id) {
      existing = byDriveFileId.get(entry.driveFile.id);
    }
    if (!existing && entry.localRecord?.driveFileId) {
      existing = byDriveFileId.get(entry.localRecord.driveFileId);
    }
    if (!existing) {
      const copy = { ...entry, locations: [...entry.locations] };
      byKey.set(copy.key, copy);
      if (copy.driveFile?.id) byDriveFileId.set(copy.driveFile.id, copy);
      if (copy.localRecord?.driveFileId) {
        byDriveFileId.set(copy.localRecord.driveFileId, copy);
      }
      continue;
    }
    for (const loc of entry.locations) {
      if (!existing.locations.includes(loc)) existing.locations.push(loc);
    }
    if (entry.localRecord && !existing.localRecord) existing.localRecord = entry.localRecord;
    if (entry.driveFile && !existing.driveFile) existing.driveFile = entry.driveFile;
    // 메타데이터는 더 최근에 수정된 쪽을 따른다.
    if (String(entry.updatedAt || '') > String(existing.updatedAt || '')) {
      existing.date = entry.date || existing.date;
      existing.client = entry.client || existing.client;
      existing.clientCode = entry.clientCode || existing.clientCode;
      existing.clientLabel = entry.clientLabel || existing.clientLabel;
      existing.topic = entry.topic || existing.topic;
      existing.counselor = entry.counselor || existing.counselor;
      existing.updatedAt = entry.updatedAt;
    }
    if (existing.driveFile?.id) byDriveFileId.set(existing.driveFile.id, existing);
  }
  const merged = [...byKey.values()];
  for (const entry of merged) {
    entry.locations.sort((a, b) => (a === 'drive' ? -1 : b === 'drive' ? 1 : 0));
  }
  return merged.sort(compareEntries);
}

/** 연도/월·대상자·주제 필터. 빈 조건은 전체. */
export function filterLogEntries(entries, { year = '', month = '', clientQuery = '', topicQuery = '' } = {}) {
  const cq = String(clientQuery || '').trim().toLowerCase();
  const tq = String(topicQuery || '').trim().toLowerCase();
  return (Array.isArray(entries) ? entries : []).filter((entry) => {
    const date = String(entry.date || '');
    if (year && !date.startsWith(`${year}-`)) return false;
    if (month && date.slice(5, 7) !== String(month).padStart(2, '0')) return false;
    if (cq) {
      const haystack = [entry.clientLabel, entry.clientCode, entry.client, maskClientName(entry.client)]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(cq)) return false;
    }
    if (tq && !String(entry.topic || '').toLowerCase().includes(tq)) return false;
    return true;
  });
}

/** 선택한 일지의 건수와 대상 기간(가장 이른 날짜 ~ 가장 늦은 날짜). */
export function summarizeSelection(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const dates = list.map((e) => e.date).filter(Boolean).sort();
  return {
    count: list.length,
    from: dates[0] || '',
    to: dates[dates.length - 1] || '',
  };
}

/** 목록 상태 초기값. 로그아웃·유휴 잠금 시 이 상태로 되돌린다. */
export function createEmptyLogListState() {
  return { entries: [], selectedKeys: new Set(), printRecords: [], loaded: false };
}

export function clearLogListState(state) {
  const empty = createEmptyLogListState();
  state.entries = empty.entries;
  state.selectedKeys = empty.selectedKeys;
  state.printRecords = empty.printRecords;
  state.loaded = empty.loaded;
  return state;
}
