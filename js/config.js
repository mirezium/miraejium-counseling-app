/**
 * 상담일지앱 기본 상수 및 선택 옵션 정의
 */

export const ALLOWED_EMAIL_DOMAIN = 'mirezium.com';

export const APP_VERSION = '2026.12.19';
export const APP_LAST_UPDATED = '2026-12-19';

/**
 * 시설 정책 값은 이 한곳에서만 채운다. 비워 두면 화면에는
 * "시설 규정에 따릅니다" 수준의 중립 안내만 표시되며, 값을 지어내지 않는다.
 * privacyPolicyUrl은 https 주소만 링크로 표시된다.
 */
export const FACILITY_POLICY = {
  retentionPeriod: '', // 예: '상담 종료 후 5년' (시설 규정 확인 후 입력)
  destructionOwner: '', // 파기 담당자/부서
  privacyPolicyUrl: '', // 개인정보처리방침 링크
  supportContact: '', // 로그인 실패 시 문의처 (이름·내선 등)
};

export const COUNSELING_METHODS = [
  '내방',
  '전화',
  '방문',
  '서신',
  '온라인',
  '기타 상담',
];

export const COUNSELING_TYPES = [
  '개별',
  '집단',
  '가족',
  '기타 상담',
];

export const AUDIO_EXTENSIONS = [
  '.m4a',
  '.mp3',
  '.wav',
  '.webm',
  '.ogg',
  '.aac',
  '.flac',
  '.mp4',
];

export const TEXT_EXTENSIONS = [
  '.txt',
  '.md',
  '.csv',
];

/**
 * 30분 간격 시간 목록 생성 (08:00 ~ 22:00)
 */
export function buildHalfHourPoints(startHour = 8, endHour = 22) {
  const points = [];
  for (let h = startHour; h <= endHour; h++) {
    const hh = String(h).padStart(2, '0');
    points.push(`${hh}:00`);
    if (h < endHour) {
      points.push(`${hh}:30`);
    }
  }
  return points;
}

/**
 * 30분 단위 슬롯 목록 생성 (예: 09:00~09:30)
 */
export function buildHalfHourSlots(startHour = 8, endHour = 22) {
  const points = buildHalfHourPoints(startHour, endHour);
  const slots = [];
  for (let i = 0; i < points.length - 1; i++) {
    slots.push(`${points[i]}~${points[i + 1]}`);
  }
  return slots;
}

export function getTodayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatKoreanDate(isoDate) {
  if (!isoDate) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  return `${match[1]}. ${match[2]}. ${match[3]}.`;
}

export const DEFAULT_GOOGLE_CLIENT_ID =
  '720640322680-66pq6mtmj7qtcbtpc6bb9786rtpcnts8.apps.googleusercontent.com';

export const DEFAULT_SHARED_FOLDER_PATH = ['Google 프로그램', '상담일지'];

export const DEFAULT_SETTINGS = {
  googleClientId: DEFAULT_GOOGLE_CLIENT_ID,
  defaultFolderPath: DEFAULT_SHARED_FOLDER_PATH.join('/'),
  sourceFolderId: '',
  saveFolderId: '',
  localWhisperUrl: 'http://127.0.0.1:8000/transcribe',
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen2.5:7b',
  sharedPcMode: true, // 공용 PC 기본값: 로컬 영구 저장 안 함, 로그아웃/유휴 시 초기화
  settingsVersion: 2,
  sharedPcModeNoticePending: false,
};

export const INTERVENTION_TEMPLATES = ['경청·공감', '정서 지지', '정보 제공·안내', '문제 해결 논의', '자원 연계·의뢰', '안전 계획 확인', '해당 없음'];
export const RESPONSE_TEMPLATES = ['안정적으로 참여함', '감정 표현이 늘어남', '일부 주제에 회피 반응', '계획에 동의함', '추가 확인 필요', '해당 없음'];
export const PLAN_TEMPLATES = ['다음 상담에서 경과 확인', '일상생활 과제 점검', '가족·보호자 연락 검토', '지역 자원 연계 검토', '위기 시 연락 방법 재확인', '해당 없음'];
export const RISK_OPTIONS = ['해당 없음', '낮음', '보통', '높음 — 즉시 조치/연계 필요'];
/** 로컬 AI 서비스 주소는 localhost 계열만 허용한다(외부 AI 서버 전송 차단). */
export function assertLocalServiceUrl(rawUrl, label = '로컬 AI 서버') {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error(`${label} 주소 형식이 올바르지 않습니다.`);
  }
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname)) {
    throw new Error(
      `개인정보 보호를 위해 ${label}는 localhost 또는 127.0.0.1 주소만 허용됩니다. 외부 서버 주소는 사용할 수 없습니다.`
    );
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`${label} 주소는 http 또는 https여야 합니다.`);
  }
  return parsed;
}

export const IDLE_LOCK_MS_SHARED = 10 * 60 * 1000;
export const IDLE_LOCK_MS_NORMAL = 30 * 60 * 1000;

/** 5분 간격 시간 목록 (00:00 ~ 23:55) */
export function buildFiveMinutePoints() {
  const points = [];
  for (let mins = 0; mins < 24 * 60; mins += 5) {
    points.push(`${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`);
  }
  return points;
}
