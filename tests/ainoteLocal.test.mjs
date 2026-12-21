import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AINOTE_PORT,
  buildAinoteBaseUrl,
  normalizeAinotePort,
  normalizeUpdateTimeMs,
  sortRecentNotes,
  createAinoteClient,
} from '../js/ainoteLocal.js';

function jsonResponse(payload, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => payload };
}

test('AINOTE 주소는 127.0.0.1/localhost만 허용하고 외부 주소는 차단', () => {
  assert.equal(buildAinoteBaseUrl(), `http://127.0.0.1:${DEFAULT_AINOTE_PORT}`);
  assert.equal(buildAinoteBaseUrl({ host: 'localhost', port: 12345 }), 'http://localhost:12345');
  assert.throws(() => buildAinoteBaseUrl({ host: 'example.com' }), /외부 서버 주소는 사용할 수 없습니다/);
  assert.throws(() => createAinoteClient({ host: '192.168.0.10' }), /127\.0\.0\.1\/localhost/);
});

test('AINOTE 포트 검증', () => {
  assert.equal(normalizeAinotePort(''), DEFAULT_AINOTE_PORT);
  assert.equal(normalizeAinotePort('46588'), 46588);
  assert.throws(() => normalizeAinotePort('0'), /1~65535/);
  assert.throws(() => normalizeAinotePort('99999'), /1~65535/);
  assert.throws(() => normalizeAinotePort('abc'), /1~65535/);
});

test('updateTime 초/밀리초 정규화와 최근 순 정렬·기간 필터', () => {
  assert.equal(normalizeUpdateTimeMs(1700000000), 1700000000000);
  assert.equal(normalizeUpdateTimeMs(1700000000000), 1700000000000);
  assert.equal(normalizeUpdateTimeMs(''), 0);
  const nowMs = Date.UTC(2026, 11, 21);
  const notes = sortRecentNotes(
    [
      { id: 'old', name: '오래된 노트', type: 'file', updateTime: nowMs - 40 * 86400000 },
      { id: 'b', name: '가상 노트 B', type: 'file', updateTime: (nowMs - 86400000) / 1000 },
      { id: 'a', name: '가상 노트 A', type: 'file', updateTime: nowMs - 3600000 },
      { id: 'folder1', name: '폴더', type: 'folder', updateTime: nowMs },
      { name: '아이디 없음', type: 'file', updateTime: nowMs },
    ],
    { days: 30, limit: 50, nowMs }
  );
  assert.deepEqual(notes.map((n) => n.id), ['a', 'b']);
});

test('health 확인과 토큰 헤더 전송', async () => {
  const calls = [];
  const client = createAinoteClient({
    token: '가상토큰',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({
        code: 200,
        msg: 'Success',
        data: { enabled: true, status: 'ok', service: 'open-model-note', capabilities: [] },
      });
    },
  });
  const health = await client.checkHealth();
  assert.equal(health.enabled, true);
  assert.equal(calls[0].url, 'http://127.0.0.1:46588/open-model-note/health');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer 가상토큰');
});

test('토큰이 없으면 Authorization 헤더를 보내지 않음', async () => {
  let seenHeaders;
  const client = createAinoteClient({
    fetchImpl: async (url, options) => {
      seenHeaders = options.headers;
      return jsonResponse({ code: 200, data: [] });
    },
  });
  await client.listRecentNotes();
  assert.equal(seenHeaders.Authorization, undefined);
});

test('목록 가져오기: fileList 호출과 정렬', async () => {
  const nowMs = Date.UTC(2026, 11, 21);
  const client = createAinoteClient({
    port: 46599,
    fetchImpl: async (url) => {
      assert.ok(url.startsWith('http://127.0.0.1:46599/open-model-note/fileList'));
      return jsonResponse({
        code: 200,
        data: [
          { id: '1', name: '가상 상담 메모 1', type: 'file', updateTime: nowMs - 2 * 86400000 },
          { id: '2', name: '가상 상담 메모 2', type: 'file', updateTime: nowMs - 86400000 },
        ],
      });
    },
  });
  const notes = await client.listRecentNotes({ nowMs });
  assert.deepEqual(notes.map((n) => n.id), ['2', '1']);
});

test('내용 가져오기: 전사 텍스트 반환', async () => {
  const client = createAinoteClient({
    fetchImpl: async (url) => {
      assert.ok(url.includes('/open-model-note/file/content?id=note-1'));
      return jsonResponse({
        code: 200,
        data: {
          id: 'note-1',
          name: '가상 녹음 노트',
          type: 'RECORD',
          content: '내담자: 가상 내용입니다.\n상담자: 가상 안내입니다.',
        },
      });
    },
  });
  const note = await client.getNoteContent('note-1');
  assert.match(note.content, /가상 내용/);
  await assert.rejects(() => client.getNoteContent(''), /먼저 선택/);
});

test('연결 실패 시 PC 앱·브라우저 로컬 접속 안내', async () => {
  const client = createAinoteClient({
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  await assert.rejects(
    () => client.checkHealth(),
    /AINOTE PC 앱이 이 컴퓨터에서 실행 중인지.*브라우저가 로컬 접속을 막았을 수도/
  );
});

test('타임아웃과 인증 오류, 비정상 응답 처리', async () => {
  const timeoutClient = createAinoteClient({
    timeoutMs: 1000,
    fetchImpl: async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    },
  });
  await assert.rejects(() => timeoutClient.checkHealth(), /응답이 늦어 중단/);

  const authClient = createAinoteClient({
    fetchImpl: async () => jsonResponse({}, { ok: false, status: 401 }),
  });
  await assert.rejects(() => authClient.listRecentNotes(), /토큰을 확인/);

  const badCodeClient = createAinoteClient({
    fetchImpl: async () => jsonResponse({ code: 500, msg: '가상 오류 본문', data: null }),
  });
  await assert.rejects(() => badCodeClient.listRecentNotes(), /처리하지 못했습니다/);

  const badShapeClient = createAinoteClient({
    fetchImpl: async () => jsonResponse({ code: 200, data: { not: 'array' } }),
  });
  await assert.rejects(() => badShapeClient.listRecentNotes(), /목록 형식이 올바르지/);

  const noContentClient = createAinoteClient({
    fetchImpl: async () => jsonResponse({ code: 200, data: { id: 'x', name: '가상', content: null } }),
  });
  await assert.rejects(() => noContentClient.getNoteContent('x'), /전사 텍스트가 없습니다/);
});

test('연결 도우미 경유: 도우미 포트로 요청하고 전용 헤더를 보냄', async () => {
  const calls = [];
  const client = createAinoteClient({
    useHelper: true,
    helperPort: 46589,
    port: 46588,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({
        code: 200,
        data: { enabled: true, status: 'ok', service: 'open-model-note', capabilities: [] },
      });
    },
  });
  await client.checkHealth();
  assert.equal(calls[0].url, 'http://127.0.0.1:46589/open-model-note/health');
  assert.equal(calls[0].options.headers['X-Ainote-Helper'], '1');
  assert.equal(calls[0].options.headers['X-Ainote-Upstream-Port'], '46588');
  assert.equal(client.useHelper, true);
});

test('도우미 연결 실패 안내와 502(PC 앱 미연결) 구분', async () => {
  const downClient = createAinoteClient({
    useHelper: true,
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  await assert.rejects(
    () => downClient.checkHealth(),
    /연결 도우미 프로그램\(ainote-helper\.exe\)이 실행 중인지.*AINOTE PC 앱이 실행 중이고/
  );

  const upstreamDownClient = createAinoteClient({
    useHelper: true,
    fetchImpl: async () => jsonResponse({ code: 502 }, { ok: false, status: 502 }),
  });
  await assert.rejects(
    () => upstreamDownClient.checkHealth(),
    /연결 도우미는 실행 중이지만 AINOTE PC 앱에 닿지 못했습니다/
  );
});

test('직접 연결 선택 시 PC 앱 포트로 요청하고 도우미 헤더만 보냄', async () => {
  let seen;
  const client = createAinoteClient({
    useHelper: false,
    port: 46588,
    fetchImpl: async (url, options) => {
      seen = { url, options };
      return jsonResponse({ code: 200, data: [] });
    },
  });
  await client.listRecentNotes();
  assert.ok(seen.url.startsWith('http://127.0.0.1:46588/open-model-note/fileList'));
  assert.equal(seen.options.headers['X-Ainote-Helper'], '1');
  assert.equal(seen.options.headers['X-Ainote-Upstream-Port'], undefined);
});
