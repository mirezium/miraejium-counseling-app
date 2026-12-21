/**
 * 외부 유출 없는 한국어 상담일지 자동 완성 엔진
 * 1) 브라우저 내장 구조화 파서 (네트워크 전송 0건)
 * 2) 내 PC 로컬 Ollama (localhost 전용)
 *
 * 자동완성 원칙 (2026-12-19 시설 지시):
 * - 상담 주제(topic)·상담 내용(content)·상담 결과(result) 세 항목만 채운다.
 * - 수퍼비전(notes)은 자동완성이 채우거나 덮어쓰지 않는다. 작성자가 직접 기입한다.
 *   원문에 수퍼비전/비고 라벨이 있으면 유실 방지를 위해 그 내용을 상담 내용에 합치고
 *   수퍼비전 칸은 비워 둔다.
 * - 상담 내용에는 내담자가 말한 내용을, 상담 결과에는 상담자가 말한 내용을 정리한다.
 * - 자동완성 문장의 끝말은 '~함.' 형태로 통일한다. 상담 주제는 명사구를 유지한다.
 */

import { assertLocalServiceUrl } from './config.js?v=20261221f';

const STOP_WORDS = new Set([
  '그리고', '그러나', '하지만', '그래서', '또한', '대한', '관련', '대해', '통해', '위해',
  '정도', '부분', '이야기', '말씀', '상담', '내담자', '대상자', '상담자', '담당자',
  '오늘', '이번', '최근', '현재', '계속', '매우', '조금', '많이', '것으로', '있는',
  '있음', '없음', '하는', '하고', '하여', '했다', '하였다', '입니다', '습니다', '니다',
  '에서', '으로', '에게', '부터', '까지', '처럼', '같이', '때문', '경우', '생각', '느낌',
]);

// 상담자가 말한 내용(안내·권유·설명·약속·연계 등)으로 보는 키워드 -> 상담 결과
const RESULT_KEYWORDS = [
  '개입', '상담자 의견', '상담자 소견', '소견', '평가', '안내', '권유', '권고',
  '지지', '공감', '격려', '연계', '의뢰', '조치', '지원', '제안', '합의', '계획',
  '향후', '목표', '해결 방안', '과제', '교육', '설명', '지도', '연결', '권장',
  '대처', '개선', '판단', '약속', '다음 상담', '차기', '재방문', '연락하기로',
  '확인하기로', '보호자 연락', '안전 계획', '위기 개입', '경과 관찰',
];

// 내담자가 말한 내용(호소·상태·요청)으로 보는 키워드 -> 상담 내용
const CONTENT_KEYWORDS = [
  '호소', '요청', '원한다', '원함', '힘들', '불안', '우울', '잠을', '수면',
  '식사', '통증', '아프', '어려움', '걱정', '거부', '동의', '못 잔다', '못 자',
  '스트레스', '외롭', '답답', '무섭', '화나', '짜증', '피곤',
];

const CLIENT_SPEAKER_LABELS = ['내담자', '대상자', '회원', '이용자'];
const COUNSELOR_SPEAKER_LABELS = ['상담자', '담당자', '직원'];
const SPEAKER_LABEL_RE = new RegExp(
  `^(${[...CLIENT_SPEAKER_LABELS, ...COUNSELOR_SPEAKER_LABELS].join('|')})\\s*[:：]\\s*(.*)$`
);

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

// ---------------------------------------------------------------------------
// 끝말 '~함.' 변환
// ---------------------------------------------------------------------------

/**
 * 문장 하나의 끝말을 '~함.' 형태로 바꾼다. 보수적으로 흔한 종결만 변환하고,
 * 인용부호·숫자·날짜로 끝나는 문장은 깨지 않게 마침표만 붙인다.
 */
export function convertSentenceToHamEnding(sentence) {
  let s = String(sentence || '').trim();
  if (!s) return '';

  // 줄머리 개조식 기호와 '라벨: ' 접두는 보존하고 본문만 변환한다.
  let prefix = '';
  const bullet = /^([-•*]\s+)/.exec(s);
  if (bullet) {
    prefix = bullet[1];
    s = s.slice(bullet[1].length).trim();
  }
  const labelPrefix = /^([가-힣/ ]{2,12}:\s+)(.+)$/.exec(s);
  if (labelPrefix && !/^\d/.test(labelPrefix[2])) {
    prefix += labelPrefix[1];
    s = labelPrefix[2].trim();
  }
  if (!s) return prefix.trim();

  // 끝의 문장부호 제거 (인용부호로 끝나면 변환하지 않고 마침표만 정리)
  if (/["'”’」』]$/.test(s)) {
    return `${prefix}${s.replace(/[.?!…]+(?=["'”’」』]$)/, '')}`;
  }
  s = s.replace(/[.?!…]+$/, '').trim();
  if (!s) return '';

  const rules = [
    // 이미 ~함/~음/~임/~됨 명사형 종결이면 유지 (입니다/이다가 붙은 경우만 제거)
    [/(함|음|임|됨)(?:입니다|이다|이에요|예요)$/, '$1'],
    [/(함|음|임|됨)$/, '$&'],
    // 자다 계열은 보고형으로
    [/(잘\s*못\s*)(?:잔다|자요)$/, '$1잔다고 함'],
    [/(못\s*)(?:잔다|자요)$/, '$1잔다고 함'],
    [/(?:잔다|자요)$/, '잔다고 함'],
    [/(못\s*)(?:잤다|잤어요)$/, '$1잤다고 함'],
    [/(?:잤다|잤어요|잤음)$/, '잤다고 함'],
    [/(은|는)\s*(?:했다|하였습니다|했습니다)$/, '$1 했음'],
    [/(?:하겠습니다|하겠다)$/, '하기로 함'],
    [/겠습니다$/, '겠음'],
    [/갑니다$/, '감'],
    [/옵니다$/, '옴'],
    [/봅니다$/, '봄'],
    [/몰라요$/, '모름'],
    [/워요$/, '움'],
    // 하다 계열 과거/현재/존댓말 -> 함
    [/(?:하였습니다|했습니다|하였다|했다|하였음|했음|했어요)$/, '함'],
    [/(?:합니다|한다|해요|하다|해)$/, '함'],
    // 되다 계열 -> 됨
    [/(?:됐습니다|되었습니다|됐어요|되었다|됐다|됩니다|된다|돼요|되다)$/, '됨'],
    // 있다/없다 -> 있음/없음
    [/(?:있습니다|있어요|있다)$/, '있음'],
    [/(?:없습니다|없어요|없다)$/, '없음'],
    // 이다/입니다 -> 임
    [/(?:입니다|이에요|예요|이다)$/, '임'],
    // 자주 쓰는 형용사
    [/(?:어렵습니다|어려워요|어렵다)$/, '어려움'],
    [/(?:힘듭니다|힘들어요|힘들다)$/, '힘듦'],
    [/(?:아픕니다|아파요|아프다)$/, '아픔'],
    [/(?:싶습니다|싶어요|싶다)$/, '싶음'],
    [/(?:같습니다|같아요|같다)$/, '같음'],
    // 과거 -았/었/였 -> -았음/-었음/-였음 (먹었다 -> 먹었음)
    [/(았|었|였)(?:습니다|어요|다)$/, '$1음'],
    // 현재 -는다 -> -음 (먹는다 -> 먹음)
    [/는다$/, '음'],
    // 존댓말 -아요/-어요/-여요 -> -음 (먹어요 -> 먹음). 자요는 위에서 처리.
    [/(?:아요|어요|여요)$/, '음'],
    // -습니다 -> -음 (먹습니다 -> 먹음)
    [/습니다$/, '음'],
    // 그 밖의 -다 종결은 보고형으로 (…다고 함)
    [/다$/, '다고 함'],
  ];

  for (const [pattern, replacement] of rules) {
    if (pattern.test(s)) {
      return `${prefix}${s.replace(pattern, replacement)}.`;
    }
  }

  if (prefix.includes('다음 약속:') && !/(함|음|임|됨)$/.test(s)) {
    return `${prefix}${s}로 함.`;
  }
  // 명사구·날짜·숫자 등으로 끝나는 조각: 조사로 끝나지 않으면 '~임.'을 붙이고,
  // 조사로 끝나거나 숫자로 끝나면 마침표만 붙여 깨지 않게 한다.
  if (/[\d)\]]$/.test(s) || /(을|를|에|에서|으로|로|와|과|의|에게|부터|까지)$/.test(s)) {
    return `${prefix}${s}.`;
  }
  return `${prefix}${s}임.`;
}

/**
 * 여러 문장/줄로 된 텍스트의 각 문장 끝말을 '~함.'으로 통일한다.
 * 줄바꿈과 개조식 기호는 유지한다.
 */
export function applyHamEndings(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sentences = trimmed
      .split(/(?<=[.?!])\s+/)
      .map((p) => p.trim())
      .filter(Boolean);
    out.push(sentences.map(convertSentenceToHamEnding).filter(Boolean).join(' '));
  }
  return out.join('\n');
}

/** 상담 주제는 명사구 유지: 끝 문장부호만 제거한다. */
function normalizeTopic(topic) {
  return String(topic || '').trim().replace(/[.?!…]+$/, '').trim();
}

// ---------------------------------------------------------------------------
// 구조 라벨 / 화자 라벨 파싱
// ---------------------------------------------------------------------------

function headerMatcher(key, labelPattern, prefix = '') {
  return {
    key,
    prefix,
    regex: new RegExp(
      `^(?:\\[\\s*(?:${labelPattern})\\s*\\]|(?:${labelPattern})\\s*[:：\\-])\\s*(.*)$`,
      'i'
    ),
  };
}

/**
 * 정리된 텍스트에 섹션 라벨이 있는 경우 우선 파싱.
 * 수퍼비전/비고 라벨 내용은 수퍼비전 칸에 자동 입력하지 않고 상담 내용에 합친다.
 */
function parseStructuredLabels(rawText) {
  const lines = rawText.split('\n');
  const sections = { topic: [], content: [], result: [] };
  let currentKey = null;
  let matchedCount = 0;

  // 삭제된 양식 항목(개입·대상자 반응·평가·향후 계획·위험/안전·다음 약속·승인자)의
  // 라벨이 원문에 있으면 내용이 유실되지 않게 남은 항목으로 합친다.
  // 수퍼비전/비고는 작성자 직접 기입 원칙이라 상담 내용에 합치고 칸은 비워 둔다.
  const headerMatchers = [
    headerMatcher('topic', '상담\\s*주제|주제|제목'),
    headerMatcher('content', '상담\\s*내용|주요\\s*내용|내용|대화\\s*내용'),
    headerMatcher('content', '대상자\\s*반응|반응', '대상자 반응: '),
    headerMatcher('content', '수퍼비전|비고|특이사항|참고|메모'),
    headerMatcher('result', '상담\\s*결과|상담자\\s*의견(?:\\s*및\\s*개입)?|의견\\s*및\\s*개입|소견'),
    headerMatcher('result', '개입|상담자\\s*개입', '개입: '),
    headerMatcher('result', '평가|상담자\\s*평가', '평가: '),
    headerMatcher('result', '향후\\s*계획|계획', '향후 계획: '),
    headerMatcher('result', '위험\\/?안전|위험도|안전', '위험/안전: '),
    headerMatcher('result', '다음\\s*약속|차기\\s*일정|향후\\s*일정', '다음 약속: '),
    headerMatcher('result', '승인자', '승인자: '),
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
          sections[currentKey].push(`${matcher.prefix || ''}${m[1].trim()}`);
        } else if (matcher.prefix) {
          sections[currentKey].push(matcher.prefix.trim());
        }
        foundHeader = true;
        break;
      }
    }

    if (!foundHeader && currentKey) {
      sections[currentKey].push(trimmed);
    }
  }

  if (matchedCount < 1) {
    return null;
  }

  const join = (key) => sections[key].join('\n').trim();
  return {
    topic: normalizeTopic(sections.topic.join(' ')),
    content: applyHamEndings(join('content')),
    result: applyHamEndings(join('result')),
  };
}

/**
 * 화자 라벨(내담자:/대상자:/회원:/이용자:, 상담자:/담당자:/직원:)이 있는 전사문을
 * 내담자 발화(상담 내용)와 상담자 발화(상담 결과)로 분리한다.
 * 라벨이 하나도 없으면 null.
 */
function parseSpeakerTurns(rawText) {
  const clientLines = [];
  const counselorLines = [];
  const unlabeledLines = [];
  let topic = '';
  let current = null;
  let turnCount = 0;

  for (const rawLine of rawText.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    const topicMatch = /^(?:\[\s*(?:상담\s*주제|주제|제목)\s*\]|(?:상담\s*주제|주제|제목)\s*[:：\-])\s*(.*)$/i.exec(line);
    if (topicMatch) {
      topic = normalizeTopic(topicMatch[1]);
      current = null;
      continue;
    }

    const speakerMatch = SPEAKER_LABEL_RE.exec(line);
    if (speakerMatch) {
      turnCount += 1;
      current = CLIENT_SPEAKER_LABELS.includes(speakerMatch[1]) ? clientLines : counselorLines;
      if (speakerMatch[2].trim()) current.push(speakerMatch[2].trim());
      continue;
    }

    if (current) current.push(line);
    else unlabeledLines.push(line);
  }

  if (turnCount < 1) return null;
  return { topic, clientLines, counselorLines, unlabeledLines };
}

function splitIntoSentences(text) {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const sentences = [];
  for (const line of lines) {
    if (SPEAKER_LABEL_RE.test(line) || /^[-•*]\s/.test(line)) {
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

/** 라벨 없는 문장 분류: 상담자 행동이면 결과, 그 외(내담자 호소·상태·요청)는 내용. */
function classifySentence(sentence) {
  const s = sentence;
  if (/^(상담자|담당자|직원)(가|는|이)?\s/.test(s)) return 'result';
  if (/^(내담자|대상자|회원|이용자)(가|는|이)?\s/.test(s)) return 'content';
  const hasResult = RESULT_KEYWORDS.some((kw) => s.includes(kw));
  const hasContent = CONTENT_KEYWORDS.some((kw) => s.includes(kw));
  if (hasResult && !hasContent) return 'result';
  if (hasContent) return 'content';
  if (hasResult) return 'result';
  return 'content';
}

function extractTopKeywords(text, limit = 3) {
  const tokens = text.match(/[가-힣]{2,}/g) || [];
  const freq = new Map();
  for (const token of tokens) {
    const normalized = token.replace(/(은|는|이|가|을|를|의|에|와|과|도|로|으로)$/, '');
    if (normalized.length < 2 || STOP_WORDS.has(normalized)) continue;
    if (/(요|다|했다|합니다|해요|했어요)$/.test(normalized)) continue;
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

function formatLines(lines) {
  const converted = lines.map((line) => applyHamEndings(line)).filter(Boolean);
  if (converted.length <= 3) return converted.join('\n');
  return converted
    .map((line) => (line.startsWith('-') || line.startsWith('•') ? line : `- ${line}`))
    .join('\n');
}

/**
 * 브라우저 내장 한국어 규칙 기반 자동 일지 완성.
 * topic/content/result만 반환한다. 수퍼비전(notes)은 반환하지 않는다.
 */
export function analyzeLocallyBuiltIn(rawText, contextMeta = {}) {
  const cleaned = cleanFillerNoise(rawText);
  if (!cleaned) {
    throw new Error('분석할 녹음 변환 내용이나 텍스트가 비어 있습니다.');
  }

  const suggestedMeta = extractSuggestedMeta(cleaned);

  // 1) 화자 라벨이 있으면 내담자 -> 내용, 상담자 -> 결과로 분리
  const turns = parseSpeakerTurns(cleaned);
  if (turns) {
    const contentLines = [...turns.clientLines];
    const resultLines = [...turns.counselorLines];
    for (const line of turns.unlabeledLines) {
      for (const sentence of splitIntoSentences(line)) {
        (classifySentence(sentence) === 'result' ? resultLines : contentLines).push(sentence);
      }
    }
    return {
      topic: turns.topic || buildFallbackTopic(cleaned, contextMeta),
      content: formatLines(contentLines.flatMap((l) => splitIntoSentences(l))),
      result: formatLines(resultLines.flatMap((l) => splitIntoSentences(l))),
      suggestedMeta,
    };
  }

  // 2) 섹션 라벨이 있으면 라벨 기준으로 정리
  const labeled = parseStructuredLabels(cleaned);
  if (labeled) {
    return {
      topic: labeled.topic || buildFallbackTopic(cleaned, contextMeta),
      content: labeled.content || applyHamEndings(cleaned),
      result: labeled.result || '',
      suggestedMeta,
    };
  }

  // 3) 라벨이 없으면 키워드 휴리스틱으로 내담자/상담자 내용을 나눈다
  const sentences = splitIntoSentences(cleaned);
  const contentLines = [];
  const resultLines = [];
  for (const s of sentences) {
    (classifySentence(s) === 'result' ? resultLines : contentLines).push(s);
  }

  // 원문에 없는 평가성 문구를 지어내지 않는다. 비어 있으면 상담자가 직접 채운다.
  return {
    topic: buildFallbackTopic(cleaned, contextMeta),
    content: formatLines(contentLines.length > 0 ? contentLines : sentences),
    result: formatLines(resultLines),
    suggestedMeta,
  };
}

function buildFallbackTopic(text, contextMeta) {
  const withoutSpeakerLabels = text.replace(
    new RegExp(`^(${[...CLIENT_SPEAKER_LABELS, ...COUNSELOR_SPEAKER_LABELS].join('|')})\\s*[:：]\\s*`, 'gm'),
    ''
  );
  const keywords = extractTopKeywords(withoutSpeakerLabels, 3);
  const typeLabel = contextMeta.type ? `${contextMeta.type} 상담` : '상담';
  if (keywords.length > 0) {
    return `${keywords.join('·')} 관련 ${typeLabel}`;
  }
  const firstSentence = splitIntoSentences(text)[0] || '';
  return normalizeTopic(firstSentence.slice(0, 42)) || `${typeLabel} 진행`;
}

/** 로컬 Ollama 프롬프트. topic/content/result만 요청하고 수퍼비전은 요청하지 않는다. */
export function buildOllamaPrompt(rawText, contextMeta = {}) {
  return `다음 상담 기록을 한국어 사회복지/상담기관 표준 '상담일지' 양식에 맞춰 JSON으로만 요약하세요.
원문을 그대로 옮기지 말고 핵심과 세부 내용을 빠뜨리지 않게 요약하세요. 실명이나 민감정보를 새로 추측해 넣지 마세요.

[기본 정보]
- 상담방법: ${contextMeta.method || '미지정'}
- 상담유형: ${contextMeta.type || '미지정'}
- 상담시간: ${contextMeta.time || '미지정'}

[상담 원문]
${rawText}

[요약 규칙]
- 상담 주제(topic), 상담 내용(content), 상담 결과(result) 세 항목만 작성하세요. 수퍼비전은 작성자가 직접 기입하므로 만들지 마세요.
- 원문 문장을 그대로 복사하지 말고, 핵심과 세부 내용을 빠뜨리지 않게 요약하세요. 군말·반복·맞장구·인사말은 제외하세요.
- 상담 내용(content)은 내담자가 말한 내용(호소·상태·요청)을 6~10문장으로 요약하세요. 호소의 배경·변화·구체적 사례를 빠뜨리지 마세요. 원문이 짧으면 그보다 적게 쓰세요.
- 상담 결과(result)는 상담자가 말한 내용(안내·권유·설명·약속·연계 등)을 4~7문장으로 요약하세요. 안내·약속의 세부 내용을 빠뜨리지 마세요. 원문이 짧으면 그보다 적게 쓰세요.
- 원문에 화자 라벨(내담자:/대상자:/회원:/이용자:, 상담자:/담당자:/직원:)이 있으면 그 기준으로 나누세요. 라벨이 없으면 호소·상태·요청은 상담 내용에, 안내·권유·설명·약속은 상담 결과에 넣으세요.
- 숫자·날짜·시간·약속 내용은 원문 그대로 유지하세요.
- 원문에 수퍼비전/비고 라벨 내용이 있으면 별도 항목을 만들지 말고 상담 내용(content)에 합쳐 요약하세요.
- content와 result의 각 문장 끝말은 '~함.' 형태로 통일하세요. 예: "잠을 잘 못 잔다고 함.", "수면 위생을 안내함.", "다음 상담에서 경과를 확인하기로 함."
- 상담 주제(topic)는 명사구로 쓰세요. 예: "수면 어려움 호소". 주제에는 '~함.'을 붙이지 마세요.
- 원문에 없는 사실이나 평가를 새로 만들지 마세요.

반드시 아래 JSON 키만 사용하여 응답하세요:
{
  "topic": "상담 주제 (명사구 한 줄)",
  "content": "상담 내용 요약 (내담자가 말한 내용 6~10문장, 각 문장 '~함.'으로 끝남)",
  "result": "상담 결과 요약 (상담자가 말한 내용 4~7문장, 각 문장 '~함.'으로 끝남)"
}`;
}

/**
 * 내 PC 로컬 Ollama (localhost/127.0.0.1 전용) 연동 자동 일지 완성.
 * topic/content/result만 반환한다. 모델이 notes를 보내도 무시한다.
 *
 * options.useHelper가 켜져 있으면 연결 도우미(127.0.0.1:helperPort)의
 * /ollama/api/generate 경로를 거쳐 전달한다. 브라우저가 Ollama 직접 접속을
 * CORS로 막는 환경에서도 동작하기 위해서다. 도우미를 끄면 Ollama에 직접 연결한다.
 */
export async function analyzeWithLocalOllama(rawText, contextMeta, ollamaUrl, modelName, options = {}) {
  const parsed = assertLocalServiceUrl(ollamaUrl, 'Ollama');
  const prompt = buildOllamaPrompt(rawText, contextMeta);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const useHelper = options.useHelper !== false;
  const helperPort = Number(options.helperPort) || 46589;
  const ollamaPort = Number(parsed.port) || 11434;
  const url = useHelper
    ? `http://127.0.0.1:${helperPort}/ollama/api/generate`
    : `${parsed.origin}/api/generate`;
  const headers = { 'Content-Type': 'application/json' };
  if (useHelper) {
    headers['X-Ainote-Helper'] = '1';
    headers['X-Ollama-Upstream-Port'] = String(ollamaPort);
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutMs = Number(options.timeoutMs) || 180000;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let resp;
  try {
    resp = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelName || 'qwen2.5:7b',
        prompt,
        format: 'json',
        stream: false,
        options: { temperature: 0.2 },
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (err) {
    const timedOut = err && err.name === 'AbortError';
    const error = new Error(
      timedOut
        ? '로컬 AI(Ollama) 응답이 너무 오래 걸립니다. 모델이 처음 실행 중이면 잠시 뒤 다시 시도해 주세요.'
        : useHelper
          ? '연결 도우미 또는 로컬 AI(Ollama)에 연결하지 못했습니다. 도우미 프로그램과 Ollama가 실행 중인지 확인해 주세요.'
          : '로컬 AI(Ollama)에 연결하지 못했습니다. Ollama가 실행 중인지 확인해 주세요.'
    );
    error.code = 'OLLAMA_UNREACHABLE';
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!resp.ok) {
    let message;
    if (resp.status === 404) {
      message = `로컬 AI 모델(${modelName || 'qwen2.5:7b'})을 찾을 수 없습니다. 명령 프롬프트에서 ollama pull ${modelName || 'qwen2.5:7b'} 를 실행해 모델을 받아 주세요.`;
    } else if (resp.status === 502) {
      message = '연결 도우미는 켜져 있지만 로컬 AI(Ollama)에 닿지 못했습니다. Ollama가 실행 중인지 확인해 주세요.';
    } else {
      message = `로컬 AI(Ollama) 오류 (${resp.status})`;
    }
    const error = new Error(message);
    error.code = resp.status === 502 ? 'OLLAMA_UNREACHABLE' : 'OLLAMA_ERROR';
    throw error;
  }

  const data = await resp.json();
  let obj;
  try {
    obj = JSON.parse(data.response || '');
  } catch {
    const error = new Error('로컬 AI 응답을 해석하지 못했습니다.');
    error.code = 'OLLAMA_BAD_RESPONSE';
    throw error;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    const error = new Error('로컬 AI 응답 형식이 올바르지 않습니다.');
    error.code = 'OLLAMA_BAD_RESPONSE';
    throw error;
  }
  const pick = (key) => (typeof obj[key] === 'string' ? obj[key].trim().slice(0, 20000) : '');
  return {
    topic: normalizeTopic(pick('topic')) || buildFallbackTopic(rawText, contextMeta),
    content: applyHamEndings(pick('content')),
    result: applyHamEndings(pick('result')),
    suggestedMeta: extractSuggestedMeta(rawText),
  };
}

/**
 * 자동완성 실행. 기본은 로컬 AI(Ollama) 요약이고, 연결되지 않으면 규칙 방식으로
 * 자동 대체하되 그 사실과 이유를 결과에 담아 화면에서 분명히 알린다(조용한 대체 금지).
 * 사용자가 규칙 방식(builtin)을 직접 고른 경우 그대로 존중한다.
 */
export async function analyzeJournal(rawText, contextMeta, options = {}) {
  const engine = options.engine === 'builtin' ? 'builtin' : 'ollama';
  if (engine === 'builtin') {
    return { ...analyzeLocallyBuiltIn(rawText, contextMeta), engineUsed: 'builtin', fallbackReason: '' };
  }
  try {
    const result = await analyzeWithLocalOllama(
      rawText,
      contextMeta,
      options.ollamaUrl,
      options.ollamaModel,
      options
    );
    if (!result.content && !result.result) {
      throw Object.assign(new Error('로컬 AI 요약 결과가 비어 있습니다.'), { code: 'OLLAMA_BAD_RESPONSE' });
    }
    return { ...result, engineUsed: 'ollama', fallbackReason: '' };
  } catch (err) {
    return {
      ...analyzeLocallyBuiltIn(rawText, contextMeta),
      engineUsed: 'builtin',
      fallbackReason: err.message,
    };
  }
}
