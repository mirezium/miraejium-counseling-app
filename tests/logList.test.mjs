import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clientDisplayLabel,
  toLogListEntry,
  mergeLogEntries,
  filterLogEntries,
  summarizeSelection,
  createEmptyLogListState,
  clearLogListState,
} from '../js/logList.js';
import { buildBatchPrintHtml, buildSheetHtml } from '../js/printTemplate.js';

// 전부 가상 내용만 사용한다.
const localRecord = {
  id: 'log-1',
  date: '2026-12-10',
  client: '가상대상',
  clientCode: '가명A',
  topic: '가상 주제 하나',
  counselor: '가상상담자',
  content: '가상 본문',
  notes: '가상 수퍼비전',
  rawSourceText: '가상 원문 비밀',
  driveFileId: 'drive-file-1',
  updatedAt: '2026-12-10T01:00:00.000Z',
};
const driveRecord = {
  ...localRecord,
  topic: '가상 주제 하나 (드라이브 최신)',
  updatedAt: '2026-12-11T01:00:00.000Z',
};
const driveFile = {
  id: 'drive-file-1',
  name: '상담일지_20261210_가명A_log-1.doc',
  mimeType: 'application/msword',
  modifiedTime: '2026-12-11T01:00:00.000Z',
  parents: ['year-folder-2026'],
};

test('대상자 표시: 가명 코드 우선, 없으면 중간 글자 가린 이름', () => {
  assert.equal(clientDisplayLabel({ client: '가상대상', clientCode: '가명A' }), '가명A');
  assert.equal(clientDisplayLabel({ client: '가상대상', clientCode: '' }), '가ㅇㅇ상');
  assert.equal(clientDisplayLabel({}), '대상자 미입력');
});

test('드라이브 항목은 목록에 본문을 담지 않는다', () => {
  const entry = toLogListEntry({ record: driveRecord, location: 'drive', driveFile });
  assert.equal(entry.localRecord, null);
  assert.equal(entry.content, undefined);
  assert.equal(entry.notes, undefined);
  assert.equal(entry.rawSourceText, undefined);
  assert.equal(entry.clientLabel, '가명A');
  assert.deepEqual(entry.locations, ['drive']);
});

test('로컬+드라이브 같은 일지는 하나로 합치고 위치를 함께 표시, 최신순', () => {
  const older = toLogListEntry({
    record: { id: 'log-0', date: '2026-11-01', clientCode: '가명B', topic: '옛 가상 주제', counselor: '가상상담자' },
    location: 'local',
  });
  const merged = mergeLogEntries([
    older,
    toLogListEntry({ record: localRecord, location: 'local' }),
    toLogListEntry({ record: driveRecord, location: 'drive', driveFile }),
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].recordId, 'log-1');
  assert.deepEqual(merged[0].locations, ['drive', 'local']);
  assert.equal(merged[0].topic, '가상 주제 하나 (드라이브 최신)');
  assert.ok(merged[0].localRecord);
  assert.ok(merged[0].driveFile);
  assert.equal(merged[1].recordId, 'log-0');
});

test('드라이브 파일 ID만 같아도 중복으로 합친다', () => {
  const localOnly = toLogListEntry({
    record: { ...localRecord, id: '다른-id' },
    location: 'local',
  });
  const driveOnly = toLogListEntry({
    record: { ...driveRecord, id: '' },
    location: 'drive',
    driveFile,
  });
  const merged = mergeLogEntries([localOnly, driveOnly]);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].locations, ['drive', 'local']);
});

test('필터: 연도/월·대상자·주제 검색', () => {
  const entries = mergeLogEntries([
    toLogListEntry({ record: localRecord, location: 'local' }),
    toLogListEntry({
      record: { id: 'log-2', date: '2025-01-15', client: '다른가상', clientCode: '', topic: '가족 가상 주제', counselor: '가상상담자' },
      location: 'local',
    }),
  ]);
  assert.equal(filterLogEntries(entries, { year: '2026' }).length, 1);
  assert.equal(filterLogEntries(entries, { year: '2026', month: '12' }).length, 1);
  assert.equal(filterLogEntries(entries, { month: '01' }).length, 1);
  assert.equal(filterLogEntries(entries, { clientQuery: '가명a' }).length, 1);
  assert.equal(filterLogEntries(entries, { clientQuery: '다ㅇㅇ상' }).length, 1);
  assert.equal(filterLogEntries(entries, { topicQuery: '가족' }).length, 1);
  assert.equal(filterLogEntries(entries, {}).length, 2);
});

test('선택 요약: 건수와 대상 기간', () => {
  const entries = [
    { date: '2026-12-10' },
    { date: '2026-11-01' },
    { date: '2026-12-20' },
  ];
  assert.deepEqual(summarizeSelection(entries), { count: 3, from: '2026-11-01', to: '2026-12-20' });
  assert.deepEqual(summarizeSelection([]), { count: 0, from: '', to: '' });
});

test('일괄 인쇄 HTML: 건당 한 장, 수퍼비전 포함, 원문·상태 제외, 이스케이프', () => {
  const html = buildBatchPrintHtml([
    { ...localRecord, status: 'final' },
    { id: 'log-2', date: '2026-12-12', clientCode: '가명B', topic: '<가상> 주제', content: '가상 본문 둘', notes: '가상 수퍼비전 둘', rawSourceText: '가상 원문 비밀 둘' },
  ]);
  assert.equal((html.match(/batch-sheet/g) || []).length, 2);
  assert.ok(html.includes('가상 수퍼비전'));
  assert.ok(html.includes('가상 수퍼비전 둘'));
  assert.ok(!html.includes('가상 원문 비밀'));
  assert.ok(!html.includes('최종확정'));
  assert.ok(html.includes('&lt;가상&gt; 주제'));
  assert.ok(buildSheetHtml(localRecord).includes('상 담 일 지'));
});

test('로그아웃 초기화: 목록·선택·인쇄 데이터 비움', () => {
  const state = createEmptyLogListState();
  state.entries = [{ key: 'id:log-1' }];
  state.selectedKeys.add('id:log-1');
  state.printRecords = [{ id: 'log-1', content: '가상 본문' }];
  state.loaded = true;
  clearLogListState(state);
  assert.deepEqual(state.entries, []);
  assert.equal(state.selectedKeys.size, 0);
  assert.deepEqual(state.printRecords, []);
  assert.equal(state.loaded, false);
});
