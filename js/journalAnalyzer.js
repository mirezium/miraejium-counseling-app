/**
 * 외부 유출 없는 한국어 상담일지 자동 완성 엔진
 * 1) 브라우저 내장 구조화 파서 (네트워크 전송 0건)
 * 2) 내 PC 로컬 Ollama (localhost 전용)
 */

import { assertLocalServiceUrl } from './config.js?v=20261219c';

const STOP_WORDS = new Set([
  '그리고', '그러나', '하지만', '그래서', '또한', '대한', '관련', '대해', '통해', '위해',
  '정도', '부분', '이야기', '말씀', '상담', '내담자', '대상자', '상담자', '담당자',
  '오늘', '이번', '최근', '현재', '계속', '매우', '조금', '많이', '것으로', '있는',
  '있음', '없음', '하는', '하고', '하여', '했다', '하였다', '입니다', '습니다', '니다',
  '에서', '으로', '에게', '부터', '까지', '처럼', '같이', '때문', '경우', '생각', '느낌',
]);

const RESULT_KEYWORDS = [
  '개입', '상담자 의견', '상담자 소견', '소견', '평가', '안내', '권유', '권고',
  '지지', '공감', '격려', '연계', '의뢰', '조치', '지원', '제안', '합의', '계획',
  '향후', '목표', '해결 방안', '과제', '교육', '설명함', '지도함', '안내함',
  '연결함', '권장', '도움', '대처', '개선', '판단',
];

const NOTES_KEYWORDS = [
  '비고', '특이사항', '차기', '다음 상담', '다음 일정', '재방문', '예정', '추후',
  '주의사항', '주의', '위기', '안전', '보호자', '연락', '참고', '확인 필요', '미수신',
  '부재', '서류', '준비',
];

/**
 * 전화번호, 주민등록번호, 이메일 등 민감 식별정보를 로컬에서 마스킹
 */
export function maskSensitiveInfo(text, { clientName = '' } = {}) {
  if (!text) return '';
  let out = text
    .replace(/\b\d{6}\s*-\s*[1-4]\d{6}\b/g, '[주민번호 마스킹]')
    .replace(/\b01[016789][-\s]?\d{3,4}[-\s]?\d{4}\b/g, '[연락처 마스킹]')
    .replace(/\b0\d{1,2}[-\s]?\d{3,4}[-\s]?\d{4}\b/g, '[전화번호 마스킹]')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[이메일 마스킹]')
    .replace(/\b\d{4}[-\s]\d{4}[-\s]\d{4}[-\s]\d{4}\b/g, '[카드번호 마스킹]');
  const name = String(clientName || '').trim();
  if (name.length >= 2) {
    out = out.split(name).join('[대상자명 마스킹]');
  }
  return out;
}

/** 마스킹으로 바뀌는 건수를 센다 (적용 전 안내용). */
export function countMaskingChanges(text, options = {}) {
  if (!text) return 0;
  const masked = maskSensitiveInfo(text, options);
  if (masked === text) return 0;
  return (masked.match(/\[[^\]]*마스킹\]/g) || []).length;
}

function cleanFillerNoise(text) {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/(^|\s)(어+|음+|그+|저기+)\.{2,}/g, '$1')
    .trim();
}

/**
 * 정리된 텍스트에 이미 섹션 라벨이 있는 경우 우선 파싱
 */
function parseStructuredLabels(rawText) {
  const lines = rawText.split('\n');
  const sections = {
    topic: [], content: [], result: [], notes: [],
    intervention: [], response: [], evaluation: [], plan: [], risk: [], nextAppointment: [],
  };
  let currentKey = null;
  let matchedCount = 0;

  const headerMatchers = [
    { key: 'topic', regex: /^(?:\[?\s*(?:상담\s*주제|주제|제목)\s*\]?)\s*[:：\-]?\s*(.*)$/i },
    { key: 'content', regex: /^(?:\[?\s*(?:상담\s*내용|주요\s*내용|내용|대화\s*내용)\s*\]?)\s*[:：\-]?\s*(.*)$/i },
    { key: 'result', regex: /^(?:\[?\s*(?:상담\s*결과|상담자\s*의견(?:\s*및\s*개입)?|의견\s*및\s*개입|개입|소견)\s*\]?)\s*[:：\-]?\s*(.*)$/i },
    { key: 'notes', regex: /^(?:\[?\s*(?:비고|특이사항|참고|메모)\s*\]?)\s*[:：\-]?\s*(.*)$/i },
    { key: 'intervention', regex: /^(?:\[?\s*(?:개입|상담자\s*개입)\s*\]?)\s*[:：\-]?\s*(.*)$/i },
    { key: 'response', regex: /^(?:\[?\s*(?:대상자\s*반응|반응)\s*\]?)\s*[:：\-]?\s*(.*)$/i },
    { key: 'evaluation', regex: /^(?:\[?\s*(?:평가|상담자\s*평가)\s*\]?)\s*[:：\-]?\s*(.*)$/i },
    { key: 'plan', regex: /^(?:\[?\s*(?:향후\s*계획|계획)\s*\]?)\s*[:：\-]?\s*(.*)$/i },
    { key: 'risk', regex: /^(?:\[?\s*(?:위험\/?안전|위험도|안전)\s*\]?)\s*[:：\-]?\s*(.*)$/i },
    { key: 'nextAppointment', regex: /^(?:\[?\s*(?:다음\s*약속|차기\s*일정|향후\s*일정)\s*\]?)\s*[:：\-]?\s*(.*)$/i },
  ];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (currentKey && sections[currentKey].length > 0) {
        sections[currentKey].push('');
      }
      continue;
    }

    let foundHeader = false;
    for (const matcher of headerMatchers) {
      const m = matcher.regex.exec(trimmed);
      if (m) {
        currentKey = matcher.key;
        matchedCount += 1;
        if (m[1]?.trim()) {
          sections[currentKey].push(m[1].trim());
        }
        foundHeader = true;
        break;
      }
    }

    if (!foundHeader && currentKey) {
      sections[currentKey].push(trimmed);
    }
  }

  if (matchedCount < 2) {
    return null;
  }

  const join = (key) => sections[key].join('\n').trim();
  return {
    topic: sections.topic.join(' ').trim(),
    content: join('content'),
    result: join('result'),
    notes: join('notes'),
    intervention: join('intervention'),
    response: join('response'),
    evaluation: join('evaluation'),
    plan: join('plan'),
    risk: join('risk'),
    nextAppointment: join('nextAppointment'),
  };
}

function splitIntoSentences(text) {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const sentences = [];
  for (const line of lines) {
    if (/^(상담자|내담자|대상자|담당자|Q|A)\s*[:：]/i.test(line) || /^[-•*]\s/.test(line)) {
      sentences.push(line);
      continue;
    }
    const parts = line
      .split(/(?<=[.?!])\s+/)
      .map((p) => p.trim())
      .filter(Boolean);
    sentences.push(...parts);
  }
  return sentences;
}

function extractTopKeywords(text, limit = 3) {
  const tokens = text.match(/[가-힣]{2,}/g) || [];
  const freq = new Map();
  for (const token of tokens) {
    const normalized = token.replace(/(은|는|이|가|을|를|의|에|와|과|도|로|으로)$/, '');
    if (normalized.length < 2 || STOP_WORDS.has(normalized)) continue;
    freq.set(normalized, (freq.get(normalized) || 0) + 1);
  }
  return Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([word]) => word);
}

function extractSuggestedMeta(text) {
  const meta = {};
  const timeMatch = /\b([01]?\d|2[0-3]):([0-5]\d)\s*[~\-]\s*([01]?\d|2[0-3]):([0-5]\d)\b/.exec(text);
  if (timeMatch) {
    const s = `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`;
    const e = `${timeMatch[3].padStart(2, '0')}:${timeMatch[4]}`;
    meta.timeRange = `${s}~${e}`;
  }
  const dateMatch = /\b(20\d{2})[.\-/년\s]+(0?[1-9]|1[0-2])[.\-/월\s]+(0?[1-9]|[12]\d|3[01])/.exec(text);
  if (dateMatch) {
    meta.date = `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`;
  }
  return meta;
}

/**
 * 브라우저 내장 한국어 규칙 기반 자동 일지 완성
 */
export function analyzeLocallyBuiltIn(rawText, contextMeta = {}) {
  const cleaned = cleanFillerNoise(rawText);
  if (!cleaned) {
    throw new Error('분석할 녹음 변환 내용이나 텍스트가 비어 있습니다.');
  }

  const suggestedMeta = extractSuggestedMeta(cleaned);
  const labeled = parseStructuredLabels(cleaned);
  if (labeled) {
    return {
      topic: labeled.topic || buildFallbackTopic(cleaned, contextMeta),
      content: labeled.content || cleaned,
      result: labeled.result || '',
      notes: labeled.notes || '',
      intervention: labeled.intervention || '',
      response: labeled.response || '',
      evaluation: labeled.evaluation || '',
      plan: labeled.plan || '',
      risk: labeled.risk || '',
      nextAppointment: labeled.nextAppointment || '',
      suggestedMeta,
    };
  }

  const sentences = splitIntoSentences(cleaned);
  const contentLines = [];
  const resultLines = [];
  const notesLines = [];

  for (const s of sentences) {
    const hasNotes = NOTES_KEYWORDS.some((kw) => s.includes(kw));
    const hasResult = RESULT_KEYWORDS.some((kw) => s.includes(kw));

    if (hasNotes && !hasResult) {
      notesLines.push(s);
    } else if (hasResult) {
      resultLines.push(s);
    } else {
      contentLines.push(s);
    }
  }

  // 만약 모든 문장이 결과로만 빠졌거나 내용이 너무 적으면 원문 전체 흐름을 상담 내용에 유지
  const finalContent =
    contentLines.length > 0
      ? formatBulletOrParagraph(contentLines)
      : formatBulletOrParagraph(sentences);

  // 원문에 없는 평가성 문구를 지어내지 않는다. 비어 있으면 상담자가 직접 채운다.
  const finalResult = resultLines.length > 0 ? formatAsActionLines(resultLines) : '';
  const finalNotes = notesLines.length > 0 ? formatAsActionLines(notesLines) : '';

  const topic = buildFallbackTopic(cleaned, contextMeta);

  return {
    topic,
    content: finalContent,
    result: finalResult,
    notes: finalNotes,
    intervention: '',
    response: '',
    evaluation: '',
    plan: '',
    risk: '',
    nextAppointment: '',
    suggestedMeta,
  };
}

function formatBulletOrParagraph(lines) {
  if (lines.length <= 3) return lines.join('\n');
  return lines
    .map((line) => (line.startsWith('-') || line.startsWith('•') || /^(상담자|내담자|대상자|담당자)\s*[:：]/.test(line) ? line : `- ${line}`))
    .join('\n');
}

function formatAsActionLines(lines) {
  return lines
    .map((line) => (line.startsWith('-') || line.startsWith('•') ? line : `- ${line}`))
    .join('\n');
}

function buildFallbackTopic(text, contextMeta) {
  const keywords = extractTopKeywords(text, 3);
  const typeLabel = contextMeta.type ? `${contextMeta.type} 상담` : '상담';
  if (keywords.length > 0) {
    return `${keywords.join('·')} 관련 ${typeLabel}`;
  }
  const firstSentence = splitIntoSentences(text)[0] || '';
  return firstSentence.slice(0, 42) || `${typeLabel} 진행`;
}

/**
 * 내 PC 로컬 Ollama (localhost/127.0.0.1 전용) 연동 자동 일지 완성
 */
export async function analyzeWithLocalOllama(rawText, contextMeta, ollamaUrl, modelName) {
  const parsed = assertLocalServiceUrl(ollamaUrl, 'Ollama');

  const prompt = `다음 상담 기록을 한국어 사회복지/상담기관 표준 '상담일지' 양식에 맞춰 JSON으로만 정리하세요.
실명이나 민감정보를 새로 추측해 넣지 마세요.

[기본 정보]
- 상담방법: ${contextMeta.method || '미지정'}
- 상담유형: ${contextMeta.type || '미지정'}
- 상담시간: ${contextMeta.time || '미지정'}

[상담 원문]
${rawText}

반드시 아래 JSON 키만 사용하여 응답하세요:
{
  "topic": "상담 주제를 한 줄로 요약",
  "content": "상담 내용 요약 (핵심 흐름과 내담자 호소 사항 중심, 줄바꿈 개조식)",
  "result": "상담 결과 (상담자 의견)",
  "intervention": "개입 내용 (원문에 근거가 없으면 빈 문자열)",
  "response": "대상자 반응 (원문에 근거가 없으면 빈 문자열)",
  "evaluation": "평가 (원문에 근거가 없으면 빈 문자열)",
  "plan": "향후 계획 (원문에 근거가 없으면 빈 문자열)",
  "risk": "위험/안전 (원문에 근거가 없으면 빈 문자열)",
  "nextAppointment": "다음 약속 (원문에 근거가 없으면 빈 문자열)",
  "notes": "비고 (특이사항, 없으면 빈 문자열)"
}
원문에 없는 사실이나 평가를 새로 만들지 마세요.`;

  const resp = await fetch(`${parsed.origin}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: modelName || 'qwen2.5:7b',
      prompt,
      format: 'json',
      stream: false,
    }),
  });

  if (!resp.ok) {
    throw new Error(`로컬 Ollama 오류 (${resp.status})`);
  }

  const data = await resp.json();
  let obj;
  try {
    obj = JSON.parse(data.response || '');
  } catch {
    throw new Error('로컬 AI 응답을 해석하지 못했습니다. 원문을 일지에 넣지 않았으니 다시 시도하거나 직접 작성해 주세요.');
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('로컬 AI 응답 형식이 올바르지 않습니다.');
  }
  const pick = (key) => (typeof obj[key] === 'string' ? obj[key].trim().slice(0, 20000) : '');
  return {
    topic: pick('topic') || buildFallbackTopic(rawText, contextMeta),
    content: pick('content'),
    result: pick('result'),
    notes: pick('notes'),
    intervention: pick('intervention'),
    response: pick('response'),
    evaluation: pick('evaluation'),
    plan: pick('plan'),
    risk: pick('risk'),
    nextAppointment: pick('nextAppointment'),
    suggestedMeta: extractSuggestedMeta(rawText),
  };
}
