import { formatKoreanDate } from './config.js?v=20261219c';
import { clientFileLabel, sanitizeFileSegment, sanitizeRecordForSave, STATUS_LABELS } from './record.js?v=20261219c';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\n/g, '<br/>');
}

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function decodeBase64Utf8(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function formatMethodLabel(record) {
  if (record.method === '기타 상담' && record.methodEtc?.trim()) {
    return `기타 상담 (${record.methodEtc.trim()})`;
  }
  return record.method || '';
}

function formatTypeLabel(record) {
  if (record.type === '기타 상담' && record.typeEtc?.trim()) {
    return `기타 상담 (${record.typeEtc.trim()})`;
  }
  return record.type || '';
}

export function sanitizeWordFileSegment(str, fallback = '미지정') {
  return sanitizeFileSegment(str, fallback);
}

/** 파일명에는 실명을 넣지 않는다: 가명 코드 우선, 없으면 가린 이름. */
export function buildWordFileName(record, { includeUniqueSuffix = false } = {}) {
  const datePart = sanitizeWordFileSegment((record.date || '날짜미상').replace(/-/g, ''), '날짜미상');
  const clientPart = clientFileLabel(record);
  if (includeUniqueSuffix && record.id) {
    return `상담일지_${datePart}_${clientPart}_${String(record.id).slice(0, 6)}.doc`;
  }
  return `상담일지_${datePart}_${clientPart}.doc`;
}

/**
 * 첨부 PDF '미래지움 상담일지' 양식과 동일한 Word 호환(.doc) HTML 문서 문자열 생성
 */
export function buildWordDocumentHtml(record, { includeEmbeddedRecord = true, includeRaw = false } = {}) {
  const dateDisplay = formatKoreanDate(record.date);
  let embeddedComment = '';
  if (includeEmbeddedRecord) {
    // 내장 편집 데이터에도 원문은 명시적 선택 시에만 포함한다.
    const cleanRecord = sanitizeRecordForSave(record, { includeRaw });
    const encoded = encodeBase64Utf8(JSON.stringify(cleanRecord));
    embeddedComment = `\n<!-- MIRAEJIUM_RECORD_B64:${encoded} -->`;
  }

  return `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:w="urn:schemas-microsoft-com:office:word"
      xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="utf-8" />
<title>상담일지</title>${embeddedComment}
<style>
  @page { size: A4 portrait; margin: 16mm 15mm; }
  body { font-family: "맑은 고딕", "Malgun Gothic", sans-serif; color: #111; }
  .frame { width: 100%; border: 2px solid #111; border-collapse: collapse; table-layout: fixed; }
  .title-cell { text-align: center; font-size: 20pt; font-weight: bold; letter-spacing: 12px; padding: 14px 8px; border-bottom: 3px double #222; }
  th, td { border: 1px solid #b8b8b8; padding: 8px 10px; font-size: 10pt; vertical-align: middle; }
  th { background: #f2f2f2; text-align: center; font-weight: bold; }
  .double-top th, .double-top td { border-top: 3px double #222; }
  .h-topic { min-height: 42px; }
  .h-content { min-height: 240px; vertical-align: top; }
  .h-result { min-height: 90px; vertical-align: top; }
  .h-notes { min-height: 60px; vertical-align: top; }
  tr { page-break-inside: auto; }
  td { word-break: break-word; overflow-wrap: anywhere; }
  .brand { margin-top: 6px; font-size: 9pt; color: #333; }
</style>
</head>
<body>
  <table class="frame">
    <colgroup>
      <col style="width: 17%;" />
      <col style="width: 33%;" />
      <col style="width: 17%;" />
      <col style="width: 33%;" />
    </colgroup>
    <tr>
      <td class="title-cell" colspan="4">상 담 일 지</td>
    </tr>
    <tr>
      <th>일자</th>
      <td>${escapeHtml(dateDisplay)}</td>
      <th>담당자</th>
      <td>${escapeHtml(record.counselor)}</td>
    </tr>
    <tr>
      <th>대상자</th>
      <td colspan="3">${escapeHtml(record.client)}${record.clientCode ? ` (가명 코드: ${escapeHtml(record.clientCode)})` : ''}</td>
    </tr>
    <tr>
      <th>상담방법</th>
      <td>${escapeHtml(formatMethodLabel(record))}</td>
      <th>상담유형</th>
      <td>${escapeHtml(formatTypeLabel(record))}</td>
    </tr>
    <tr>
      <th>상담시간</th>
      <td colspan="3">${escapeHtml(record.time)}</td>
    </tr>
    <tr class="double-top h-topic">
      <th>상담 주제</th>
      <td colspan="3">${escapeHtml(record.topic)}</td>
    </tr>
    <tr class="h-content">
      <th>상담 내용</th>
      <td colspan="3" class="h-content">${escapeHtml(record.content)}</td>
    </tr>
    <tr class="h-result">
      <th>상담 결과<br/>(상담자 의견<br/>및 개입)</th>
      <td colspan="3" class="h-result">${escapeHtml(record.result)}</td>
    </tr>
    <tr>
      <th>개입</th>
      <td colspan="3">${escapeHtml(record.intervention)}</td>
    </tr>
    <tr>
      <th>대상자 반응</th>
      <td colspan="3">${escapeHtml(record.response)}</td>
    </tr>
    <tr>
      <th>평가</th>
      <td colspan="3">${escapeHtml(record.evaluation)}</td>
    </tr>
    <tr>
      <th>향후 계획</th>
      <td colspan="3">${escapeHtml(record.plan)}</td>
    </tr>
    <tr>
      <th>위험/안전</th>
      <td colspan="3">${escapeHtml(record.risk)}</td>
    </tr>
    <tr>
      <th>다음 약속</th>
      <td colspan="3">${escapeHtml(record.nextAppointment)}</td>
    </tr>
    <tr class="h-notes">
      <th>비고</th>
      <td colspan="3" class="h-notes">${escapeHtml(record.notes)}</td>
    </tr>
    <tr>
      <th>승인자</th>
      <td>${escapeHtml(record.approver)}</td>
      <th>상태</th>
      <td>${escapeHtml(STATUS_LABELS[record.status] || record.status || '')}${record.revision ? ` · 개정 ${escapeHtml(String(record.revision))}` : ''}</td>
    </tr>
  </table>
  <div class="brand">미래지움</div>
</body>
</html>`;
}

/**
 * 드라이브에 저장된 워드(.doc) 파일에서 내장된 상담일지 JSON 복원
 */
export function extractRecordFromWordHtml(htmlText) {
  const match = /<!--\s*MIRAEJIUM_RECORD_B64:([A-Za-z0-9+/=]+)\s*-->/.exec(htmlText || '');
  if (!match) return null;
  try {
    return JSON.parse(decodeBase64Utf8(match[1]));
  } catch {
    return null;
  }
}

export function downloadWordDocument(record, { includeRaw = false } = {}) {
  const htmlDoc = buildWordDocumentHtml(record, { includeEmbeddedRecord: true, includeRaw });
  const blob = new Blob(['\ufeff', htmlDoc], { type: 'application/msword;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = buildWordFileName(record);
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
