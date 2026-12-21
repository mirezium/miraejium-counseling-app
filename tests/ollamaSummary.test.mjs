import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOllamaPrompt, analyzeWithLocalOllama, analyzeJournal } from '../js/journalAnalyzer.js';
import { migrateSettings } from '../js/storage.js';
import { DEFAULT_SETTINGS } from '../js/config.js';

const fakeRaw = '내담자: 요즘 잠을 잘 못 자요. 어제도 새벽에 깼어요.\n상담자: 수면 위생을 안내했습니다. 다음 주에 경과를 확인하기로 했습니다.';

function fakeOllamaFetch(seen) {
  return async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return {
      ok: true,
      json: async () => ({
        response: JSON.stringify({
          topic: '수면 어려움 호소',
          content: '잠을 잘 못 잔다고 함.',
          result: '수면 위생을 안내함. 다음 주 경과를 확인하기로 함.',
          notes: '자동으로 채워지면 안 됨',
        }),
      }),
    };
  };
}

test('Ollama 프롬프트는 요약 중심으로 문장 수·제외 항목을 명시한다', () => {
  const prompt = buildOllamaPrompt(fakeRaw, {});
  assert.ok(prompt.includes('그대로 복사하지 말고'));
  assert.ok(prompt.includes('6~10문장'));
  assert.ok(prompt.includes('4~7문장'));
  assert.ok(prompt.includes('군말·반복·맞장구'));
  assert.ok(prompt.includes('숫자·날짜·시간·약속'));
  assert.ok(prompt.includes('원문에 없는 사실이나 평가'));
  assert.ok(!prompt.includes('"notes"'));
});

test('도우미 경유 시 도우미 경로와 전용 헤더로 Ollama에 전달한다', async () => {
  const seen = [];
  const result = await analyzeWithLocalOllama(fakeRaw, {}, 'http://127.0.0.1:11434', 'qwen2.5:7b', {
    useHelper: true,
    helperPort: 46589,
    fetchImpl: fakeOllamaFetch(seen),
  });
  assert.equal(seen[0].url, 'http://127.0.0.1:46589/ollama/api/generate');
  assert.equal(seen[0].headers['X-Ainote-Helper'], '1');
  assert.equal(seen[0].headers['X-Ollama-Upstream-Port'], '11434');
  assert.equal(result.content, '잠을 잘 못 잔다고 함.');
  assert.ok(!('notes' in result));
});

test('도우미 미사용 시 Ollama에 직접 연결한다', async () => {
  const seen = [];
  await analyzeWithLocalOllama(fakeRaw, {}, 'http://127.0.0.1:11434', 'qwen2.5:7b', {
    useHelper: false,
    fetchImpl: fakeOllamaFetch(seen),
  });
  assert.equal(seen[0].url, 'http://127.0.0.1:11434/api/generate');
  assert.ok(!('X-Ainote-Helper' in seen[0].headers));
});

test('로컬 AI 연결 실패 시 규칙 방식으로 대체하고 이유를 알린다', async () => {
  const result = await analyzeJournal(fakeRaw, {}, {
    engine: 'ollama',
    ollamaUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'qwen2.5:7b',
    useHelper: true,
    helperPort: 46589,
    fetchImpl: async () => { throw new TypeError('fetch failed'); },
  });
  assert.equal(result.engineUsed, 'builtin');
  assert.ok(result.fallbackReason.includes('연결하지 못했습니다'));
  assert.ok(result.content.includes('잠'));
  assert.ok(!('notes' in result));
});

test('모델이 없으면(404) 받는 방법을 안내하며 규칙 방식으로 대체한다', async () => {
  const result = await analyzeJournal(fakeRaw, {}, {
    engine: 'ollama',
    ollamaUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'qwen2.5:7b',
    useHelper: true,
    fetchImpl: async () => ({ ok: false, status: 404 }),
  });
  assert.equal(result.engineUsed, 'builtin');
  assert.ok(result.fallbackReason.includes('ollama pull qwen2.5:7b'));
});

test('규칙 방식을 직접 고르면 로컬 AI를 호출하지 않는다', async () => {
  let called = false;
  const result = await analyzeJournal(fakeRaw, {}, {
    engine: 'builtin',
    fetchImpl: async () => { called = true; throw new Error('호출되면 안 됨'); },
  });
  assert.equal(called, false);
  assert.equal(result.engineUsed, 'builtin');
  assert.equal(result.fallbackReason, '');
});

test('자동완성 기본 방식은 로컬 AI이고 직접 고른 규칙 방식은 유지된다', () => {
  assert.equal(DEFAULT_SETTINGS.analyzerEngine, 'ollama');
  assert.equal(migrateSettings({ settingsVersion: 3 }).settings.analyzerEngine, 'ollama');
  assert.equal(
    migrateSettings({ settingsVersion: 3, analyzerEngine: 'builtin' }).settings.analyzerEngine,
    'builtin'
  );
});
