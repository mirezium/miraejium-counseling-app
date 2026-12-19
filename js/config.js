/**
 * 상담일지앱 기본 상수 및 선택 옵션 정의
 */

export const ALLOWED_EMAIL_DOMAIN = 'mirezium.com';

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
  sharedPcMode: false,
};
