import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const html = read('index.html');
const app = read('js/app.js');
const drive = read('js/googleDrive.js');
const css = read('styles.css');
const readme = read('README.md');
const jsFiles = readdirSync(new URL('../js/', import.meta.url)).filter((f) => f.endsWith('.js'));
const allJs = jsFiles.map((f) => read(`js/${f}`)).join('\n');

const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
const idSet = new Set(ids);

test('CSP에 unsafe-inline 없음', () => {
  assert.ok(!html.includes("'unsafe-inline'"));
});

test('비로그인 설정 버튼 없음', () => {
  assert.ok(!html.includes('btnOpenPreLoginSettings'));
});

test('도메인 검사 엄격화', () => {
  assert.ok(drive.includes('verified_email === true'));
  assert.ok(drive.includes('hdOk'));
});

test('폴더 미확정 시 전체 탐색 폴백 없음', () => {
  assert.ok(drive.includes('전체 드라이브 탐색을 중단'));
  assert.ok(!app.includes('접근 가능한 전체 드라이브'));
});

test('중복 id 없음', () => {
  assert.equal(ids.length, idSet.size);
});

test('app.js의 getElementById 대상이 모두 존재', () => {
  const refs = [...app.matchAll(/\bel\('([^']+)'\)/g)].map((m) => m[1]);
  const missing = [...new Set(refs)].filter((id) => !idSet.has(id));
  assert.deepEqual(missing, []);
});

test('aria-labelledby/describedby와 label for 참조가 존재', () => {
  const refs = [];
  for (const m of html.matchAll(/aria-(?:labelledby|describedby)="([^"]+)"/g)) {
    refs.push(...m[1].split(/\s+/));
  }
  for (const m of html.matchAll(/<label[^>]*\bfor="([^"]+)"/g)) refs.push(m[1]);
  for (const m of html.matchAll(/data-close-modal="([^"]+)"/g)) refs.push(m[1]);
  const missing = [...new Set(refs)].filter((id) => !idSet.has(id));
  assert.deepEqual(missing, []);
});

test('인라인 이벤트 핸들러와 인라인 style 없음 (CSP 충돌 방지)', () => {
  assert.ok(!/\son(click|load|error|submit|change|input)\s*=/i.test(html));
  assert.ok(!/\sstyle\s*=/i.test(html));
});

test('외부 AI 엔드포인트와 분석·추적 도구 없음', () => {
  const banned = [
    'api.openai.com', 'generativelanguage.googleapis.com', 'api.anthropic.com',
    'google-analytics', 'googletagmanager', 'gtag(', 'mixpanel', 'sentry',
    'hotjar', 'connect.facebook.net', 'sendBeacon', 'WebSocket', 'XMLHttpRequest',
  ];
  for (const needle of banned) {
    assert.ok(!allJs.includes(needle) && !html.includes(needle), needle);
  }
});

test('fetch는 드라이브·localhost 경로만 사용', () => {
  // 직접 fetch 호출 지점은 googleDrive(googleapis), 로컬 Whisper 2곳뿐이다.
  // 로컬 Ollama·AINOTE는 주입 가능한 fetchImpl로 localhost에만 호출한다.
  const fetchSites = [...allJs.matchAll(/\bfetch\(/g)].length;
  assert.equal(fetchSites, 2);
  assert.ok(allJs.includes('assertLocalServiceUrl'));
});

test('console 출력과 URL 쿼리·해시에 상담 정보 없음', () => {
  assert.ok(!/console\.(log|info|warn|error|debug)/.test(allJs));
  assert.ok(!/location\.(search|hash)/.test(allJs));
  assert.ok(!/history\.(pushState|replaceState)/.test(allJs));
  assert.ok(!/navigator\.clipboard/.test(allJs));
});

test('CSP connect-src 최소 허용', () => {
  const csp = /Content-Security-Policy"\s*\n?\s*content="([^"]+)"/.exec(html)[1];
  assert.ok(!csp.includes('apis.google.com'));
  assert.ok(!csp.includes('oauth2.googleapis.com'));
  assert.ok(csp.includes("style-src 'self';"));
  assert.ok(csp.includes('http://localhost:*'));
  assert.ok(csp.includes('http://127.0.0.1:*'));
});

test('자리표시자 문구가 화면·README에 없음', () => {
  assert.ok(!html.includes('[시설 확인 필요'));
  assert.ok(!readme.includes('[시설 확인 필요'));
});

test('명칭 통일: 상담일지앱 / 공유드라이브', () => {
  assert.ok(!html.includes('상담일지 앱'));
  assert.ok(!html.includes('공유 드라이브'));
  assert.ok(!readme.includes('상담일지 앱'));
});

test('캐시 버전 쿼리가 하나로 통일', () => {
  const versions = new Set(
    [...`${html}\n${allJs}`.matchAll(/\?v=([0-9a-z]+)/g)].map((m) => m[1])
  );
  assert.equal(versions.size, 1);
});

test('설정 모달 하단 고정 스타일 존재', () => {
  assert.ok(/\.app-modal \.modal-footer \{[^}]*position: sticky;[^}]*bottom: 0;/s.test(css));
});

test('양식에서 삭제 항목·상태 행이 없고 수퍼비전이 있다', () => {
  for (const id of [
    'fieldIntervention', 'fieldResponse', 'fieldEvaluation', 'fieldPlan',
    'fieldRisk', 'fieldNextAppointment', 'fieldApprover',
    'interventionChips', 'responseChips', 'planChips',
    'viewIntervention', 'viewResponse', 'viewEvaluation', 'viewPlan',
    'viewRisk', 'viewNextAppointment', 'viewApprover', 'viewStatus',
  ]) {
    assert.ok(!html.includes(`id="${id}"`), id);
    assert.ok(!app.includes(`el('${id}')`), id);
  }
  assert.ok(html.includes('id="fieldStatus"')); // 화면 워크플로용 상태 선택은 유지
  assert.ok(html.includes('수퍼비전'));
  assert.ok(!html.includes('<th>비고</th>'));
  assert.ok(!drive.includes('status: logRecord.status')); // appProperties에 상태 없음
});

test('수퍼비전은 작성자 직접 기입 안내가 있고 자동완성이 건드리지 않는다', () => {
  assert.ok(html.includes('수퍼비전 (선택, 작성자 직접 기입)'));
  assert.ok(html.includes('자동완성되지 않습니다. 작성자가 직접 입력하세요.'));
  assert.ok(html.includes('수퍼비전은 자동완성되지 않으니 작성자가 직접 기입하세요'));
  assert.ok(app.includes("for (const key of ['topic', 'content', 'result'])"));
  assert.ok(!app.includes("['topic', 'content', 'result', 'notes']"));
});

test('AINOTE 가져오기: docx 허용과 안내·경고 문구', () => {
  assert.ok(html.includes('.docx'));
  assert.ok(html.includes('AINOTE Air 2에서 가져오는 방법'));
  assert.ok(html.includes('자동 동기화와 온라인 전사는 꺼'));
  assert.ok(html.includes('iFLYTEK 클라우드를 거칩니다'));
  assert.ok(html.includes('파일명에는 대상자 실명을 넣지 마세요'));
  assert.ok(html.includes('id="sourceImportHint"'));
});

test('전사 파일 불러오기는 외부 전송 경로를 만들지 않음', () => {
  const importer = read('js/transcriptImport.js');
  assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|sendBeacon/.test(importer));
  assert.ok(importer.includes('DecompressionStream'));
});

test('AINOTE 자동 가져오기: 버튼·모달·설정·경고 문구와 읽기 전용', () => {
  assert.ok(html.includes('id="btnAinoteImport"'));
  assert.ok(html.includes('AINOTE에서 자동 가져오기'));
  assert.ok(html.includes('id="ainoteModal"'));
  assert.ok(html.includes('id="settingAinotePort"'));
  assert.ok(html.includes('id="settingAinoteToken"'));
  assert.ok(html.includes('id="settingAinoteUseHelper"'));
  assert.ok(html.includes('id="settingAinoteHelperPort"'));
  assert.ok(html.includes('연결 도우미 프로그램 사용 (기본, 권장)'));
  assert.ok(html.includes('ainote-helper.exe'));
  assert.ok(app.includes('ainoteUseHelper'));
  assert.ok(html.includes('type="password"'));
  assert.ok(html.includes('PC 앱이 없거나 동기화가 꺼져 있으면 가져올 수 없습니다'));
  assert.ok(html.includes('목록과 내용은 저장하지 않으며, 노트를 고치거나 지우지 않습니다'));
  const client = read('js/ainoteLocal.js');
  // 읽기 전용: 쓰기 엔드포인트를 호출하지 않는다.
  assert.ok(!/file\/create|file\/delete|file\/rename|file\/move|folder\//.test(client));
  assert.ok(!/method:\s*'(POST|PUT|DELETE|PATCH)'/.test(client));
  assert.ok(client.includes("'127.0.0.1'"));
  assert.ok(app.includes('epoch !== state.sessionEpoch'));
});

test('완성된 일지 목록 탭과 일괄 인쇄 UI 존재, 잠금 시 비움', () => {
  for (const id of [
    'tabWriteBtn', 'tabListBtn', 'writeView', 'listView',
    'logYearFilter', 'logMonthFilter', 'logClientSearch', 'logTopicSearch',
    'btnRefreshLogList', 'btnSelectAllLogs', 'btnClearLogSelection',
    'btnPrintSelectedLogs', 'logSelectionCount', 'logListBody', 'batchPrintArea',
  ]) {
    assert.ok(idSet.has(id), id);
  }
  assert.ok(app.includes('clearLogListUi()'));
  assert.ok(app.includes("switchTab('list')"));
  assert.ok(drive.includes('listSavedLogFiles'));
  assert.ok(css.includes('body.batch-printing .batch-print-area'));
});

test('인쇄 양식 테두리는 1px solid #111111 한 규격 (미리보기·인쇄·Word·일괄 인쇄)', async () => {
  const { buildWordDocumentHtml, buildBatchPrintHtml } = await import('../js/printTemplate.js');
  const record = { date: '2026-12-21', counselor: '가상상담자', client: '가상대상자', topic: '가상 주제', content: '가상 내용', result: '가상 결과', notes: '가상 수퍼비전' };
  const word = buildWordDocumentHtml(record);
  const batch = buildBatchPrintHtml([record, record]);
  // 이중선·옛 규격이 어디에도 없어야 한다
  for (const src of [css, html, word, batch]) {
    assert.ok(!src.includes('double'), 'double 테두리 잔존');
    assert.ok(!src.includes('#b8b8b8'), '옛 셀 테두리 색 잔존');
    assert.ok(!src.includes('sheet-double-divider'), '옛 구분선 클래스 잔존');
    assert.ok(!src.includes('row-gap-top'), '옛 행 구분 클래스 잔존');
  }
  // Word 양식의 모든 테두리 선언이 한 규격
  const wordBorders = [...word.matchAll(/border(?:-(?:top|bottom|left|right))?:\s*([^;]+);/g)].map((m) => m[1].trim());
  assert.ok(wordBorders.length >= 3);
  assert.ok(wordBorders.every((v) => v === '1px solid #111111'), `Word 테두리 규격 불일치: ${wordBorders.join(', ')}`);
  // 미리보기/인쇄 CSS의 양식 테두리 선언이 한 규격 (겹침 방지용 none 제외)
  const sheetCss = css.slice(css.indexOf('.counseling-sheet'), css.indexOf('.th-sub'));
  const sheetBorders = [...sheetCss.matchAll(/border(?:-(?:top|bottom|left|right))?:\s*([^;]+);/g)]
    .map((m) => m[1].trim())
    .filter((v) => v !== 'none');
  assert.ok(sheetBorders.length >= 3);
  assert.ok(sheetBorders.every((v) => v === '1px solid #111111'), `양식 테두리 규격 불일치: ${sheetBorders.join(', ')}`);
  // 경계 겹침 방지: 표 바깥쪽 셀 테두리는 끄고 외곽 프레임 한 줄만 남긴다
  assert.ok(css.includes('.sheet-table tr th:first-child'));
  assert.ok(batch.includes('sheet-divider'));
});
