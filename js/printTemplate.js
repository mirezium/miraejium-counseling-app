import { formatKoreanDate } from './config.js?v=20261218b';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\n/g, '<br/>');
}

/**
 * 첨부 PDF '미래지움 상담일지' 양식과 동일한 Word 호환(.doc) HTML 문서 생성
 */
export function downloadWordDocument(record) {
  const dateDisplay = formatKoreanDate(record.date);
  const fileNameDate = (record.date || '날짜미상').replace(/-/g, '');
  const fileNameClient = (record.client || '대상자').replace(/[\\/:*?"<>|]/g, '_');

  const htmlDoc = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:w="urn:schemas-microsoft-com:office:word"
      xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="utf-8" />
<title>상담일지_${escapeHtml(record.client)}</title>
<style>
  @page { size: A4 portrait; margin: 16mm 15mm; }
  body { font-family: "맑은 고딕", "Malgun Gothic", sans-serif; color: #111; }
  .frame { width: 100%; border: 2px solid #111; border-collapse: collapse; table-layout: fixed; }
  .title-cell { text-align: center; font-size: 20pt; font-weight: bold; letter-spacing: 12px; padding: 14px 8px; border-bottom: 3px double #222; }
  th, td { border: 1px solid #b8b8b8; padding: 8px 10px; font-size: 10pt; vertical-align: middle; }
  th { background: #f2f2f2; text-align: center; font-weight: bold; }
  .double-top th, .double-top td { border-top: 3px double #222; }
  .h-topic { height: 42px; }
  .h-content { height: 360px; vertical-align: top; }
  .h-result { height: 130px; vertical-align: top; }
  .h-notes { height: 80px; vertical-align: top; }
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
      <td colspan="3">${escapeHtml(record.client)}</td>
    </tr>
    <tr>
      <th>상담방법</th>
      <td>${escapeHtml(record.method)}</td>
      <th>상담유형</th>
      <td>${escapeHtml(record.type)}</td>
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
    <tr class="h-notes">
      <th>비고</th>
      <td colspan="3" class="h-notes">${escapeHtml(record.notes)}</td>
    </tr>
  </table>
  <div class="brand">미래지움</div>
</body>
</html>`;

  const blob = new Blob(['\ufeff', htmlDoc], { type: 'application/msword;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `상담일지_${fileNameDate}_${fileNameClient}.doc`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
