/**
 * AINOTE 등 외부 기기에서 내보낸 전사 파일 불러오기 보조 (브라우저 내부 처리만)
 *
 * - Word(.docx)는 외부 라이브러리 없이 zip 구조를 직접 읽고
 *   브라우저 내장 DecompressionStream으로 word/document.xml만 풀어 텍스트를 뽑는다.
 * - 전사문의 시간 표시를 제거하고, 번호 화자 표시(화자 1 등)는 누가 내담자/상담자인지
 *   임의로 단정하지 않은 채 그대로 둔다. 자동완성 분류는 기존 키워드 규칙이 맡는다.
 * - 이 모듈은 네트워크 요청을 하지 않는다.
 */

export const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const MAX_DOCX_BYTES = 30 * 1024 * 1024;
const MAX_DOCUMENT_XML_BYTES = 20 * 1024 * 1024;

export function isDocxFileName(name) {
  return String(name || '').toLowerCase().endsWith('.docx');
}

export function isDocxFile(name, mimeType = '') {
  return isDocxFileName(name) || String(mimeType || '').toLowerCase() === DOCX_MIME_TYPE;
}

// ---------------------------------------------------------------------------
// 전사문 정리: 시간 표시 제거, 번호 화자 표시 감지
// ---------------------------------------------------------------------------

// 00:01 / 00:01:23 / 1:02:03.5 형태. 상담시간 범위(09:00~09:30)는 건드리지 않는다.
const TIMESTAMP_SRC = String.raw`(?:\d{1,2}:[0-5]\d:[0-5]\d|\d{1,2}:[0-5]\d)(?:[.,]\d{1,3})?(?!\s*[~\-]\s*\d)`;
const BRACKETED_TIMESTAMP_RE = new RegExp(
  String.raw`\s*[\[(]\s*${TIMESTAMP_SRC}\s*[\])]\s*`,
  'g'
);
const LEADING_TIMESTAMP_RE = new RegExp(
  String.raw`^${TIMESTAMP_SRC}(?:\s*[-–—|]\s*|\s+|$)`
);
// 화자 1 / 화자1 / 발언자 2 / Speaker 1 / SPEAKER_01 / 화자 A
const NUMBERED_SPEAKER_SRC = String.raw`(화자|발언자|speaker)\s*_?\s*(\d{1,2}|[A-Za-z])(?![0-9가-힣])`;
const NUMBERED_SPEAKER_LINE_RE = new RegExp(
  String.raw`^${NUMBERED_SPEAKER_SRC}\s*(?:[\[(]?\s*${TIMESTAMP_SRC}\s*[\])]?)?\s*[:：\-]?\s*(.*)$`,
  'i'
);
const NUMBERED_SPEAKER_DETECT_RE = new RegExp(
  String.raw`^${NUMBERED_SPEAKER_SRC}\b`,
  'i'
);

/**
 * 불러온 전사 텍스트를 자동완성이 읽기 좋게 정리한다.
 * - 줄머리·괄호 안 시간 표시를 제거한다.
 * - 번호 화자 표시만 있는 줄은 다음 줄 앞에 붙인다(누가 누구인지는 단정하지 않음).
 * @returns {{text: string, removedTimestampCount: number, hasNumberedSpeakers: boolean}}
 */
export function cleanTranscriptText(input) {
  const raw = String(input || '').replace(/\r\n?/g, '\n');
  let removedTimestampCount = 0;
  let hasNumberedSpeakers = false;
  const outLines = [];
  let pendingSpeakerLabel = '';

  for (const rawLine of raw.split('\n')) {
    let line = rawLine.trim();
    if (!line) {
      if (!pendingSpeakerLabel && outLines.length && outLines[outLines.length - 1] !== '') {
        outLines.push('');
      }
      continue;
    }

    // 괄호 시간 표시 제거 (줄머리·중간 모두)
    line = line.replace(BRACKETED_TIMESTAMP_RE, () => {
      removedTimestampCount += 1;
      return ' ';
    }).trim();

    // 줄머리 시간 표시 제거 (예: "00:01:23 화자 1: ...", "00:01 - ...")
    const leading = LEADING_TIMESTAMP_RE.exec(line);
    if (leading && line.length > leading[0].length) {
      removedTimestampCount += 1;
      line = line.slice(leading[0].length).trim();
      if (!line) continue;
    } else if (leading && line.length === leading[0].trim().length) {
      // 시간 표시만 있는 줄은 버린다.
      removedTimestampCount += 1;
      continue;
    }

    // 번호 화자 표시 정규화: "화자1 00:00:05 내용" -> "화자 1: 내용"
    const speakerMatch = NUMBERED_SPEAKER_LINE_RE.exec(line);
    if (speakerMatch) {
      hasNumberedSpeakers = true;
      const label = `${speakerMatch[1]} ${speakerMatch[2]}`;
      const rest = (speakerMatch[3] || '').trim();
      if (/\d{1,2}:[0-5]\d/.test(line.slice(speakerMatch[1].length + speakerMatch[2].length))) {
        removedTimestampCount += 1;
      }
      if (!rest) {
        pendingSpeakerLabel = `${label}:`;
        continue;
      }
      line = `${label}: ${rest}`;
    } else if (NUMBERED_SPEAKER_DETECT_RE.test(line)) {
      hasNumberedSpeakers = true;
    }

    if (pendingSpeakerLabel) {
      line = `${pendingSpeakerLabel} ${line}`;
      pendingSpeakerLabel = '';
    }
    outLines.push(line.replace(/[ \t]{2,}/g, ' '));
  }

  if (pendingSpeakerLabel) outLines.push(pendingSpeakerLabel);

  const text = outLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, removedTimestampCount, hasNumberedSpeakers };
}

// ---------------------------------------------------------------------------
// .docx (zip) 텍스트 추출
// ---------------------------------------------------------------------------

function decodeXmlEntities(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** word/document.xml 문자열에서 문단 단위 텍스트를 뽑는다. */
export function documentXmlToText(xml) {
  const source = String(xml || '');
  const paragraphs = source.split(/<w:p(?:\s[^>]*)?>/).slice(1);
  const lines = [];
  for (const paragraph of paragraphs) {
    const body = paragraph.split(/<\/w:p>/)[0];
    let line = '';
    const tokenRe = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab(?:\s[^>]*)?\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/g;
    let m;
    while ((m = tokenRe.exec(body)) !== null) {
      if (m[1] !== undefined) line += decodeXmlEntities(m[1]);
      else if (m[0].startsWith('<w:tab')) line += ' ';
      else line += '\n';
    }
    lines.push(line.trim());
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function findEndOfCentralDirectory(view, bytes) {
  const minPos = Math.max(0, bytes.length - (65536 + 22));
  for (let pos = bytes.length - 22; pos >= minPos; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) return pos;
  }
  return -1;
}

async function inflateRaw(data) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error(
      '이 브라우저는 Word(.docx) 파일을 직접 읽지 못합니다. AINOTE에서 TXT로 내보내 다시 불러와 주세요.'
    );
  }
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

const DOCX_READ_ERROR =
  'Word(.docx) 파일을 읽지 못했습니다. 파일이 손상됐거나 Word 형식이 아닐 수 있습니다. AINOTE에서 다시 내보내거나 TXT 파일로 불러와 주세요.';

/**
 * .docx 파일(ArrayBuffer/Uint8Array)에서 본문 텍스트를 추출한다.
 * 실패하면 쉬운 안내 문구가 담긴 Error를 던진다.
 */
export async function extractDocxText(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || []);
  if (!bytes.length || bytes.length > MAX_DOCX_BYTES) {
    throw new Error(DOCX_READ_ERROR);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const eocdPos = findEndOfCentralDirectory(view, bytes);
  if (eocdPos < 0) throw new Error(DOCX_READ_ERROR);
  const entryCount = view.getUint16(eocdPos + 10, true);
  let pos = view.getUint32(eocdPos + 16, true);

  let documentEntry = null;
  for (let i = 0; i < entryCount; i += 1) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error(DOCX_READ_ERROR);
    }
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(pos + 46, pos + 46 + nameLength));
    if (name.toLowerCase() === 'word/document.xml') {
      documentEntry = { method, compressedSize, uncompressedSize, localHeaderOffset };
      break;
    }
    pos += 46 + nameLength + extraLength + commentLength;
  }
  if (!documentEntry) throw new Error(DOCX_READ_ERROR);
  if (documentEntry.uncompressedSize > MAX_DOCUMENT_XML_BYTES) {
    throw new Error(DOCX_READ_ERROR);
  }

  const localPos = documentEntry.localHeaderOffset;
  if (localPos + 30 > bytes.length || view.getUint32(localPos, true) !== 0x04034b50) {
    throw new Error(DOCX_READ_ERROR);
  }
  const localNameLength = view.getUint16(localPos + 26, true);
  const localExtraLength = view.getUint16(localPos + 28, true);
  const dataStart = localPos + 30 + localNameLength + localExtraLength;
  const dataEnd = dataStart + documentEntry.compressedSize;
  if (dataEnd > bytes.length) throw new Error(DOCX_READ_ERROR);
  const compressed = bytes.subarray(dataStart, dataEnd);

  let xmlBytes;
  if (documentEntry.method === 0) {
    xmlBytes = compressed;
  } else if (documentEntry.method === 8) {
    try {
      xmlBytes = await inflateRaw(compressed);
    } catch (err) {
      if (err instanceof Error && err.message.includes('TXT')) throw err;
      throw new Error(DOCX_READ_ERROR);
    }
  } else {
    throw new Error(DOCX_READ_ERROR);
  }
  if (xmlBytes.length > MAX_DOCUMENT_XML_BYTES) throw new Error(DOCX_READ_ERROR);

  const xml = new TextDecoder('utf-8').decode(xmlBytes);
  const text = documentXmlToText(xml);
  if (!text) {
    throw new Error('Word(.docx) 파일에서 읽을 수 있는 텍스트를 찾지 못했습니다. AINOTE에서 TXT로 내보내 다시 불러와 주세요.');
  }
  return text;
}
