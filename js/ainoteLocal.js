/**
 * AINOTE PC 앱 로컬 API 클라이언트 (읽기 전용).
 *
 * 같은 컴퓨터에서 실행 중인 AINOTE PC 앱이 여는 로컬 통로
 * (기본 http://127.0.0.1:46588)로 최근 노트 목록과 녹음 노트의
 * 전사 텍스트만 읽어 온다. 노트를 만들거나 고치거나 지우는 기능은 없다.
 * AINOTE PC 앱은 CORS 허용 헤더를 주지 않아 브라우저가 직접 접속을
 * 막으므로, 기본으로는 같은 컴퓨터의 연결 도우미(기본 127.0.0.1:46589)를
 * 거쳐 읽는다. 설정에서 도우미 없이 직접 연결도 선택할 수 있다.
 *
 * 개인정보 원칙: 주소는 127.0.0.1/localhost만 허용한다. 외부 서버로는
 * 어떤 요청도 보내지 않으며, 가져온 목록·내용은 이 모듈이 저장하지 않는다.
 */

export const DEFAULT_AINOTE_PORT = 46588;
export const DEFAULT_HELPER_PORT = 46589;
export const AINOTE_ALLOWED_HOSTS = ['127.0.0.1', 'localhost'];

const HELPER_CONNECTION_GUIDE =
  '먼저 이 컴퓨터에서 AINOTE 연결 도우미 프로그램(ainote-helper.exe)이 실행 중인지 확인해 주세요. ' +
  '그다음 AINOTE PC 앱이 실행 중이고 로그인·동기화가 켜져 있는지 확인해 주세요. ' +
  '그래도 안 되면 파일로 내보내 불러오는 방식을 이용해 주세요.';
const DIRECT_CONNECTION_GUIDE =
  'AINOTE PC 앱이 이 컴퓨터에서 실행 중인지, 로그인·동기화가 켜져 있는지 확인해 주세요. ' +
  '브라우저가 로컬 접속을 막았을 수도 있습니다. 주소창 왼쪽 자물쇠(사이트 설정)에서 ' +
  '로컬 네트워크 접속이 허용됐는지 확인하거나, 연결 도우미 사용을 켜 주세요.';

/** 포트 값을 검증한다. 비어 있으면 기본 포트를 쓴다. */
export function normalizeAinotePort(value, fallback = DEFAULT_AINOTE_PORT, label = 'AINOTE 로컬 포트') {
  if (value === '' || value === null || value === undefined) return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${label}는 1~65535 사이의 숫자여야 합니다.`);
  }
  return port;
}

/**
 * 로컬 API 기본 주소를 만든다. 호스트는 127.0.0.1/localhost만 허용하고,
 * 외부 주소가 들어오면 차단한다(상담 내용이 외부로 나가지 않게).
 */
export function buildAinoteBaseUrl({ host = '127.0.0.1', port = DEFAULT_AINOTE_PORT } = {}) {
  const cleanHost = String(host || '').trim().toLowerCase();
  if (!AINOTE_ALLOWED_HOSTS.includes(cleanHost)) {
    throw new Error(
      '개인정보 보호를 위해 AINOTE 자동 가져오기는 이 컴퓨터(127.0.0.1/localhost)의 ' +
        'AINOTE PC 앱에만 연결할 수 있습니다. 외부 서버 주소는 사용할 수 없습니다.'
    );
  }
  return `http://${cleanHost}:${normalizeAinotePort(port)}`;
}

/** updateTime(초 또는 밀리초 epoch)을 밀리초로 맞춘다. 알 수 없으면 0. */
export function normalizeUpdateTimeMs(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  // 초 단위 epoch는 1e11보다 작고, 밀리초 단위는 그보다 크다.
  return num < 1e11 ? num * 1000 : num;
}

/** 노트 목록 항목을 화면용으로 정규화한다. 형식이 어긋난 항목은 버린다. */
export function normalizeNoteItem(item) {
  if (!item || typeof item !== 'object') return null;
  const id = String(item.id ?? '').trim();
  if (!id) return null;
  return {
    id,
    name: String(item.name ?? '').trim() || '(제목 없음)',
    type: String(item.type ?? 'file'),
    updateTimeMs: normalizeUpdateTimeMs(item.updateTime),
  };
}

/** 최근 수정 순으로 정렬하고, 기간·개수 제한을 적용한다(순수 함수). */
export function sortRecentNotes(items, { days = 30, limit = 50, nowMs = Date.now() } = {}) {
  const normalized = (Array.isArray(items) ? items : [])
    .map(normalizeNoteItem)
    .filter((item) => item && item.type !== 'folder');
  const cutoff = days > 0 ? nowMs - days * 24 * 60 * 60 * 1000 : 0;
  return normalized
    .filter((item) => item.updateTimeMs === 0 || item.updateTimeMs >= cutoff)
    .sort((a, b) => b.updateTimeMs - a.updateTimeMs)
    .slice(0, Math.max(1, limit));
}

function assertApiEnvelope(payload, label) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`AINOTE PC 앱 응답 형식이 올바르지 않습니다(${label}). 앱 버전을 확인해 주세요.`);
  }
  if (Number(payload.code) !== 200) {
    // 응답 본문(msg)은 노트 제목 등이 섞일 수 있어 화면에 그대로 표시하지 않는다.
    throw new Error(
      `AINOTE PC 앱이 요청을 처리하지 못했습니다(${label}, 코드 ${payload.code ?? '알 수 없음'}). ` +
        'PC 앱에서 로그인·동기화 상태를 확인해 주세요.'
    );
  }
  return payload.data;
}

/**
 * 로컬 API 클라이언트를 만든다. fetchImpl을 주입할 수 있어 테스트가 쉽다.
 * 토큰은 선택 사항이며, 있으면 Authorization: Bearer 헤더로만 보낸다.
 */
export function createAinoteClient({
  host = '127.0.0.1',
  port = DEFAULT_AINOTE_PORT,
  useHelper = false,
  helperPort = DEFAULT_HELPER_PORT,
  token = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
} = {}) {
  const ainotePort = normalizeAinotePort(port);
  const cleanHelperPort = normalizeAinotePort(helperPort, DEFAULT_HELPER_PORT, '연결 도우미 포트');
  const baseUrl = buildAinoteBaseUrl({ host, port: useHelper ? cleanHelperPort : ainotePort });
  const connectionGuide = useHelper ? HELPER_CONNECTION_GUIDE : DIRECT_CONNECTION_GUIDE;
  const cleanToken = String(token || '').trim();
  if (typeof fetchImpl !== 'function') {
    throw new Error('이 브라우저에서는 AINOTE 자동 가져오기를 사용할 수 없습니다.');
  }

  async function request(path, params = {}, label = '요청') {
    const url = new URL(`${baseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== '' && value !== null && value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
    const headers = { Accept: 'application/json', 'X-Ainote-Helper': '1' };
    if (useHelper) headers['X-Ainote-Upstream-Port'] = String(ainotePort);
    if (cleanToken) headers.Authorization = `Bearer ${cleanToken}`;

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), Math.max(1000, timeoutMs))
      : null;
    let resp;
    try {
      resp = await fetchImpl(url.toString(), {
        method: 'GET',
        headers,
        signal: controller?.signal,
        cache: 'no-store',
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new Error(`AINOTE PC 앱 응답이 늦어 중단했습니다(${label}). ${connectionGuide}`);
      }
      throw new Error(`AINOTE PC 앱에 연결하지 못했습니다(${label}). ${connectionGuide}`);
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (useHelper && resp.status === 502) {
      throw new Error(
        `연결 도우미는 실행 중이지만 AINOTE PC 앱에 닿지 못했습니다(${label}). ` +
          'AINOTE PC 앱이 실행 중이고 로그인·동기화가 켜져 있는지, 설정의 AINOTE 포트가 맞는지 확인해 주세요.'
      );
    }
    if (resp.status === 401 || resp.status === 403) {
      throw new Error(
        'AINOTE PC 앱이 인증을 요구합니다. [설정 / 보안]에서 AINOTE 로컬 토큰을 확인해 주세요.'
      );
    }
    if (!resp.ok) {
      throw new Error(
        `AINOTE PC 앱 요청이 실패했습니다(${label}, HTTP ${resp.status}). PC 앱 버전을 확인해 주세요.`
      );
    }
    let payload;
    try {
      payload = await resp.json();
    } catch {
      throw new Error(`AINOTE PC 앱 응답을 읽지 못했습니다(${label}). 앱 버전을 확인해 주세요.`);
    }
    return assertApiEnvelope(payload, label);
  }

  return {
    baseUrl,
    useHelper: Boolean(useHelper),

    /** 로컬 서비스가 켜져 있는지 확인한다. */
    async checkHealth() {
      const data = await request('/open-model-note/health', {}, '연결 확인');
      if (!data || typeof data !== 'object' || data.enabled === false) {
        throw new Error(
          'AINOTE PC 앱의 로컬 연결이 꺼져 있습니다. PC 앱 설정에서 연결 기능을 켜고 다시 시도해 주세요.'
        );
      }
      return {
        enabled: data.enabled !== false,
        status: String(data.status ?? ''),
        service: String(data.service ?? ''),
        capabilities: Array.isArray(data.capabilities) ? data.capabilities.map(String) : [],
      };
    },

    /**
     * 최근 노트 목록을 가져온다. 기간 필터는 시간 단위 차이를 피하려고
     * 이쪽에서 적용하고, 결과는 최근 수정 순으로 정렬한다.
     */
    async listRecentNotes({ days = 30, limit = 50, nowMs = Date.now() } = {}) {
      const data = await request('/open-model-note/fileList', {}, '노트 목록');
      if (!Array.isArray(data)) {
        throw new Error('AINOTE PC 앱 노트 목록 형식이 올바르지 않습니다. 앱 버전을 확인해 주세요.');
      }
      return sortRecentNotes(data, { days, limit, nowMs });
    },

    /** 노트 하나의 본문(녹음 노트는 전사 텍스트)을 가져온다. */
    async getNoteContent(id) {
      const cleanId = String(id ?? '').trim();
      if (!cleanId) throw new Error('가져올 노트를 먼저 선택해 주세요.');
      const data = await request('/open-model-note/file/content', { id: cleanId }, '노트 내용');
      if (!data || typeof data !== 'object' || typeof data.content !== 'string') {
        throw new Error(
          '선택한 노트에서 읽을 수 있는 전사 텍스트가 없습니다. 녹음 노트인지, 전사가 끝났는지 확인해 주세요.'
        );
      }
      return {
        id: String(data.id ?? cleanId),
        name: String(data.name ?? '').trim() || '(제목 없음)',
        type: data.type ?? '',
        content: data.content,
      };
    },
  };
}
