import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import {
  cleanTranscriptText,
  documentXmlToText,
  extractDocxText,
  isDocxFile,
} from '../js/transcriptImport.js';
import { analyzeLocallyBuiltIn } from '../js/journalAnalyzer.js';

// 가상 내용만 사용한다. 실제 상담 내용은 테스트에 넣지 않는다.

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 테스트용 최소 zip(.docx) 생성. entries: [{name, data(Buffer), method}] */
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const stored = entry.method === 8 ? deflateRawSync(entry.data) : entry.data;
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, stored);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + stored.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

const SAMPLE_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
  '<w:p><w:r><w:t>[00:00:05] 화자 1: 요즘 잠을 잘 못 자요.</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>화자 2: 수면 위생을 안내했습니다 &amp; 확인하기로 했습니다.</w:t></w:r></w:p>' +
  '</w:body></w:document>';

test('docx(압축) 텍스트 추출', async () => {
  const docx = buildZip([
    { name: '[Content_Types].xml', data: Buffer.from('<Types/>'), method: 8 },
    { name: 'word/document.xml', data: Buffer.from(SAMPLE_XML, 'utf8'), method: 8 },
  ]);
  const text = await extractDocxText(docx);
  assert.ok(text.includes('화자 1: 요즘 잠을 잘 못 자요.'));
  assert.ok(text.includes('안내했습니다 & 확인하기로 했습니다.'));
});

test('docx(무압축 stored) 텍스트 추출', async () => {
  const docx = buildZip([
    { name: 'word/document.xml', data: Buffer.from(SAMPLE_XML, 'utf8'), method: 0 },
  ]);
  const text = await extractDocxText(new Uint8Array(docx));
  assert.ok(text.includes('화자 2:'));
});

test('docx가 아니거나 깨진 파일은 쉬운 오류', async () => {
  await assert.rejects(() => extractDocxText(Buffer.from('그냥 텍스트')), /읽지 못했습니다/);
  const noDocument = buildZip([{ name: 'word/styles.xml', data: Buffer.from('<x/>'), method: 0 }]);
  await assert.rejects(() => extractDocxText(noDocument), /읽지 못했습니다/);
  await assert.rejects(() => extractDocxText(new Uint8Array(0)), /읽지 못했습니다/);
});

test('documentXmlToText 문단·탭·엔터티 처리', () => {
  const xml =
    '<w:document><w:body>' +
    '<w:p><w:r><w:t>첫 줄 &lt;메모&gt;</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>둘째</w:t><w:tab/><w:t>줄</w:t></w:r></w:p>' +
    '</w:body></w:document>';
  assert.equal(documentXmlToText(xml), '첫 줄 <메모>\n둘째 줄');
});

test('isDocxFile 판정', () => {
  assert.ok(isDocxFile('전사.DOCX'));
  assert.ok(isDocxFile('전사', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'));
  assert.ok(!isDocxFile('전사.txt', 'text/plain'));
});

test('시간 표시 제거, 상담시간 범위는 유지', () => {
  const input = [
    '[00:00:05] 화자 1: 요즘 잠을 잘 못 자요.',
    '00:01:23 - 화자 2: 수면 위생을 안내했습니다.',
    '(00:02) 밤에 자주 깨요.',
    '상담시간 09:00~09:30',
    '12:30에 약을 먹어요.',
  ].join('\n');
  const { text, removedTimestampCount, hasNumberedSpeakers } = cleanTranscriptText(input);
  assert.ok(!text.includes('00:00:05') && !text.includes('00:01:23') && !text.includes('(00:02)'));
  assert.ok(text.includes('09:00~09:30'));
  assert.ok(text.includes('12:30에 약을 먹어요.'));
  assert.equal(removedTimestampCount, 3);
  assert.ok(hasNumberedSpeakers);
});

test('번호 화자 표시 정규화와 단독 줄 합치기, 임의 단정 없음', () => {
  const input = ['화자1 00:00:05 요즘 힘들어요.', 'Speaker 2 00:01:00', '다음 주에 확인하기로 했습니다.', '발언자1: 잠을 못 자요.'].join('\n');
  const { text, hasNumberedSpeakers } = cleanTranscriptText(input);
  assert.ok(hasNumberedSpeakers);
  assert.ok(text.includes('화자 1: 요즘 힘들어요.'));
  assert.ok(text.includes('Speaker 2: 다음 주에 확인하기로 했습니다.'));
  assert.ok(text.includes('발언자 1: 잠을 못 자요.'));
  // 누가 내담자/상담자인지 임의로 바꾸지 않는다.
  assert.ok(!text.includes('내담자:') && !text.includes('상담자:'));
});

test('내담자/상담자 라벨 전사문은 그대로 유지', () => {
  const input = '내담자: 잠을 못 자요.\n상담자: 수면 위생을 안내했습니다.';
  const { text, hasNumberedSpeakers } = cleanTranscriptText(input);
  assert.equal(text, input);
  assert.ok(!hasNumberedSpeakers);
});

test('정리된 AINOTE 전사문 자동완성: 내용/결과 분리, 수퍼비전 없음', () => {
  const raw = [
    '[00:00:05] 화자 1: 요즘 잠을 잘 못 자고 불안해요.',
    '00:01:23 화자 2: 복약 시간을 안내했고 다음 주에 확인하기로 했습니다.',
  ].join('\n');
  const { text } = cleanTranscriptText(raw);
  const result = analyzeLocallyBuiltIn(text);
  assert.ok(result.content.includes('잠을'));
  assert.ok(result.result.includes('안내'));
  assert.ok(!('notes' in result));
});
