import {
  ALLOWED_EMAIL_DOMAIN,
  DEFAULT_SHARED_FOLDER_PATH,
  COUNSELING_METHODS,
  COUNSELING_TYPES,
  AUDIO_EXTENSIONS,
  TEXT_EXTENSIONS,
  buildHalfHourSlots,
  getTodayIsoDate,
  formatKoreanDate,
  IDLE_LOCK_MS_SHARED,
  IDLE_LOCK_MS_NORMAL,
  APP_VERSION,
  APP_LAST_UPDATED,
  FACILITY_POLICY,
  assertLocalServiceUrl,
} from './config.js?v=20261221g';
import {
  createEmptyRecord,
  sanitizeRecordForSave,
  normalizeRecord,
  validateRecord,
  stampRevision,
  maskClientName,
  STATUS_LABELS,
  AUTO_GENERATED_KEYS,
  applyRecordEdit,
} from './record.js?v=20261221g';
import {
  loadSettings,
  saveSettings,
  loadClients,
  saveClientPreset,
  mergeClients,
  loadCounselorHistory,
  saveCounselorHistory,
  saveLogRecord,
  listLogRecords,
  deleteLogRecord,
  wipeAllLocalSensitiveData,
  encryptBackupPayload,
  decryptBackupPayload,
  saveClients,
  saveDraft,
  loadDraft,
  clearDraft,
  validateBackupPayload,
  clearMemoryLists,
  applySharedPcMode,
  draftBelongsTo,
} from './storage.js?v=20261221g';
import {
  extractFolderId,
  isDriveAuthenticated,
  clearDriveAuth,
  authenticateDrive,
  resolveSharedFolderPath,
  listDriveFiles,
  downloadDriveFile,
  saveCounselingLogToDrive,
  listSavedLogFiles,
  syncClientsWithDrive,
  fetchClientsFromDrive,
} from './googleDrive.js?v=20261221g';
import {
  transcribeWithBrowserWhisper,
  transcribeWithLocalServer,
} from './audioTranscriber.js?v=20261221g';
import {
  maskSensitiveInfo,
  countMaskingChanges,
  analyzeJournal,
} from './journalAnalyzer.js?v=20261221g';
import { downloadWordDocument, buildBatchPrintHtml } from './printTemplate.js?v=20261221g';
import {
  toLogListEntry,
  mergeLogEntries,
  filterLogEntries,
  summarizeSelection,
  createEmptyLogListState,
  clearLogListState,
} from './logList.js?v=20261221g';
import {
  isDocxFile,
  extractDocxText,
  cleanTranscriptText,
} from './transcriptImport.js?v=20261221g';
import {
  createAinoteClient,
  normalizeAinotePort,
  DEFAULT_AINOTE_PORT,
  DEFAULT_HELPER_PORT,
} from './ainoteLocal.js?v=20261221g';

const el = (id) => document.getElementById(id);

const state = {
  settings: loadSettings(),
  record: createEmptyRecord(),
  // 로그인 전에는 대상자·상담자 목록을 불러오거나 화면에 올리지 않는다.
  clients: [],
  counselors: [],
  currentAudioBlob: null,
  currentAudioName: '',
  mediaRecorder: null,
  recordedChunks: [],
  recordTimerId: null,
  recordSeconds: 0,
  driveFilter: 'all',
  driveFilesCache: [],
  driveEmail: '',
  resolvedDefaultFolder: null,
  driveNavStack: [],
  isDirty: false,
  idleTimerId: null,
  draftTimerId: null,
  searchTimerId: null,
  maskUndoText: null,
  lastFocusedEl: null,
  sessionEpoch: 0,
  mediaStream: null,
  activeTab: 'write',
  logList: createEmptyLogListState(),
};

function showToast(message, type = 'info') {
  const container = el('toastContainer');
  const div = document.createElement('div');
  div.className = `toast ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
  div.textContent = message;
  container.appendChild(div);
  setTimeout(() => div.remove(), type === 'error' ? 8000 : 4500);
}

function setSaveState(text) {
  el('saveStateLabel').textContent = `${text} · ${STATUS_LABELS[state.record.status] || ''}`;
}

function showFormErrors(errors) {
  const box = el('formErrorSummary');
  document.querySelectorAll('[aria-invalid="true"]').forEach((node) => {
    node.removeAttribute('aria-invalid');
  });
  if (!errors.length) {
    box.classList.add('hidden');
    box.textContent = '';
    return true;
  }
  box.innerHTML = '';
  const title = document.createElement('strong');
  title.textContent = '저장 전에 확인해 주세요';
  const list = document.createElement('ul');
  errors.forEach((err) => {
    const li = document.createElement('li');
    li.textContent = err.message;
    list.appendChild(li);
    if (err.fieldId) el(err.fieldId)?.setAttribute('aria-invalid', 'true');
  });
  box.append(title, list);
  box.classList.remove('hidden');
  box.focus();
  const first = errors.find((e) => e.fieldId && el(e.fieldId));
  if (first) {
    el(first.fieldId).scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  return false;
}

function validateOrShow(level) {
  return showFormErrors(validateRecord(state.record, { level }));
}

function scheduleDraftSave() {
  if (!isDriveAuthenticated()) return;
  clearTimeout(state.draftTimerId);
  state.draftTimerId = setTimeout(() => {
    if (!isDriveAuthenticated()) return;
    saveDraft(state.record, {
      ttlMs: state.settings.sharedPcMode ? 2 * 60 * 60 * 1000 : 12 * 60 * 60 * 1000,
      ownerEmail: state.driveEmail,
    });
  }, 800);
}

function clearSensitiveState() {
  // 진행 중이던 비동기 작업(녹음 종료·전사·자동정리·불러오기)이
  // 잠금 뒤에 화면을 다시 채우지 못하게 세대를 올린다.
  state.sessionEpoch += 1;
  clearTimeout(state.draftTimerId);
  clearTimeout(state.searchTimerId);
  document.querySelectorAll('dialog.app-modal[open]').forEach((dialog) => dialog.close());
  el('toastContainer').innerHTML = '';
  clearLoadedAudio();
  stopMicRecording();
  state.record = createEmptyRecord();
  state.clients = [];
  state.counselors = [];
  clearMemoryLists();
  state.driveFilesCache = [];
  state.driveNavStack = [];
  state.maskUndoText = null;
  state.isDirty = false;
  clearDraft();
  el('fieldClientSelect').innerHTML = '<option value="">-- 저장된 대상자 선택 --</option>';
  el('counselorHistoryList').innerHTML = '';
  el('driveFileList').innerHTML = '';
  el('ainoteNoteList').innerHTML = '';
  el('ainoteStatusText').textContent = '';
  el('localLogList').innerHTML = '';
  el('driveSearchInput').value = '';
  el('chkRecordingConsent').checked = false;
  el('chkIncludeRaw').checked = false;
  el('btnUndoMask').classList.add('hidden');
  el('maskPreviewText').textContent = '';
  el('analyzeStatusText').textContent = '';
  el('fieldTemplateSelect').value = '';
  el('recordStateBadge').className = 'badge-idle';
  el('recordStateBadge').textContent = '대기 중';
  el('recordTimer').textContent = '00:00';
  el('sharedPcNotice').classList.add('hidden');
  clearLogListUi();
  showFormErrors([]);
  syncFormFromRecord();
}

function lockApp(reason = '') {
  clearDriveAuth();
  state.driveEmail = '';
  state.resolvedDefaultFolder = null;
  clearTimeout(state.idleTimerId);
  clearSensitiveState();
  updateDriveAuthUi();
  showLoginGate(reason);
}

function resetIdleTimer() {
  clearTimeout(state.idleTimerId);
  if (!isDriveAuthenticated()) return;
  const ms = state.settings.sharedPcMode ? IDLE_LOCK_MS_SHARED : IDLE_LOCK_MS_NORMAL;
  state.idleTimerId = setTimeout(() => {
    lockApp('일정 시간 사용하지 않아 자동으로 잠겼습니다. 작성 중이던 내용은 비워졌습니다. 다시 로그인해 주세요.');
  }, ms);
}

// =====================================================
// 폼 <-> 상태 & 미래지움 양식 미리보기 동기화
// =====================================================
function renderChips(containerId, options, selectedValue, onSelect) {
  const container = el(containerId);
  container.innerHTML = '';
  options.forEach((opt) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip-btn ${selectedValue === opt ? 'active' : ''}`;
    btn.textContent = opt;
    btn.setAttribute('aria-pressed', String(selectedValue === opt));
    btn.addEventListener('click', () => onSelect(opt));
    container.appendChild(btn);
  });
}

function populateTimeSelectors() {
  const slots = buildHalfHourSlots(0, 23);
  const presetSel = el('fieldTimeSlotPreset');
  presetSel.innerHTML = '<option value="">30분 단위 빠른 선택</option>';
  slots.forEach((slot) => presetSel.appendChild(new Option(slot, slot)));
}

function renderClientSelect() {
  const sel = el('fieldClientSelect');
  const currentCode = state.record.clientCode;
  const currentName = state.record.client;
  sel.innerHTML = '<option value="">-- 저장된 대상자 선택 --</option>';
  state.clients.forEach((entry, idx) => {
    const label = entry.code ? `${entry.code} · ${entry.name || '(이름 없음)'}` : entry.name;
    sel.appendChild(new Option(label, String(idx)));
  });
  const idx = state.clients.findIndex(
    (entry) =>
      (currentCode && entry.code === currentCode) || (currentName && entry.name === currentName)
  );
  sel.value = idx >= 0 ? String(idx) : '';
}

function renderCounselorHistory() {
  const dl = el('counselorHistoryList');
  dl.innerHTML = '';
  state.counselors.forEach((name) => {
    const opt = document.createElement('option');
    opt.value = name;
    dl.appendChild(opt);
  });
}

function getEffectiveMethod() {
  if (state.record.method === '기타 상담' && state.record.methodEtc.trim()) {
    return `기타 상담 (${state.record.methodEtc.trim()})`;
  }
  return state.record.method;
}

function getEffectiveType() {
  if (state.record.type === '기타 상담' && state.record.typeEtc.trim()) {
    return `기타 상담 (${state.record.typeEtc.trim()})`;
  }
  return state.record.type;
}

function renderSheetPreview() {
  const r = state.record;
  el('viewDate').textContent = formatKoreanDate(r.date);
  el('viewCounselor').textContent = r.counselor || '';
  el('viewClient').textContent = r.client || '';
  el('viewMethod').textContent = getEffectiveMethod();
  el('viewType').textContent = getEffectiveType();
  el('viewTime').textContent = r.time || '';
  el('viewTopic').textContent = r.topic || '';
  el('viewContent').textContent = r.content || '';
  el('viewResult').textContent = r.result || '';
  el('viewNotes').textContent = r.notes || '';
  el('viewClient').textContent = r.client
    ? r.clientCode
      ? `${r.client} (가명 코드: ${r.clientCode})`
      : r.client
    : r.clientCode || '';
}

function syncFormFromRecord() {
  const r = state.record;
  el('fieldDate').value = r.date || getTodayIsoDate();
  el('fieldCounselor').value = r.counselor || '';
  el('fieldClientInput').value = r.client || '';
  el('fieldClientCode').value = r.clientCode || '';
  renderClientSelect();

  renderChips('methodChips', COUNSELING_METHODS, r.method, (val) => {
    state.record.method = val;
    el('fieldMethodEtc').classList.toggle('hidden', val !== '기타 상담');
    syncFormFromRecord();
    markDirty();
  });
  el('fieldMethodEtc').value = r.methodEtc || '';
  el('fieldMethodEtc').classList.toggle('hidden', r.method !== '기타 상담');

  renderChips('typeChips', COUNSELING_TYPES, r.type, (val) => {
    state.record.type = val;
    el('fieldTypeEtc').classList.toggle('hidden', val !== '기타 상담');
    syncFormFromRecord();
    markDirty();
  });
  el('fieldTypeEtc').value = r.typeEtc || '';
  el('fieldTypeEtc').classList.toggle('hidden', r.type !== '기타 상담');

  el('fieldTimeDisplay').value = r.time || '';
  const timeParts = /^([01]?\d|2[0-3]):([0-5]\d)\s*~\s*([01]?\d|2[0-3]):([0-5]\d)$/.exec((r.time || '').trim());
  if (timeParts) {
    const startTime = `${timeParts[1].padStart(2, '0')}:${timeParts[2]}`;
    const endTime = `${timeParts[3].padStart(2, '0')}:${timeParts[4]}`;
    el('fieldTimeStart').value = startTime;
    el('fieldTimeEnd').value = endTime;
    const slotMatch = `${startTime}~${endTime}`;
    el('fieldTimeSlotPreset').value = Array.from(el('fieldTimeSlotPreset').options).some(
      (o) => o.value === slotMatch
    )
      ? slotMatch
      : '';
  }

  el('fieldTopic').value = r.topic || '';
  el('fieldContent').value = r.content || '';
  el('fieldResult').value = r.result || '';
  el('fieldStatus').value = r.status || 'draft';
  el('chkIncludeRaw').checked = r.includeRawInSave === true;
  el('autoGeneratedBanner').classList.toggle('hidden', !(r.autoGenerated && !r.autoConfirmed));
  el('fieldNotes').value = r.notes || '';
  el('rawTranscriptInput').value = r.rawSourceText || '';
  el('loadedSourceName').textContent = r.sourceFileName || '불러온 파일 없음';

  renderSheetPreview();
}

function markDirty({ material = true, autoField = false } = {}) {
  if (material) {
    applyRecordEdit(state.record, { autoField });
    el('fieldStatus').value = state.record.status;
    el('autoGeneratedBanner').classList.toggle(
      'hidden',
      !(state.record.autoGenerated && !state.record.autoConfirmed)
    );
  }
  state.isDirty = true;
  setSaveState('수정됨 (저장 필요)');
  scheduleDraftSave();
  resetIdleTimer();
}

/** 불러온 레코드를 현재 작성 상태로 채택한다. 동의 체크와 마스킹 상태는 초기화한다. */
function adoptLoadedRecord(record, saveStateText, { dirty = false } = {}) {
  clearLoadedAudio();
  state.record = normalizeRecord(record);
  state.isDirty = dirty;
  state.maskUndoText = null;
  el('btnUndoMask').classList.add('hidden');
  el('maskPreviewText').textContent = '';
  el('analyzeStatusText').textContent = '';
  el('sourceImportHint').textContent = '';
  el('chkRecordingConsent').checked = false;
  el('fieldTemplateSelect').value = '';
  syncFormFromRecord();
  setSaveState(saveStateText);
}

// =====================================================
// 오디오 로드 / 녹음 / 음성 -> 텍스트 변환
// =====================================================
function setLoadedAudio(blob, fileName) {
  state.currentAudioBlob = blob;
  state.currentAudioName = fileName;
  state.record.sourceFileName = fileName;
  el('loadedSourceName').textContent = fileName;

  const url = URL.createObjectURL(blob);
  const audioEl = el('audioPreview');
  if (audioEl.dataset.objectUrl) {
    URL.revokeObjectURL(audioEl.dataset.objectUrl);
  }
  audioEl.dataset.objectUrl = url;
  audioEl.src = url;

  el('audioFileLabel').textContent = `녹음 파일: ${fileName}`;
  el('audioPlayerBox').classList.remove('hidden');
  markDirty({ autoField: true });
}

function clearLoadedAudio() {
  state.currentAudioBlob = null;
  state.currentAudioName = '';
  const audioEl = el('audioPreview');
  if (audioEl.dataset.objectUrl) {
    URL.revokeObjectURL(audioEl.dataset.objectUrl);
    delete audioEl.dataset.objectUrl;
  }
  audioEl.removeAttribute('src');
  el('audioPlayerBox').classList.add('hidden');
  el('sttProgressWrap').classList.add('hidden');
}

/**
 * 불러온 전사 텍스트를 원문 칸에 반영한다.
 * 시간 표시는 제거하고, 번호 화자 표시(화자 1 등)는 누가 내담자/상담자인지
 * 단정하지 않은 채 안내만 띄운다.
 */
function applyImportedTranscript(rawText, fileName) {
  const cleaned = cleanTranscriptText(rawText);
  clearLoadedAudio();
  state.record.sourceFileName = fileName;
  state.record.rawSourceText = cleaned.text;
  el('loadedSourceName').textContent = fileName;
  el('rawTranscriptInput').value = cleaned.text;
  const hints = [];
  if (cleaned.removedTimestampCount > 0) {
    hints.push(`전사문의 시간 표시 ${cleaned.removedTimestampCount}건을 정리했습니다.`);
  }
  if (cleaned.hasNumberedSpeakers) {
    hints.push(
      '화자 표시가 번호(화자 1 등)로 되어 있습니다. 원문에서 화자 표시를 내담자:/상담자:로 바꾸면 상담 내용과 상담 결과가 더 정확히 나뉩니다.'
    );
  }
  el('sourceImportHint').textContent = hints.join(' ');
  markDirty({ autoField: true });
  return cleaned;
}

async function handleLocalSourceFile(file) {
  if (!file) return;
  const epoch = state.sessionEpoch;
  if (
    (state.currentAudioBlob || state.record.rawSourceText.trim()) &&
    !window.confirm('이미 불러온 파일/원문이 있습니다. 새 파일로 바꿀까요?')
  ) {
    return;
  }
  const lower = file.name.toLowerCase();
  const isAudio =
    file.type.startsWith('audio/') ||
    AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext));

  if (isAudio) {
    setLoadedAudio(file, file.name);
    el('sourceImportHint').textContent = '';
    showToast('녹음 파일을 불러왔습니다. [음성 → 텍스트 변환]을 눌러 주세요.', 'success');
    return;
  }

  const isDocx = isDocxFile(file.name, file.type);
  if (!isDocx && !TEXT_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    showToast(
      '지원하지 않는 파일 형식입니다. 녹음 파일이나 텍스트(.txt, .md), Word 전사 파일(.docx)을 불러와 주세요. 기존 원문은 그대로 두었습니다.',
      'error'
    );
    return;
  }

  try {
    const text = isDocx
      ? await extractDocxText(await file.arrayBuffer())
      : await file.text();
    if (epoch !== state.sessionEpoch) return;
    if (!text.trim()) {
      showToast('파일에서 읽을 수 있는 텍스트가 없습니다. 기존 원문은 그대로 두었습니다.', 'error');
      return;
    }
    applyImportedTranscript(text, file.name);
    showToast('전사 파일을 불러왔습니다. [일지 자동 완성]을 눌러 주세요.', 'success');
  } catch (err) {
    if (epoch !== state.sessionEpoch) return;
    // 실패해도 기존 원문·녹음은 지우지 않는다.
    showToast(`파일 불러오기 실패: ${err.message} 기존 원문은 그대로 두었습니다.`, 'error');
  }
}

// =====================================================
// AINOTE PC 앱 자동 가져오기 (같은 컴퓨터 로컬 API, 읽기 전용)
// =====================================================
function getAinoteClient() {
  return createAinoteClient({
    port: state.settings.ainotePort ?? DEFAULT_AINOTE_PORT,
    useHelper: state.settings.ainoteUseHelper !== false,
    helperPort: state.settings.ainoteHelperPort ?? DEFAULT_HELPER_PORT,
    token: state.settings.ainoteToken || '',
  });
}

async function openAinoteImportModal() {
  if (!isDriveAuthenticated()) {
    showToast('AINOTE 자동 가져오기는 로그인 후에만 사용할 수 있습니다.', 'error');
    return;
  }
  el('ainoteModal').showModal();
  await refreshAinoteNotes();
}

async function refreshAinoteNotes() {
  const epoch = state.sessionEpoch;
  const listEl = el('ainoteNoteList');
  const statusEl = el('ainoteStatusText');
  listEl.innerHTML = '<p class="empty-state">연결 도우미와 AINOTE PC 앱에 연결하는 중...</p>';
  statusEl.textContent = '최근 노트 목록을 불러오는 중...';
  try {
    const client = getAinoteClient();
    await client.checkHealth();
    const notes = await client.listRecentNotes({ days: 30, limit: 50 });
    if (epoch !== state.sessionEpoch) return;
    if (notes.length === 0) {
      listEl.innerHTML =
        '<p class="empty-state">최근 30일 안에 수정된 노트가 없습니다. AINOTE PC 앱에서 동기화가 끝났는지 확인해 주세요.</p>';
      statusEl.textContent = '가져올 노트가 없습니다.';
      return;
    }
    statusEl.textContent = `최근 노트 ${notes.length}건입니다. 가져올 녹음 노트를 고르세요.`;
    listEl.innerHTML = '';
    notes.forEach((note) => {
      const item = document.createElement('div');
      item.className = 'drive-file-item';
      const meta = document.createElement('div');
      meta.className = 'drive-file-meta';
      const title = document.createElement('strong');
      title.textContent = `📓 ${note.name}`;
      const sub = document.createElement('small');
      sub.textContent = note.updateTimeMs
        ? new Date(note.updateTimeMs).toLocaleString('ko-KR')
        : '수정 시각 알 수 없음';
      meta.append(title, sub);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary btn-sm';
      btn.textContent = '가져오기';
      btn.addEventListener('click', () => importAinoteNote(note, btn));
      item.append(meta, btn);
      listEl.appendChild(item);
    });
  } catch (err) {
    if (epoch !== state.sessionEpoch) return;
    listEl.innerHTML = '';
    const errP = document.createElement('p');
    errP.className = 'empty-state';
    errP.textContent = err.message;
    listEl.appendChild(errP);
    statusEl.textContent = '연결하지 못했습니다. 아래 안내를 확인해 주세요.';
  }
}

async function importAinoteNote(note, buttonEl) {
  const epoch = state.sessionEpoch;
  if (
    (state.currentAudioBlob || state.record.rawSourceText.trim()) &&
    !window.confirm('이미 불러온 파일/원문이 있습니다. AINOTE 노트 내용으로 바꿀까요?')
  ) {
    return;
  }
  const originalText = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = '가져오는 중...';
  try {
    const fetched = await getAinoteClient().getNoteContent(note.id);
    // 로그아웃·유휴 잠금 뒤에 완료된 가져오기는 버린다.
    if (epoch !== state.sessionEpoch || !isDriveAuthenticated()) return;
    if (!fetched.content.trim()) {
      showToast(
        '선택한 노트에서 읽을 수 있는 전사 텍스트가 없습니다. 기존 원문은 그대로 두었습니다.',
        'error'
      );
      return;
    }
    el('ainoteModal').close();
    // 목록·내용은 따로 저장하지 않는다. 원문은 기존 원칙대로 기본 제외 저장.
    applyImportedTranscript(fetched.content, fetched.name);
    showToast('AINOTE 노트 전사를 불러왔습니다.', 'success');
    if (
      window.confirm(
        '바로 일지 자동 완성을 실행할까요?\n상담 주제·내용·결과만 채우고 수퍼비전은 그대로 유지됩니다.'
      )
    ) {
      await runAutoFillJournal();
    }
  } catch (err) {
    if (epoch !== state.sessionEpoch) return;
    // 실패해도 기존 원문·녹음은 지우지 않는다.
    showToast(`AINOTE 가져오기 실패: ${err.message} 기존 원문은 그대로 두었습니다.`, 'error');
  } finally {
    buttonEl.disabled = false;
    buttonEl.textContent = originalText;
  }
}

async function startMicRecording() {
  if (!el('chkRecordingConsent').checked) {
    showToast('녹음 전에 대상자 동의 확인에 체크해 주세요.', 'error');
    el('chkRecordingConsent').focus();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    showToast('이 브라우저는 마이크 녹음을 지원하지 않습니다.', 'error');
    return;
  }
  const epoch = state.sessionEpoch;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (epoch !== state.sessionEpoch || !isDriveAuthenticated()) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    state.mediaStream = stream;
    state.recordedChunks = [];
    const recorder = new MediaRecorder(stream);
    state.mediaRecorder = recorder;

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        state.recordedChunks.push(e.data);
      }
    };

    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      if (state.mediaStream === stream) state.mediaStream = null;
      // 로그아웃·잠금 뒤에 종료된 녹음은 화면에 되살리지 않는다.
      if (epoch !== state.sessionEpoch) return;
      const mimeType = recorder.mimeType || 'audio/webm';
      const blob = new Blob(state.recordedChunks, { type: mimeType });
      const stamp = new Date().toTimeString().slice(0, 5).replace(':', '');
      setLoadedAudio(blob, `현장녹음_${stamp}.webm`);
      el('recordStateBadge').className = 'badge-idle';
      el('recordStateBadge').textContent = '녹음 완료';
      showToast('녹음이 완료되었습니다. [음성 → 텍스트 변환]을 실행할 수 있습니다.', 'success');
    };

    recorder.start();
    state.recordSeconds = 0;
    el('recordTimer').textContent = '00:00';
    el('recordStateBadge').className = 'badge-recording';
    el('recordStateBadge').textContent = '녹음 중';
    el('btnStartRecord').disabled = true;
    el('btnStopRecord').disabled = false;

    state.recordTimerId = setInterval(() => {
      state.recordSeconds += 1;
      const mm = String(Math.floor(state.recordSeconds / 60)).padStart(2, '0');
      const ss = String(state.recordSeconds % 60).padStart(2, '0');
      el('recordTimer').textContent = `${mm}:${ss}`;
    }, 1000);
  } catch (err) {
    showToast(`마이크 권한 오류: ${err.message}`, 'error');
  }
}

function stopMicRecording() {
  if (state.recordTimerId) {
    clearInterval(state.recordTimerId);
    state.recordTimerId = null;
  }
  if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
    state.mediaRecorder.stop();
  }
  if (state.mediaStream) {
    state.mediaStream.getTracks().forEach((t) => t.stop());
    state.mediaStream = null;
  }
  el('btnStartRecord').disabled = false;
  el('btnStopRecord').disabled = true;
}

async function runAudioTranscription() {
  const epoch = state.sessionEpoch;
  if (!state.currentAudioBlob) {
    showToast('먼저 녹음 파일을 불러오거나 녹음해 주세요.', 'error');
    return;
  }
  const engine = el('sttEngineSelect').value;
  const btn = el('btnTranscribeAudio');
  const progressWrap = el('sttProgressWrap');
  const progressBar = el('sttProgressBar');
  const progressText = el('sttProgressText');

  btn.disabled = true;
  progressWrap.classList.remove('hidden');
  progressBar.style.width = '0%';

  const updateProgress = (pct, msg) => {
    progressBar.style.width = `${pct}%`;
    progressText.textContent = msg;
  };

  try {
    let transcript = '';
    if (engine === 'local-whisper') {
      transcript = await transcribeWithLocalServer(
        state.currentAudioBlob,
        state.currentAudioName,
        state.settings.localWhisperUrl,
        updateProgress
      );
    } else {
      transcript = await transcribeWithBrowserWhisper(state.currentAudioBlob, updateProgress);
    }

    if (epoch !== state.sessionEpoch) return;
    if (!transcript) {
      progressWrap.classList.add('hidden');
      showToast('음성에서 인식된 한국어 텍스트가 없습니다. 녹음 음량을 확인해 주세요.', 'error');
      return;
    }
    if (
      state.record.rawSourceText.trim() &&
      state.record.rawSourceText.trim() !== transcript &&
      !window.confirm('기존 원문을 변환 결과로 덮어쓸까요?')
    ) {
      return;
    }

    state.record.rawSourceText = transcript;
    el('rawTranscriptInput').value = transcript;
    markDirty({ autoField: true });
    showToast('음성 → 텍스트 변환이 완료되었습니다. 이제 [일지 자동 완성]을 눌러 주세요.', 'success');
  } catch (err) {
    showToast(`음성 변환 실패: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
}

// =====================================================
// 상담일지 자동 완성
// =====================================================
async function runAutoFillJournal() {
  const epoch = state.sessionEpoch;
  const rawInput = el('rawTranscriptInput').value;
  if (!rawInput.trim()) {
    showToast('먼저 녹음을 변환하거나 정리된 상담 텍스트를 불러와 주세요.', 'error');
    return;
  }
  const hasExisting = ['topic', 'content', 'result']
    .some((key) => String(state.record[key] || '').trim());
  if (hasExisting && !window.confirm('이미 작성된 상담 주제·내용·결과를 자동정리 결과로 덮어쓸까요? 수퍼비전은 그대로 유지됩니다.')) {
    return;
  }

  const shouldMask = el('chkMaskPii').checked;
  const maskOptions = { clientName: state.record.client };
  const preparedText = shouldMask ? maskSensitiveInfo(rawInput, maskOptions) : rawInput;
  if (shouldMask && preparedText !== rawInput) {
    state.maskUndoText = rawInput;
    el('btnUndoMask').classList.remove('hidden');
    el('rawTranscriptInput').value = preparedText;
    el('maskPreviewText').textContent =
      `마스킹 ${countMaskingChanges(rawInput, maskOptions)}건을 적용했습니다. 되돌리기로 원문을 복원할 수 있습니다.`;
  }
  state.record.rawSourceText = preparedText;

  const engine = el('analyzerEngineSelect').value;
  const btn = el('btnAutoFillJournal');
  const statusEl = el('analyzeStatusText');
  btn.disabled = true;
  statusEl.textContent =
    engine === 'ollama'
      ? '이 PC의 로컬 AI(Ollama)가 전사를 요약하는 중입니다. 처음 실행이면 1분 이상 걸릴 수 있습니다...'
      : '외부 전송 없이 로컬에서 상담일지 항목을 정리하는 중...';

  const contextMeta = {
    method: getEffectiveMethod(),
    type: getEffectiveType(),
    time: state.record.time,
  };

  try {
    const result = await analyzeJournal(preparedText, contextMeta, {
      engine,
      ollamaUrl: state.settings.ollamaUrl,
      ollamaModel: state.settings.ollamaModel,
      useHelper: state.settings.ainoteUseHelper !== false,
      helperPort: state.settings.ainoteHelperPort ?? DEFAULT_HELPER_PORT,
    });

    if (epoch !== state.sessionEpoch) return;
    if (!result.content && !result.topic) {
      throw new Error('자동정리 결과가 비어 있습니다. 원문을 확인하거나 직접 작성해 주세요.');
    }
    // 자동완성은 주제·내용·결과만 채운다. 수퍼비전(notes)은 작성자 직접 기입이라 건드리지 않는다.
    for (const key of ['topic', 'content', 'result']) {
      if (result[key]) state.record[key] = result[key];
    }
    state.record.autoGenerated = true;
    state.record.autoConfirmed = false;
    if (state.record.status === 'final') state.record.status = 'reviewed';

    if (result.suggestedMeta?.timeRange && !el('fieldTimeDisplay').value.trim()) {
      state.record.time = result.suggestedMeta.timeRange;
    }

    syncFormFromRecord();
    markDirty();
    if (result.fallbackReason) {
      // 로컬 AI에 연결되지 않아 규칙 방식으로 대체한 사실을 분명히 알린다.
      statusEl.textContent =
        `로컬 AI 요약을 쓰지 못해 규칙 방식으로 정리했습니다. (${result.fallbackReason}) ` +
        '전사가 거의 그대로 담겼을 수 있으니 내용을 줄여 확인하고, 수퍼비전은 직접 기입한 뒤 [자동정리 내용 확인함]을 눌러 주세요.';
      showToast('로컬 AI 연결 실패로 규칙 방식으로 정리했습니다. 화면 안내를 확인해 주세요.', 'error');
    } else {
      statusEl.textContent =
        (result.engineUsed === 'ollama'
          ? '로컬 AI 요약이 끝났습니다. '
          : '자동정리가 끝났습니다. ') +
        '상담 내용(내담자)·상담 결과(상담자) 구분과 끝말(~함.)을 확인하고, 수퍼비전은 직접 기입한 뒤 [자동정리 내용 확인함]을 눌러 주세요.';
      showToast('상담일지가 자동정리되었습니다. 내용을 확인해 주세요.', 'success');
    }
  } catch (err) {
    statusEl.textContent = '';
    showToast(`자동 완성 오류: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
}

// =====================================================
// 구글 드라이브 연동 & 파일 불러오기/저장
// =====================================================
function updateDriveAuthUi() {
  const connected = isDriveAuthenticated();
  el('driveUserLabel').textContent = connected
    ? state.driveEmail || `@${ALLOWED_EMAIL_DOMAIN} 로그인됨`
    : '구글 드라이브 미연동';
  el('btnDriveAuth').textContent = connected ? '로그아웃' : '드라이브 연결';
  el('btnDriveAuth').className = connected ? 'btn btn-outline btn-sm' : 'btn btn-primary btn-sm';
}

function showLoginGate(errorMessage = '') {
  el('loginGate').classList.remove('hidden');
  el('appShell').classList.add('hidden');
  const errEl = el('loginErrorText');
  if (errorMessage) {
    errEl.textContent = errorMessage;
    errEl.classList.remove('hidden');
  } else {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
}

function showAppShell() {
  el('loginGate').classList.add('hidden');
  el('appShell').classList.remove('hidden');
  el('loginErrorText').classList.add('hidden');
}

async function handleStaffLogin({ fromGate = false } = {}) {
  const btn = el('btnStaffLogin');
  if (fromGate && btn) btn.disabled = true;
  if (fromGate) {
    el('loginErrorText').classList.add('hidden');
  }

  try {
    if (!state.settings.googleClientId) {
      const msg = '연동 설정이 없습니다. 시설 관리자에게 문의해 주세요.';
      if (fromGate) showLoginGate(msg);
      else showToast(msg, 'error');
      return false;
    }

    const res = await authenticateDrive(state.settings.googleClientId, {
      prompt: 'select_account',
      allowedDomain: ALLOWED_EMAIL_DOMAIN,
    });
    state.driveEmail = res.email;
    state.clients = loadClients();
    state.counselors = loadCounselorHistory();
    if (!state.record.counselor.trim()) {
      state.record.counselor = res.name || res.email.split('@')[0];
    }
    state.record.counselorEmail = res.email;
    if (!state.record.createdByEmail) state.record.createdByEmail = res.email;
    updateDriveAuthUi();
    showAppShell();
    renderClientSelect();
    renderCounselorHistory();
    syncFormFromRecord();
    resetIdleTimer();

    if (state.settings.sharedPcModeNoticePending) {
      el('sharedPcNotice').classList.remove('hidden');
    }
    const draft = loadDraft();
    if (draft && !draftBelongsTo(draft, res.email)) {
      // 다른 직원 계정의 임시저장은 복원하지 않고 지운다.
      clearDraft();
    } else if (
      draft &&
      draft.record.id !== state.record.id &&
      (draft.record.content || draft.record.rawSourceText || draft.record.topic)
    ) {
      if (window.confirm('이전에 작성 중이던 임시저장이 있습니다. 불러올까요?')) {
        adoptLoadedRecord(draft.record, '임시저장 불러옴', { dirty: true });
      } else {
        clearDraft();
      }
    }

    // 기본 폴더 경로(공유드라이브 > Google 프로그램 > 상담일지) 자동 탐색
    await ensureDefaultFolderResolved();

    const folderNotice = state.resolvedDefaultFolder
      ? ` · 기본 폴더(${state.resolvedDefaultFolder.pathLabel}) 연결됨`
      : ' · 기본 폴더 자동 탐색 실패([설정 / 보안]에서 폴더 URL 확인 필요)';
    showToast(
      `${res.email} 직원 계정으로 로그인되었습니다.${folderNotice}`,
      state.resolvedDefaultFolder ? 'success' : 'info'
    );

    const syncFolder = getActiveSaveFolderId();
    if (syncFolder) {
      try {
        // 로그인 시에는 읽기만 한다. 드라이브 쓰기는 목록을 명시적으로 저장할 때만.
        const remote = await fetchClientsFromDrive(syncFolder);
        state.clients = mergeClients(remote);
        renderClientSelect();
      } catch (err) {
        showToast(`대상자 목록을 불러오지 못했습니다: ${err.message}`, 'error');
      }
    }
    return true;
  } catch (err) {
    if (fromGate) {
      showLoginGate(err.message);
    } else {
      showToast(err.message, 'error');
    }
    return false;
  } finally {
    if (fromGate && btn) btn.disabled = false;
  }
}

async function ensureDriveAuth() {
  if (isDriveAuthenticated()) return true;
  return handleStaffLogin({ fromGate: !el('loginGate').classList.contains('hidden') });
}

function formatFileSize(bytes) {
  const num = Number(bytes || 0);
  if (!num) return '';
  if (num < 1024) return `${num}B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)}KB`;
  return `${(num / (1024 * 1024)).toFixed(1)}MB`;
}

async function ensureDefaultFolderResolved() {
  if (state.resolvedDefaultFolder?.id) return state.resolvedDefaultFolder;
  try {
    const pathSegments = (state.settings.defaultFolderPath || '')
      .split(/[/>]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const targetSegments = pathSegments.length > 0 ? pathSegments : DEFAULT_SHARED_FOLDER_PATH;
    const resolved = await resolveSharedFolderPath(targetSegments);
    state.resolvedDefaultFolder = resolved || null;
    return state.resolvedDefaultFolder;
  } catch {
    state.resolvedDefaultFolder = null;
    return null;
  }
}

function getActiveSourceFolderId() {
  return (
    extractFolderId(state.settings.sourceFolderId) ||
    extractFolderId(state.settings.saveFolderId) ||
    state.resolvedDefaultFolder?.id ||
    ''
  );
}

function getActiveSaveFolderId() {
  return (
    extractFolderId(state.settings.saveFolderId) ||
    extractFolderId(state.settings.sourceFolderId) ||
    state.resolvedDefaultFolder?.id ||
    ''
  );
}

function getCategoryLabel(cat) {
  if (cat === 'folder') return '📁 폴더';
  if (cat === 'audio') return '🎙️ 녹음';
  if (cat === 'text') return '📄 텍스트';
  if (cat === 'logs') return '📋 상담일지';
  return '📄 파일';
}

async function refreshDriveFilesList() {
  const epoch = state.sessionEpoch;
  const listEl = el('driveFileList');
  listEl.innerHTML = '<p class="empty-state">구글 드라이브 폴더를 조회하는 중...</p>';

  const baseFolderId =
    state.driveFilter === 'logs' ? getActiveSaveFolderId() : getActiveSourceFolderId();
  const currentNav = state.driveNavStack[state.driveNavStack.length - 1];
  const folderId = currentNav?.id || baseFolderId;

  const cleanId = extractFolderId(folderId);
  if (state.driveNavStack.length > 0) {
    el('driveFolderBadge').textContent = state.driveNavStack.map((n) => n.name).join(' > ');
    el('btnDriveParentFolder').classList.remove('hidden');
  } else if (state.resolvedDefaultFolder && cleanId === state.resolvedDefaultFolder.id) {
    el('driveFolderBadge').textContent = state.resolvedDefaultFolder.pathLabel;
    el('btnDriveParentFolder').classList.add('hidden');
  } else {
    el('driveFolderBadge').textContent = cleanId
      ? `지정 폴더 (${cleanId.slice(0, 8)}...)`
      : '폴더 미확정 — 조회 중단';
    el('btnDriveParentFolder').classList.add('hidden');
  }

  try {
    const files = await listDriveFiles({
      folderId,
      filter: state.driveFilter,
      queryText: el('driveSearchInput').value,
      includeFolders: true,
    });
    if (epoch !== state.sessionEpoch) return;
    state.driveFilesCache = files;

    if (files.length === 0) {
      listEl.innerHTML = '<p class="empty-state">이 폴더에 조건에 맞는 파일이 없습니다.</p>';
      return;
    }

    listEl.innerHTML = '';
    files.forEach((file) => {
      const item = document.createElement('div');
      item.className = 'drive-file-item';

      const meta = document.createElement('div');
      meta.className = 'drive-file-meta';
      const title = document.createElement('strong');
      title.textContent = `${getCategoryLabel(file.category)} · ${file.name}`;
      const sub = document.createElement('small');
      if (file.category === 'folder') {
        sub.textContent = '하위 폴더 열기';
      } else {
        const modified = file.modifiedTime ? new Date(file.modifiedTime).toLocaleString('ko-KR') : '';
        const sizeStr = formatFileSize(file.size);
        sub.textContent = [modified, sizeStr].filter(Boolean).join(' · ');
      }
      meta.append(title, sub);

      const btn = document.createElement('button');
      btn.type = 'button';
      if (file.category === 'folder') {
        btn.className = 'btn btn-outline btn-sm';
        btn.textContent = '폴더 열기';
        btn.addEventListener('click', () => {
          state.driveNavStack.push({ id: file.id, name: file.name });
          refreshDriveFilesList();
        });
      } else {
        btn.className = 'btn btn-primary btn-sm';
        btn.textContent = '불러오기';
        btn.addEventListener('click', () => loadSelectedDriveFile(file, btn));
      }

      item.append(meta, btn);
      listEl.appendChild(item);
    });
  } catch (err) {
    listEl.innerHTML = '';
    const errP = document.createElement('p');
    errP.className = 'empty-state';
    errP.textContent = `조회 오류: ${err.message}`;
    listEl.appendChild(errP);
  }
}

async function loadSelectedDriveFile(file, buttonEl) {
  const epoch = state.sessionEpoch;
  const originalText = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = '다운로드 중...';

  try {
    const downloaded = await downloadDriveFile(file);
    if (epoch !== state.sessionEpoch) return;
    el('driveBrowserModal').close();

    if (downloaded.kind === 'audio') {
      setLoadedAudio(downloaded.blob, downloaded.fileName);
      showToast('드라이브에서 녹음 파일을 불러왔습니다. [음성 → 텍스트 변환]을 눌러 주세요.', 'success');
    } else if (downloaded.kind === 'log') {
      if (state.isDirty && !window.confirm('작성 중인 내용을 불러온 일지로 바꿀까요?')) return;
      adoptLoadedRecord(
        {
          ...downloaded.json,
          driveFileId: file.id,
          driveFolderId: file.parents?.[0] || downloaded.json?.driveFolderId || '',
          driveModifiedTime: file.modifiedTime || downloaded.json?.driveModifiedTime || '',
        },
        '드라이브 일지 불러옴'
      );
      showToast('저장된 상담일지를 불러왔습니다.', 'success');
    } else {
      if (
        state.record.rawSourceText.trim() &&
        !window.confirm('기존 원문을 불러온 텍스트로 덮어쓸까요?')
      ) {
        return;
      }
      applyImportedTranscript(downloaded.text, downloaded.fileName);
      showToast('드라이브에서 전사 파일을 불러왔습니다. [일지 자동 완성]을 눌러 주세요.', 'success');
    }
  } catch (err) {
    showToast(`파일 불러오기 실패: ${err.message}`, 'error');
  } finally {
    buttonEl.disabled = false;
    buttonEl.textContent = originalText;
  }
}

async function persistLocalCopy() {
  if (state.record.counselor.trim()) {
    state.counselors = saveCounselorHistory(state.record.counselor);
    renderCounselorHistory();
  }
  if (state.record.client.trim() || state.record.clientCode.trim()) {
    state.clients = saveClientPreset({ name: state.record.client, code: state.record.clientCode });
    renderClientSelect();
  }
  const recordToSave = stampRevision(
    { ...state.record, includeRawInSave: el('chkIncludeRaw').checked },
    { action: 'local-save', by: state.driveEmail }
  );
  const saved = await saveLogRecord(recordToSave);
  state.record = { ...recordToSave, updatedAt: saved.updatedAt };
}

async function handleSaveLocal() {
  // 로컬 임시저장은 기본 항목만 확인한다(구 레코드 재저장·인쇄가 막히지 않게).
  if (!validateOrShow('draft')) return;
  if (state.settings.sharedPcMode) {
    showToast(
      '공용 PC 보호 모드에서는 브라우저에 영구 저장하지 않습니다. 드라이브에 저장하거나, 개인 PC에서만 보호 모드를 꺼 주세요.',
      'error'
    );
    scheduleDraftSave();
    return;
  }
  await persistLocalCopy();
  state.logList.loaded = false;
  state.isDirty = false;
  clearDraft();
  setSaveState('로컬 저장 완료');
  showToast('내 기기 브라우저에 일지를 저장했습니다. (원문은 선택한 경우에만 포함)', 'success');
}

async function handleSaveToDrive() {
  try {
    const ok = await ensureDriveAuth();
    if (!ok) return;
    if (state.record.status !== 'final') {
      showToast('드라이브 최종 저장은 [최종확정] 상태일 때만 할 수 있습니다. 먼저 검토·확정해 주세요.', 'error');
      el('fieldStatus').focus();
      return;
    }
    if (!validateOrShow('final')) return;

    await ensureDefaultFolderResolved();
    const saveFolder = getActiveSaveFolderId();
    if (!saveFolder) {
      throw new Error(
        "저장할 폴더(공유드라이브 > Google 프로그램 > 상담일지)를 찾지 못했습니다. [설정 / 보안]에서 폴더 URL을 확인해 주세요."
      );
    }
    const includeRaw = el('chkIncludeRaw').checked;
    if (includeRaw &&
        !window.confirm('저장 파일에 상담 원문·전사문이 포함됩니다. 보관 근거와 기간을 확인했나요?')) {
      return;
    }
    // 저장에 성공한 경우에만 개정 번호·이력을 현재 레코드에 반영한다.
    const epoch = state.sessionEpoch;
    const recordToSave = stampRevision(
      { ...state.record, includeRawInSave: includeRaw },
      { action: 'drive-save', by: state.driveEmail }
    );

    let savedDrive;
    try {
      savedDrive = await saveCounselingLogToDrive(recordToSave, saveFolder, { includeRaw });
    } catch (err) {
      if (err.code !== 'DRIVE_CONFLICT') throw err;
      if (!window.confirm('드라이브 파일이 다른 곳에서 먼저 수정되었습니다. 현재 내용으로 덮어쓸까요?')) {
        showToast('덮어쓰기를 취소했습니다. 드라이브에서 최신본을 먼저 확인해 주세요.', 'error');
        return;
      }
      savedDrive = await saveCounselingLogToDrive(recordToSave, saveFolder, {
        includeRaw,
        force: true,
      });
    }
    if (epoch !== state.sessionEpoch) return;
    state.record = {
      ...recordToSave,
      driveFileId: savedDrive.fileId,
      driveFolderId: savedDrive.folderId,
      driveModifiedTime: savedDrive.modifiedTime || '',
    };
    if (!state.settings.sharedPcMode) {
      await saveLogRecord(state.record);
    }

    state.logList.loaded = false;
    state.isDirty = false;
    clearDraft();
    setSaveState('드라이브 저장 완료');
    showToast('연도 폴더에 워드 파일로 저장되었습니다.', 'success');
  } catch (err) {
    showToast(`드라이브 저장 실패: ${err.message}`, 'error');
  }
}

// =====================================================
// 로컬 일지 목록 & 암호화 백업
// =====================================================
async function openSavedLogsModal() {
  const epoch = state.sessionEpoch;
  const listEl = el('localLogList');
  listEl.innerHTML = '<p class="empty-state">목록 불러오는 중...</p>';
  el('savedLogsModal').showModal();

  const items = await listLogRecords();
  if (epoch !== state.sessionEpoch) return;
  if (items.length === 0) {
    listEl.innerHTML = '<p class="empty-state">로컬에 저장된 상담일지가 아직 없습니다.</p>';
    return;
  }

  listEl.innerHTML = '';
  items.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'drive-file-item';

    const meta = document.createElement('div');
    meta.className = 'drive-file-meta';
    const title = document.createElement('strong');
    title.textContent = `${item.date || '날짜미상'} · ${item.clientCode || maskClientName(item.client) || '대상자 미입력'} (${item.method || ''}/${item.type || ''})`;
    const sub = document.createElement('small');
    sub.textContent = `담당자: ${item.counselor || '-'} · 주제: ${item.topic || '(없음)'}`;
    meta.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'btn-group';

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'btn btn-primary btn-sm';
    loadBtn.textContent = '열기';
    loadBtn.addEventListener('click', () => {
      if (state.isDirty && !window.confirm('작성 중인 내용을 불러온 일지로 바꿀까요?')) return;
      adoptLoadedRecord(item, '로컬 기록 불러옴');
      el('savedLogsModal').close();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger btn-sm';
    delBtn.textContent = '삭제';
    delBtn.addEventListener('click', async () => {
      if (!window.confirm('이 로컬 일지를 삭제할까요? 드라이브 파일은 삭제되지 않습니다.')) return;
      await deleteLogRecord(item.id);
      showToast('로컬 일지를 삭제했습니다.', 'success');
      openSavedLogsModal();
    });

    actions.append(loadBtn, delBtn);
    row.append(meta, actions);
    listEl.appendChild(row);
  });
}

async function handleExportEncryptedBackup() {
  const password = window.prompt('백업 파일을 잠글 비밀번호를 입력하세요 (최소 12자):');
  if (!password || password.length < 12) {
    showToast('비밀번호는 12자 이상 입력해야 합니다.', 'error');
    return;
  }
  const confirmPassword = window.prompt('비밀번호를 한 번 더 입력하세요:');
  if (confirmPassword !== password) {
    showToast('비밀번호가 서로 다릅니다.', 'error');
    return;
  }
  const includeRaw = el('chkIncludeRaw').checked;
  const logs = (await listLogRecords()).map((log) =>
    sanitizeRecordForSave(log, { includeRaw })
  );
  const encrypted = await encryptBackupPayload(
    {
      logs,
      clients: state.clients,
      counselors: state.counselors,
    },
    password
  );
  const blob = new Blob([JSON.stringify(encrypted, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `미래지움_상담일지_암호화백업_${getTodayIsoDate()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast('비밀번호로 암호화된 백업 파일을 저장했습니다.', 'success');
}

async function handleImportEncryptedBackup(file) {
  if (!file) return;
  const password = window.prompt('백업 파일 복호화 비밀번호를 입력하세요:');
  if (!password) return;
  try {
    const parsed = JSON.parse(await file.text());
    const decrypted = validateBackupPayload(await decryptBackupPayload(parsed, password));
    const existing = await listLogRecords();
    const existingIds = new Set(existing.map((log) => log.id));
    const conflicts = decrypted.logs.filter((log) => existingIds.has(log.id));
    const proceed = window.confirm(
      `백업에서 일지 ${decrypted.logs.length}건, 대상자 ${decrypted.clients.length}명을 복원합니다.` +
        (conflicts.length ? ` 같은 ID의 기존 일지 ${conflicts.length}건은 덮어씁니다.` : '') +
        ' 계속할까요?'
    );
    if (!proceed) return;
    for (const log of decrypted.logs) {
      await saveLogRecord(log);
    }
    if (decrypted.clients.length) {
      state.clients = mergeClients(decrypted.clients);
      renderClientSelect();
    }
    if (decrypted.counselors.length) {
      decrypted.counselors.forEach((name) => saveCounselorHistory(name));
      state.counselors = loadCounselorHistory();
      renderCounselorHistory();
    }
    showToast(`${decrypted.logs.length}건의 상담일지를 복원했습니다.`, 'success');
    openSavedLogsModal();
  } catch (err) {
    showToast(`복원 실패 (비밀번호 또는 파일 확인): ${err.message}`, 'error');
  }
}


// =====================================================
// 완성된 일지 목록 탭 & 일괄 인쇄
// =====================================================
function switchTab(tab) {
  if (tab === 'list' && !isDriveAuthenticated()) {
    showToast('완성된 일지 목록은 로그인 후에만 볼 수 있습니다.', 'error');
    return;
  }
  state.activeTab = tab;
  const isList = tab === 'list';
  el('writeView').classList.toggle('hidden', isList);
  el('listView').classList.toggle('hidden', !isList);
  el('tabWriteBtn').classList.toggle('active', !isList);
  el('tabListBtn').classList.toggle('active', isList);
  el('tabWriteBtn').setAttribute('aria-selected', String(!isList));
  el('tabListBtn').setAttribute('aria-selected', String(isList));
  resetIdleTimer();
  if (isList && !state.logList.loaded) {
    refreshLogList();
  }
}

/** 로그아웃·유휴 잠금 시 목록·선택·인쇄 데이터를 비우고 작성 탭으로 돌린다. */
function clearLogListUi() {
  clearLogListState(state.logList);
  document.body.classList.remove('batch-printing');
  el('batchPrintArea').innerHTML = '';
  el('logListBody').innerHTML = '';
  el('logListStatus').textContent = '';
  el('logSelectionCount').textContent = '선택 0건';
  el('logYearFilter').innerHTML = '<option value="">전체 연도</option>';
  el('logMonthFilter').value = '';
  el('logClientSearch').value = '';
  el('logTopicSearch').value = '';
  el('logListEmpty').classList.add('hidden');
  state.activeTab = 'write';
  el('writeView').classList.remove('hidden');
  el('listView').classList.add('hidden');
  el('tabWriteBtn').classList.add('active');
  el('tabListBtn').classList.remove('active');
  el('tabWriteBtn').setAttribute('aria-selected', 'true');
  el('tabListBtn').setAttribute('aria-selected', 'false');
}

function currentLogFilters() {
  return {
    year: el('logYearFilter').value,
    month: el('logMonthFilter').value,
    clientQuery: el('logClientSearch').value,
    topicQuery: el('logTopicSearch').value,
  };
}

function filteredLogEntries() {
  return filterLogEntries(state.logList.entries, currentLogFilters());
}

function updateLogSelectionCount() {
  el('logSelectionCount').textContent = `선택 ${state.logList.selectedKeys.size}건`;
}

function populateLogYearFilter() {
  const select = el('logYearFilter');
  const previous = select.value;
  const years = [...new Set(state.logList.entries.map((e) => String(e.date || '').slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))].sort().reverse();
  select.innerHTML = '<option value="">전체 연도</option>';
  years.forEach((year) => select.appendChild(new Option(`${year}년`, year)));
  select.value = years.includes(previous) ? previous : '';
}

function renderLogList() {
  const tbody = el('logListBody');
  tbody.innerHTML = '';
  const entries = filteredLogEntries();
  el('logListEmpty').classList.toggle('hidden', entries.length > 0);
  entries.forEach((entry) => {
    const tr = document.createElement('tr');
    tr.className = 'log-row';

    const tdCheck = document.createElement('td');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.logList.selectedKeys.has(entry.key);
    checkbox.setAttribute('aria-label', `${entry.date} ${entry.clientLabel} 일지 선택`);
    checkbox.addEventListener('click', (e) => e.stopPropagation());
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.logList.selectedKeys.add(entry.key);
      else state.logList.selectedKeys.delete(entry.key);
      updateLogSelectionCount();
      resetIdleTimer();
    });
    tdCheck.appendChild(checkbox);

    const tdDate = document.createElement('td');
    tdDate.textContent = entry.date || '날짜미상';
    const tdClient = document.createElement('td');
    tdClient.textContent = entry.clientLabel;
    const tdTopic = document.createElement('td');
    tdTopic.textContent = entry.topic || '(주제 없음)';
    const tdCounselor = document.createElement('td');
    tdCounselor.textContent = entry.counselor || '-';
    const tdLocation = document.createElement('td');
    tdLocation.textContent = entry.locations
      .map((loc) => (loc === 'drive' ? '드라이브' : '로컬'))
      .join(' · ');

    const tdOpen = document.createElement('td');
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-outline btn-sm';
    openBtn.textContent = '열기';
    openBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openLogEntry(entry);
    });
    tdOpen.appendChild(openBtn);

    tr.append(tdCheck, tdDate, tdClient, tdTopic, tdCounselor, tdLocation, tdOpen);
    tr.addEventListener('click', () => openLogEntry(entry));
    tbody.appendChild(tr);
  });
  updateLogSelectionCount();
}

async function refreshLogList() {
  if (!isDriveAuthenticated()) {
    showToast('완성된 일지 목록은 로그인 후에만 볼 수 있습니다.', 'error');
    return;
  }
  const epoch = state.sessionEpoch;
  // 조회에 실패하면 옛 목록을 잘못 보여주지 않도록 먼저 비운다.
  clearLogListState(state.logList);
  renderLogList();
  el('logListStatus').textContent = '드라이브와 로컬에서 완성된 일지를 불러오는 중...';
  try {
    const localRecords = await listLogRecords();
    if (epoch !== state.sessionEpoch) return;
    const entries = localRecords
      .map((record) => toLogListEntry({ record, location: 'local' }))
      .filter(Boolean);

    await ensureDefaultFolderResolved();
    const saveFolder = getActiveSaveFolderId();
    if (!saveFolder) {
      throw new Error(
        '일지 폴더(공유드라이브 > Google 프로그램 > 상담일지)를 찾지 못했습니다. [설정 / 보안]에서 폴더 URL을 확인해 주세요.'
      );
    }
    const driveFiles = await listSavedLogFiles(saveFolder);
    if (epoch !== state.sessionEpoch) return;
    let failedCount = 0;
    for (const file of driveFiles) {
      try {
        const downloaded = await downloadDriveFile(file);
        if (epoch !== state.sessionEpoch) return;
        if (downloaded.kind !== 'log' || !downloaded.json) {
          failedCount += 1;
          continue;
        }
        // 목록에는 메타데이터만 남기고 본문은 버린다.
        const entry = toLogListEntry({ record: downloaded.json, location: 'drive', driveFile: file });
        if (entry) entries.push(entry);
        else failedCount += 1;
      } catch {
        if (epoch !== state.sessionEpoch) return;
        failedCount += 1;
      }
    }
    state.logList.entries = mergeLogEntries(entries);
    state.logList.loaded = true;
    populateLogYearFilter();
    renderLogList();
    el('logListStatus').textContent =
      `완성된 일지 ${state.logList.entries.length}건입니다.` +
      (failedCount ? ` 드라이브 파일 ${failedCount}건은 읽지 못해 목록에서 제외했습니다.` : '');
  } catch (err) {
    if (epoch !== state.sessionEpoch) return;
    clearLogListState(state.logList);
    renderLogList();
    el('logListStatus').textContent = `목록 조회 실패: ${err.message}`;
    showToast(`완성된 일지 목록 조회 실패: ${err.message}`, 'error');
  }
}

async function fetchEntryRecord(entry) {
  if (entry.driveFile) {
    const downloaded = await downloadDriveFile(entry.driveFile);
    if (downloaded.kind !== 'log' || !downloaded.json) {
      throw new Error('드라이브 일지 내용을 읽지 못했습니다.');
    }
    return {
      ...downloaded.json,
      driveFileId: entry.driveFile.id,
      driveFolderId: entry.driveFile.parents?.[0] || downloaded.json.driveFolderId || '',
      driveModifiedTime: entry.driveFile.modifiedTime || downloaded.json.driveModifiedTime || '',
    };
  }
  if (entry.localRecord) return entry.localRecord;
  throw new Error('불러올 일지 내용이 없습니다.');
}

async function openLogEntry(entry) {
  const epoch = state.sessionEpoch;
  if (state.isDirty && !window.confirm('작성 중인 내용을 불러온 일지로 바꿀까요?')) return;
  try {
    const record = await fetchEntryRecord(entry);
    if (epoch !== state.sessionEpoch || !isDriveAuthenticated()) return;
    adoptLoadedRecord(record, '완성된 일지 불러옴');
    switchTab('write');
    showToast('일지를 불러왔습니다. 수정 후 다시 저장할 수 있습니다.', 'success');
  } catch (err) {
    if (epoch !== state.sessionEpoch) return;
    showToast(`일지 불러오기 실패: ${err.message}`, 'error');
  }
}

async function printSelectedLogs() {
  const epoch = state.sessionEpoch;
  const selected = state.logList.entries.filter((e) => state.logList.selectedKeys.has(e.key));
  if (selected.length === 0) {
    showToast('인쇄할 일지를 먼저 선택해 주세요.', 'error');
    return;
  }
  const summary = summarizeSelection(selected);
  const period = summary.from && summary.to
    ? summary.from === summary.to
      ? summary.from
      : `${summary.from} ~ ${summary.to}`
    : '날짜미상';
  if (!window.confirm(`선택한 일지 ${summary.count}건(${period})을 한 건당 한 페이지씩 인쇄할까요?\n원문·전사문은 인쇄에 포함되지 않습니다.`)) {
    return;
  }
  // 인쇄는 날짜 오름차순으로 한다.
  const ordered = [...selected].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const records = [];
  let failedCount = 0;
  el('logListStatus').textContent = '인쇄할 일지 내용을 불러오는 중...';
  for (const entry of ordered) {
    try {
      const record = await fetchEntryRecord(entry);
      if (epoch !== state.sessionEpoch) return;
      // 원문·전사문과 상태는 인쇄 데이터에서 제외한다.
      records.push(normalizeRecord(sanitizeRecordForSave(record, { includeRaw: false })));
    } catch {
      if (epoch !== state.sessionEpoch) return;
      failedCount += 1;
    }
  }
  if (records.length === 0) {
    el('logListStatus').textContent = '인쇄할 일지를 불러오지 못했습니다.';
    showToast('선택한 일지를 모두 불러오지 못해 인쇄를 중단했습니다.', 'error');
    return;
  }
  state.logList.printRecords = records;
  el('batchPrintArea').innerHTML = buildBatchPrintHtml(records);
  document.body.classList.add('batch-printing');
  const cleanup = () => {
    document.body.classList.remove('batch-printing');
    el('batchPrintArea').innerHTML = '';
    state.logList.printRecords = [];
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  el('logListStatus').textContent =
    `일지 ${records.length}건을 인쇄합니다.` +
    (failedCount ? ` 불러오기 실패 ${failedCount}건은 건너뛰었습니다.` : '');
  if (failedCount) {
    showToast(`일지 ${failedCount}건은 불러오지 못해 인쇄에서 건너뛰었습니다.`, 'error');
  }
  window.print();
  // afterprint가 오지 않는 브라우저에서도 인쇄 데이터가 남지 않게 한다.
  setTimeout(cleanup, 60000);
}

// =====================================================
// 설정 모달 & 이벤트 바인딩
// =====================================================
function openSettingsModal() {
  if (!isDriveAuthenticated()) {
    showToast('연동 설정은 로그인 후에만 변경할 수 있습니다.', 'error');
    return;
  }
  const s = state.settings;
  el('settingClientId').value = s.googleClientId || '';
  el('settingDefaultFolderPath').value = s.defaultFolderPath || DEFAULT_SHARED_FOLDER_PATH.join('/');
  el('settingSourceFolderId').value = s.sourceFolderId || '';
  el('settingSaveFolderId').value = s.saveFolderId || '';
  el('settingLocalWhisperUrl').value = s.localWhisperUrl || '';
  el('settingOllamaUrl').value = s.ollamaUrl || '';
  el('settingOllamaModel').value = s.ollamaModel || '';
  el('settingAinoteUseHelper').checked = s.ainoteUseHelper !== false;
  el('settingAinoteHelperPort').value = s.ainoteHelperPort ?? DEFAULT_HELPER_PORT;
  el('settingAinotePort').value = s.ainotePort ?? DEFAULT_AINOTE_PORT;
  // 토큰은 저장돼 있어도 화면에 다시 표시하지 않는다.
  el('settingAinoteToken').value = '';
  el('settingAinoteToken').placeholder = s.ainoteToken
    ? '토큰이 저장돼 있습니다 (바꾸려면 새 토큰 입력)'
    : '토큰 (필요한 경우에만)';
  el('settingAinoteTokenClear').checked = false;
  el('settingSharedPcMode').checked = Boolean(s.sharedPcMode);
  el('settingsModal').showModal();
}

function saveSettingsFromModal() {
  if (!isDriveAuthenticated()) {
    showToast('연동 설정은 로그인 후에만 변경할 수 있습니다.', 'error');
    return;
  }
  const previous = state.settings;
  let ainotePort;
  let ainoteHelperPort;
  try {
    assertLocalServiceUrl(el('settingLocalWhisperUrl').value.trim() || 'http://127.0.0.1:8000/transcribe', '로컬 Whisper 서버');
    assertLocalServiceUrl(el('settingOllamaUrl').value.trim() || 'http://127.0.0.1:11434', 'Ollama');
    ainotePort = normalizeAinotePort(el('settingAinotePort').value.trim());
    ainoteHelperPort = normalizeAinotePort(
      el('settingAinoteHelperPort').value.trim(),
      DEFAULT_HELPER_PORT,
      '연결 도우미 포트'
    );
  } catch (err) {
    showToast(err.message, 'error');
    return;
  }
  const ainoteTokenInput = el('settingAinoteToken').value.trim();
  const ainoteToken = el('settingAinoteTokenClear').checked
    ? ''
    : ainoteTokenInput || previous.ainoteToken || '';
  state.settings = {
    googleClientId: el('settingClientId').value.trim(),
    defaultFolderPath:
      el('settingDefaultFolderPath').value.trim() || DEFAULT_SHARED_FOLDER_PATH.join('/'),
    sourceFolderId: el('settingSourceFolderId').value.trim(),
    saveFolderId: el('settingSaveFolderId').value.trim(),
    localWhisperUrl: el('settingLocalWhisperUrl').value.trim() || 'http://127.0.0.1:8000/transcribe',
    ollamaUrl: el('settingOllamaUrl').value.trim() || 'http://127.0.0.1:11434',
    ollamaModel: el('settingOllamaModel').value.trim() || 'qwen2.5:7b',
    ainoteUseHelper: el('settingAinoteUseHelper').checked,
    ainoteHelperPort,
    ainotePort,
    ainoteToken,
    analyzerEngine: previous.analyzerEngine === 'builtin' ? 'builtin' : 'ollama',
    sharedPcMode: el('settingSharedPcMode').checked,
    settingsVersion: 4,
    sharedPcModeNoticePending: false,
  };
  state.resolvedDefaultFolder = null;
  saveSettings(state.settings);
  applySharedPcMode(state.settings.sharedPcMode);
  el('sharedPcNotice').classList.add('hidden');
  el('settingsModal').close();
  const connectionChanged =
    previous.googleClientId !== state.settings.googleClientId ||
    previous.defaultFolderPath !== state.settings.defaultFolderPath ||
    previous.sourceFolderId !== state.settings.sourceFolderId ||
    previous.saveFolderId !== state.settings.saveFolderId;
  if (connectionChanged) {
    lockApp('연동 설정이 바뀌어 다시 로그인해야 합니다.');
    return;
  }
  resetIdleTimer();
  showToast(
    state.settings.sharedPcMode && !previous.sharedPcMode
      ? '설정이 저장되었습니다. 기존 로컬 일지는 자동 삭제되지 않으니 필요하면 전체 삭제를 실행하세요.'
      : '설정이 저장되었습니다.',
    'success'
  );
}

function bindTimeInputs() {
  const startInput = el('fieldTimeStart');
  const endInput = el('fieldTimeEnd');
  const presetSel = el('fieldTimeSlotPreset');
  const displayInput = el('fieldTimeDisplay');

  const updateFromPair = () => {
    if (startInput.value && endInput.value) {
      const range = `${startInput.value}~${endInput.value}`;
      state.record.time = range;
      displayInput.value = range;
      renderSheetPreview();
      markDirty();
    }
  };
  startInput.addEventListener('change', updateFromPair);
  endInput.addEventListener('change', updateFromPair);
  presetSel.addEventListener('change', () => {
    if (!presetSel.value) return;
    const [s, e] = presetSel.value.split('~');
    startInput.value = s;
    endInput.value = e;
    state.record.time = presetSel.value;
    displayInput.value = presetSel.value;
    renderSheetPreview();
    markDirty();
  });
  displayInput.addEventListener('input', () => {
    state.record.time = displayInput.value;
    renderSheetPreview();
    markDirty();
  });
}

const TEMPLATES = {
  general: { topic: '일반 상담' },
  crisis: { topic: '위기·안전 확인' },
  family: { topic: '가족 관계 및 소통' },
  independence: { topic: '자립 준비 및 일상생활' },
};

function bindEvents() {
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => el(btn.dataset.closeModal)?.close());
  });
  document.querySelectorAll('dialog.app-modal').forEach((dialog) => {
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
  });

  el('btnOpenPreLoginGuide').addEventListener('click', () => el('guideModal').showModal());
  el('btnStaffLogin').addEventListener('click', () => handleStaffLogin({ fromGate: true }));
  el('btnOpenSettings').addEventListener('click', openSettingsModal);
  el('btnSaveSettings').addEventListener('click', saveSettingsFromModal);
  el('btnOpenGuide').addEventListener('click', () => el('guideModal').showModal());
  el('btnAckSharedPc').addEventListener('click', () => {
    state.settings.sharedPcModeNoticePending = false;
    saveSettings(state.settings);
    el('sharedPcNotice').classList.add('hidden');
  });
  el('btnSharedPcSettings').addEventListener('click', openSettingsModal);

  el('btnWipeLocalData').addEventListener('click', async () => {
    if (!isDriveAuthenticated()) {
      showToast('로컬 데이터 삭제는 로그인 후에만 할 수 있습니다.', 'error');
      return;
    }
    const logs = await listLogRecords();
    const ok = window.confirm(
      `이 브라우저의 로컬 상담일지 ${logs.length}건과 대상자·상담자 목록, 임시저장을 모두 영구 삭제할까요?\n구글 드라이브 파일과 연동 설정은 유지됩니다.`
    );
    if (!ok) return;
    if (!window.confirm('정말 삭제할까요? 이 작업은 되돌릴 수 없습니다.')) return;
    await wipeAllLocalSensitiveData();
    clearSensitiveState();
    state.record.counselorEmail = state.driveEmail;
    state.record.createdByEmail = state.driveEmail;
    el('settingsModal').close();
    setSaveState('로컬 데이터 삭제됨');
    showToast('브라우저의 로컬 상담 데이터를 모두 삭제했습니다.', 'success');
  });

  el('btnDriveAuth').addEventListener('click', async () => {
    if (isDriveAuthenticated()) {
      if (state.isDirty && !window.confirm('저장하지 않은 작성 내용이 있습니다. 로그아웃하면 내용이 비워집니다. 계속할까요?')) {
        return;
      }
      lockApp();
      showToast('로그아웃되어 화면이 잠겼고 작성 내용이 비워졌습니다.');
      return;
    }
    await handleStaffLogin({ fromGate: false });
  });

  el('btnPickDriveSource').addEventListener('click', async () => {
    try {
      const ok = await ensureDriveAuth();
      if (!ok) return;
      state.driveNavStack = [];
      el('driveBrowserModal').showModal();
      await refreshDriveFilesList();
    } catch (err) {
      showToast(`드라이브 연결 오류: ${err.message}`, 'error');
    }
  });
  el('btnDriveParentFolder').addEventListener('click', () => {
    if (state.driveNavStack.length > 0) {
      state.driveNavStack.pop();
      refreshDriveFilesList();
    }
  });
  el('btnRefreshDriveFiles').addEventListener('click', refreshDriveFilesList);
  el('btnAinoteImport').addEventListener('click', openAinoteImportModal);
  el('btnRefreshAinoteNotes').addEventListener('click', refreshAinoteNotes);
  el('driveSearchInput').addEventListener('input', () => {
    clearTimeout(state.searchTimerId);
    state.searchTimerId = setTimeout(refreshDriveFilesList, 400);
  });
  document.querySelectorAll('[data-drive-filter]').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('[data-drive-filter]').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      state.driveFilter = tab.dataset.driveFilter;
      state.driveNavStack = [];
      refreshDriveFilesList();
    });
  });

  el('localSourceInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await handleLocalSourceFile(file);
    e.target.value = '';
  });
  el('btnStartRecord').addEventListener('click', startMicRecording);
  el('btnStopRecord').addEventListener('click', stopMicRecording);
  el('btnTranscribeAudio').addEventListener('click', runAudioTranscription);
  el('btnAutoFillJournal').addEventListener('click', runAutoFillJournal);
  const engineSelect = el('analyzerEngineSelect');
  engineSelect.value = state.settings.analyzerEngine === 'builtin' ? 'builtin' : 'ollama';
  engineSelect.addEventListener('change', () => {
    state.settings.analyzerEngine = engineSelect.value === 'builtin' ? 'builtin' : 'ollama';
    saveSettings(state.settings);
  });
  el('btnPreviewMask').addEventListener('click', () => {
    const raw = el('rawTranscriptInput').value;
    const count = countMaskingChanges(raw, { clientName: state.record.client });
    el('maskPreviewText').textContent = count
      ? `마스킹하면 ${count}건이 가려집니다. 전화번호·주민번호·이메일·대상자명 등 일부 패턴만 대상이며, 그 외 개인정보는 직접 확인하세요.`
      : '마스킹 대상 패턴이 발견되지 않았습니다. 그 외 개인정보가 없는지 직접 확인하세요.';
  });
  el('btnUndoMask').addEventListener('click', () => {
    if (state.maskUndoText === null) return;
    el('rawTranscriptInput').value = state.maskUndoText;
    state.record.rawSourceText = state.maskUndoText;
    state.maskUndoText = null;
    el('btnUndoMask').classList.add('hidden');
    el('maskPreviewText').textContent = '마스킹을 되돌렸습니다.';
    markDirty({ autoField: true });
  });
  el('btnConfirmAuto').addEventListener('click', () => {
    state.record.autoConfirmed = true;
    el('autoGeneratedBanner').classList.add('hidden');
    showToast('자동정리 내용 확인으로 표시했습니다.', 'success');
    markDirty({ material: false });
  });

  el('fieldDate').addEventListener('input', (e) => {
    state.record.date = e.target.value;
    renderSheetPreview();
    markDirty();
  });
  el('fieldCounselor').addEventListener('input', (e) => {
    state.record.counselor = e.target.value;
    renderSheetPreview();
    markDirty();
  });
  el('fieldClientSelect').addEventListener('change', (e) => {
    const entry = state.clients[Number(e.target.value)];
    if (entry) {
      state.record.client = entry.name;
      state.record.clientCode = entry.code;
      el('fieldClientInput').value = entry.name;
      el('fieldClientCode').value = entry.code;
      el('chkRecordingConsent').checked = false;
      renderSheetPreview();
      markDirty();
    }
  });
  el('fieldClientInput').addEventListener('input', (e) => {
    state.record.client = e.target.value;
    renderSheetPreview();
    markDirty();
  });
  el('fieldClientInput').addEventListener('change', () => {
    el('chkRecordingConsent').checked = false;
  });
  el('fieldClientCode').addEventListener('input', (e) => {
    state.record.clientCode = e.target.value.trim();
    renderSheetPreview();
    markDirty();
  });
  el('btnSaveClientPreset').addEventListener('click', async () => {
    const name = el('fieldClientInput').value.trim();
    const code = el('fieldClientCode').value.trim();
    if (!name && !code) {
      showToast('목록에 저장할 대상자 이름 또는 가명 코드를 입력하세요.', 'error');
      return;
    }
    if (!code) {
      showToast('파일명 보호를 위해 가명 코드/사례번호를 함께 입력해 주세요.', 'error');
      el('fieldClientCode').focus();
      return;
    }
    state.clients = saveClientPreset({ name, code });
    renderClientSelect();
    showToast('대상자 목록에 추가했습니다.', 'success');
    const folder = getActiveSaveFolderId();
    if (folder && isDriveAuthenticated()) {
      try {
        state.clients = saveClients(await syncClientsWithDrive(state.clients, folder));
        renderClientSelect();
      } catch (err) {
        showToast(`대상자 목록 드라이브 동기화 실패: ${err.message}`, 'error');
      }
    }
  });
  el('fieldMethodEtc').addEventListener('input', (e) => {
    state.record.methodEtc = e.target.value;
    renderSheetPreview();
    markDirty();
  });
  el('fieldTypeEtc').addEventListener('input', (e) => {
    state.record.typeEtc = e.target.value;
    renderSheetPreview();
    markDirty();
  });
  bindTimeInputs();

  const textFieldMap = [
    ['fieldTopic', 'topic'],
    ['fieldContent', 'content'],
    ['fieldResult', 'result'],
    ['fieldNotes', 'notes'],
    ['rawTranscriptInput', 'rawSourceText'],
  ];
  textFieldMap.forEach(([domId, key]) => {
    el(domId).addEventListener('input', (e) => {
      state.record[key] = e.target.value;
      renderSheetPreview();
      markDirty({ autoField: AUTO_GENERATED_KEYS.includes(key) });
    });
  });
  el('fieldStatus').addEventListener('change', (e) => {
    const next = e.target.value;
    if ((next === 'reviewed' || next === 'final') && !validateOrShow(next)) {
      e.target.value = state.record.status;
      return;
    }
    state.record.status = next;
    setSaveState('상태 변경됨');
    markDirty({ material: false });
  });
  el('fieldTemplateSelect').addEventListener('change', (e) => {
    const tpl = TEMPLATES[e.target.value];
    if (!tpl) return;
    for (const [key, value] of Object.entries(tpl)) {
      if (value && !String(state.record[key] || '').trim()) {
        state.record[key] = value;
      }
    }
    syncFormFromRecord();
    markDirty({ autoField: true });
    showToast('템플릿을 비어 있는 칸에만 채웠습니다.', 'success');
  });
  el('chkIncludeRaw').addEventListener('change', (e) => {
    state.record.includeRawInSave = e.target.checked;
    markDirty({ material: false });
  });

  el('btnMarkReviewed').addEventListener('click', () => {
    if (!validateOrShow('reviewed')) return;
    state.record.status = 'reviewed';
    syncFormFromRecord();
    setSaveState('검토 완료');
    markDirty({ material: false });
  });
  el('btnMarkFinal').addEventListener('click', () => {
    if (!validateOrShow('final')) return;
    state.record.status = 'final';
    syncFormFromRecord();
    setSaveState('최종확정');
    markDirty({ material: false });
    showToast('최종확정 상태입니다. 드라이브에 저장할 수 있습니다.', 'success');
  });

  el('btnNewLog').addEventListener('click', () => {
    if (state.isDirty && !window.confirm('현재 작성 중인 내용을 비우고 새 상담일지를 시작할까요?')) {
      return;
    }
    clearLoadedAudio();
    clearDraft();
    const keepCounselor = state.record.counselor;
    state.record = createEmptyRecord();
    state.record.counselor = keepCounselor;
    state.record.counselorEmail = state.driveEmail;
    state.record.createdByEmail = state.driveEmail;
    state.isDirty = false;
    state.maskUndoText = null;
    el('btnUndoMask').classList.add('hidden');
    el('maskPreviewText').textContent = '';
    el('analyzeStatusText').textContent = '';
    el('chkRecordingConsent').checked = false;
    el('fieldTemplateSelect').value = '';
    syncFormFromRecord();
    setSaveState('새 일지');
  });

  el('btnOpenSavedLogs').addEventListener('click', openSavedLogsModal);
  el('tabWriteBtn').addEventListener('click', () => switchTab('write'));
  el('tabListBtn').addEventListener('click', () => switchTab('list'));
  el('btnRefreshLogList').addEventListener('click', refreshLogList);
  ['logYearFilter', 'logMonthFilter'].forEach((id) => {
    el(id).addEventListener('change', renderLogList);
  });
  ['logClientSearch', 'logTopicSearch'].forEach((id) => {
    el(id).addEventListener('input', renderLogList);
  });
  el('btnSelectAllLogs').addEventListener('click', () => {
    filteredLogEntries().forEach((entry) => state.logList.selectedKeys.add(entry.key));
    renderLogList();
  });
  el('btnClearLogSelection').addEventListener('click', () => {
    state.logList.selectedKeys.clear();
    renderLogList();
  });
  el('btnPrintSelectedLogs').addEventListener('click', printSelectedLogs);

  el('btnSaveLocal').addEventListener('click', handleSaveLocal);
  el('btnSaveToDrive').addEventListener('click', handleSaveToDrive);
  el('btnDownloadWord').addEventListener('click', () => {
    if (!validateOrShow('draft')) return;
    downloadWordDocument(state.record, { includeRaw: el('chkIncludeRaw').checked });
  });
  el('btnPrintPdf').addEventListener('click', () => {
    if (!validateOrShow('draft')) return;
    window.print();
  });

  el('btnExportEncryptedBackup').addEventListener('click', handleExportEncryptedBackup);
  el('importBackupInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await handleImportEncryptedBackup(file);
    e.target.value = '';
  });

  window.addEventListener('beforeunload', (e) => {
    if (state.isDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  ['pointerdown', 'keydown', 'touchstart'].forEach((eventName) => {
    window.addEventListener(eventName, resetIdleTimer, { passive: true });
  });
}

function renderFacilityPolicy() {
  const versionText = `버전 ${APP_VERSION} · 최종 수정일 ${APP_LAST_UPDATED}`;
  el('appVersionLabel').textContent = versionText;
  el('loginSupportText').textContent = FACILITY_POLICY.supportContact
    ? `접속이 안 되면 ${FACILITY_POLICY.supportContact}에 문의하세요.`
    : '접속이 안 되면 시설 관리자에게 문의하세요.';
  const parts = [];
  if (FACILITY_POLICY.retentionPeriod) parts.push(`보관 기간: ${FACILITY_POLICY.retentionPeriod}`);
  if (FACILITY_POLICY.destructionOwner) parts.push(`파기 담당: ${FACILITY_POLICY.destructionOwner}`);
  el('facilityPolicyText').textContent = parts.length
    ? `${parts.join(' · ')}. 자세한 내용은 시설 규정을 따릅니다.`
    : '보관 기간과 파기 절차는 시설 규정을 따릅니다. 자세한 내용은 시설 관리자에게 문의하세요.';
  const link = el('privacyPolicyLink');
  let policyUrl = '';
  try {
    const parsed = new URL(FACILITY_POLICY.privacyPolicyUrl);
    if (parsed.protocol === 'https:') policyUrl = parsed.toString();
  } catch {}
  if (policyUrl) {
    link.href = policyUrl;
    link.classList.remove('hidden');
  } else {
    link.removeAttribute('href');
    link.classList.add('hidden');
  }
}

function init() {
  renderFacilityPolicy();
  populateTimeSelectors();
  updateDriveAuthUi();
  bindEvents();
  // 로그인 전에는 대상자·상담자 목록과 작성 내용을 화면에 올리지 않는다.
  syncFormFromRecord();
  setSaveState('새 일지');
  showLoginGate();
}

init();
