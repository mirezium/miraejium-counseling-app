import {
  ALLOWED_EMAIL_DOMAIN,
  DEFAULT_SHARED_FOLDER_PATH,
  COUNSELING_METHODS,
  COUNSELING_TYPES,
  AUDIO_EXTENSIONS,
  buildHalfHourPoints,
  buildHalfHourSlots,
  getTodayIsoDate,
  formatKoreanDate,
} from './config.js?v=20261219a';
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
} from './storage.js?v=20261219a';
import {
  extractFolderId,
  isDriveAuthenticated,
  clearDriveAuth,
  authenticateDrive,
  resolveSharedFolderPath,
  listDriveFiles,
  downloadDriveFile,
  saveCounselingLogToDrive,
  syncClientsWithDrive,
} from './googleDrive.js?v=20261219a';
import {
  transcribeWithBrowserWhisper,
  transcribeWithLocalServer,
} from './audioTranscriber.js?v=20261219a';
import {
  maskSensitiveInfo,
  analyzeLocallyBuiltIn,
  analyzeWithLocalOllama,
} from './journalAnalyzer.js?v=20261219a';
import { downloadWordDocument } from './printTemplate.js?v=20261219a';

const el = (id) => document.getElementById(id);

function createEmptyRecord() {
  return {
    id: crypto.randomUUID ? crypto.randomUUID() : `log_${Date.now()}`,
    driveFileId: '',
    driveFolderId: '',
    date: getTodayIsoDate(),
    counselor: '',
    client: '',
    method: '내방',
    methodEtc: '',
    type: '개별',
    typeEtc: '',
    time: '09:00~09:30',
    topic: '',
    content: '',
    result: '',
    notes: '',
    rawSourceText: '',
    sourceFileName: '',
  };
}

const state = {
  settings: loadSettings(),
  record: createEmptyRecord(),
  clients: loadClients(),
  counselors: loadCounselorHistory(),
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
};

function showToast(message, type = 'info') {
  const container = el('toastContainer');
  const div = document.createElement('div');
  div.className = `toast ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
  div.textContent = message;
  container.appendChild(div);
  setTimeout(() => div.remove(), 3800);
}

function setSaveState(text) {
  el('saveStateLabel').textContent = text;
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
  const points = buildHalfHourPoints(8, 22);
  const slots = buildHalfHourSlots(8, 22);

  const startSel = el('fieldTimeStart');
  const endSel = el('fieldTimeEnd');
  const presetSel = el('fieldTimeSlotPreset');

  startSel.innerHTML = '<option value="">시작 시간</option>';
  endSel.innerHTML = '<option value="">종료 시간</option>';
  presetSel.innerHTML = '<option value="">30분 단위 빠른 선택</option>';

  points.forEach((pt) => {
    startSel.appendChild(new Option(pt, pt));
    endSel.appendChild(new Option(pt, pt));
  });

  slots.forEach((slot) => {
    presetSel.appendChild(new Option(slot, slot));
  });
}

function renderClientSelect() {
  const sel = el('fieldClientSelect');
  const current = sel.value;
  sel.innerHTML = '<option value="">-- 저장된 대상자 선택 --</option>';
  state.clients.forEach((name) => {
    sel.appendChild(new Option(name, name));
  });
  if (state.clients.includes(current)) {
    sel.value = current;
  }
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
}

function syncFormFromRecord() {
  const r = state.record;
  el('fieldDate').value = r.date || getTodayIsoDate();
  el('fieldCounselor').value = r.counselor || '';
  el('fieldClientInput').value = r.client || '';
  el('fieldClientSelect').value = state.clients.includes(r.client) ? r.client : '';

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
  const timeParts = /^(\d{2}:\d{2})\s*~\s*(\d{2}:\d{2})$/.exec((r.time || '').trim());
  if (timeParts) {
    el('fieldTimeStart').value = timeParts[1];
    el('fieldTimeEnd').value = timeParts[2];
    const slotMatch = `${timeParts[1]}~${timeParts[2]}`;
    el('fieldTimeSlotPreset').value = Array.from(el('fieldTimeSlotPreset').options).some(
      (o) => o.value === slotMatch
    )
      ? slotMatch
      : '';
  }

  el('fieldTopic').value = r.topic || '';
  el('fieldContent').value = r.content || '';
  el('fieldResult').value = r.result || '';
  el('fieldNotes').value = r.notes || '';
  el('rawTranscriptInput').value = r.rawSourceText || '';
  el('loadedSourceName').textContent = r.sourceFileName || '불러온 파일 없음';

  renderSheetPreview();
}

function markDirty() {
  state.isDirty = true;
  setSaveState('수정됨 (저장 필요)');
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

async function handleLocalSourceFile(file) {
  if (!file) return;
  const lower = file.name.toLowerCase();
  const isAudio =
    file.type.startsWith('audio/') ||
    AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext));

  if (isAudio) {
    setLoadedAudio(file, file.name);
    showToast('녹음 파일을 불러왔습니다. [음성 → 텍스트 변환]을 눌러 주세요.', 'success');
    return;
  }

  const text = await file.text();
  clearLoadedAudio();
  state.record.sourceFileName = file.name;
  state.record.rawSourceText = text;
  el('loadedSourceName').textContent = file.name;
  el('rawTranscriptInput').value = text;
  markDirty();
  showToast('텍스트 파일을 불러왔습니다. [일지 자동 완성]을 눌러 주세요.', 'success');
}

async function startMicRecording() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    showToast('이 브라우저는 마이크 녹음을 지원하지 않습니다.', 'error');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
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
  el('btnStartRecord').disabled = false;
  el('btnStopRecord').disabled = true;
}

async function runAudioTranscription() {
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

    if (!transcript) {
      showToast('음성에서 인식된 한국어 텍스트가 없습니다. 녹음 음량을 확인해 주세요.', 'error');
      return;
    }

    state.record.rawSourceText = transcript;
    el('rawTranscriptInput').value = transcript;
    markDirty();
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
  const rawInput = el('rawTranscriptInput').value;
  if (!rawInput.trim()) {
    showToast('먼저 녹음을 변환하거나 정리된 상담 텍스트를 불러와 주세요.', 'error');
    return;
  }

  const shouldMask = el('chkMaskPii').checked;
  const preparedText = shouldMask ? maskSensitiveInfo(rawInput) : rawInput;
  if (shouldMask && preparedText !== rawInput) {
    el('rawTranscriptInput').value = preparedText;
  }
  state.record.rawSourceText = preparedText;

  const engine = el('analyzerEngineSelect').value;
  const btn = el('btnAutoFillJournal');
  const statusEl = el('analyzeStatusText');
  btn.disabled = true;
  statusEl.textContent = '외부 전송 없이 로컬에서 상담일지 항목을 정리하는 중...';

  const contextMeta = {
    method: getEffectiveMethod(),
    type: getEffectiveType(),
    time: state.record.time,
  };

  try {
    const result =
      engine === 'ollama'
        ? await analyzeWithLocalOllama(
            preparedText,
            contextMeta,
            state.settings.ollamaUrl,
            state.settings.ollamaModel
          )
        : analyzeLocallyBuiltIn(preparedText, contextMeta);

    state.record.topic = result.topic;
    state.record.content = result.content;
    state.record.result = result.result;
    state.record.notes = result.notes;

    if (result.suggestedMeta?.timeRange && !el('fieldTimeDisplay').value.trim()) {
      state.record.time = result.suggestedMeta.timeRange;
    }

    syncFormFromRecord();
    markDirty();
    statusEl.textContent = '일지 자동 완성이 완료되었습니다. 우측 양식과 항목을 확인 후 필요 시 수정하세요.';
    showToast('상담일지가 자동으로 완성되었습니다.', 'success');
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
      const msg = '먼저 [초기 연동 설정]에서 Google OAuth Client ID를 입력해 주세요.';
      if (fromGate) {
        showLoginGate(msg);
      } else {
        showToast(msg, 'error');
      }
      openSettingsModal();
      return false;
    }

    const res = await authenticateDrive(state.settings.googleClientId, {
      prompt: 'select_account',
      allowedDomain: ALLOWED_EMAIL_DOMAIN,
    });
    state.driveEmail = res.email;
    updateDriveAuthUi();
    showAppShell();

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
        const merged = await syncClientsWithDrive(state.clients, syncFolder);
        state.clients = mergeClients(merged);
        renderClientSelect();
      } catch {
        // 동기화 실패는 치명적이지 않으므로 무시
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
      : '접근 가능한 전체 드라이브';
    el('btnDriveParentFolder').classList.add('hidden');
  }

  try {
    const files = await listDriveFiles({
      folderId,
      filter: state.driveFilter,
      queryText: el('driveSearchInput').value,
      includeFolders: true,
    });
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
    listEl.innerHTML = `<p class="empty-state">조회 오류: ${err.message}</p>`;
  }
}

async function loadSelectedDriveFile(file, buttonEl) {
  const originalText = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = '다운로드 중...';

  try {
    const downloaded = await downloadDriveFile(file);
    el('driveBrowserModal').close();

    if (downloaded.kind === 'audio') {
      setLoadedAudio(downloaded.blob, downloaded.fileName);
      showToast(`드라이브에서 녹음 파일(${downloaded.fileName})을 불러왔습니다. [음성 → 텍스트 변환]을 눌러 주세요.`, 'success');
    } else if (downloaded.kind === 'log') {
      clearLoadedAudio();
      state.record = {
        ...createEmptyRecord(),
        ...downloaded.json,
        driveFileId: file.id,
        driveFolderId: file.parents?.[0] || downloaded.json?.driveFolderId || '',
      };
      syncFormFromRecord();
      setSaveState('드라이브 일지 불러옴');
      showToast(`저장된 상담일지(${downloaded.fileName})를 불러왔습니다.`, 'success');
    } else {
      clearLoadedAudio();
      state.record.sourceFileName = downloaded.fileName;
      state.record.rawSourceText = downloaded.text;
      el('loadedSourceName').textContent = downloaded.fileName;
      el('rawTranscriptInput').value = downloaded.text;
      markDirty();
      showToast(`드라이브에서 텍스트 파일(${downloaded.fileName})을 불러왔습니다. [일지 자동 완성]을 눌러 주세요.`, 'success');
    }
  } catch (err) {
    showToast(`파일 불러오기 실패: ${err.message}`, 'error');
  } finally {
    buttonEl.disabled = false;
    buttonEl.textContent = originalText;
  }
}

async function handleSaveLocal() {
  if (state.record.counselor.trim()) {
    state.counselors = saveCounselorHistory(state.record.counselor);
    renderCounselorHistory();
  }
  if (state.record.client.trim()) {
    state.clients = saveClientPreset(state.record.client);
    renderClientSelect();
  }
  const saved = await saveLogRecord(state.record);
  state.record = saved;
  state.isDirty = false;
  setSaveState('로컬 저장 완료');
  showToast('내 기기 브라우저에 일지를 저장했습니다.', 'success');
}

async function handleSaveToDrive() {
  try {
    const ok = await ensureDriveAuth();
    if (!ok) return;

    await ensureDefaultFolderResolved();
    const saveFolder = getActiveSaveFolderId();
    if (!saveFolder) {
      throw new Error(
        "저장할 폴더(공유드라이브 > Google 프로그램 > 상담일지)를 찾지 못했습니다. [설정 / 보안]에서 폴더 URL을 확인해 주세요."
      );
    }

    await handleSaveLocal();
    const savedDrive = await saveCounselingLogToDrive(state.record, saveFolder);
    state.record.driveFileId = savedDrive.fileId;
    state.record.driveFolderId = savedDrive.folderId;
    await saveLogRecord(state.record);

    if (saveFolder && state.clients.length > 0) {
      await syncClientsWithDrive(state.clients, saveFolder).catch(() => {});
    }

    state.isDirty = false;
    setSaveState('드라이브 워드 저장 완료');
    const folderLabel =
      state.resolvedDefaultFolder && saveFolder === state.resolvedDefaultFolder.id
        ? state.resolvedDefaultFolder.pathLabel
        : '지정 폴더';
    showToast(`${folderLabel}에 워드 파일(${savedDrive.fileName})로 저장되었습니다.`, 'success');
  } catch (err) {
    showToast(`드라이브 저장 실패: ${err.message}`, 'error');
  }
}

// =====================================================
// 로컬 일지 목록 & 암호화 백업
// =====================================================
async function openSavedLogsModal() {
  const listEl = el('localLogList');
  listEl.innerHTML = '<p class="empty-state">목록 불러오는 중...</p>';
  el('savedLogsModal').showModal();

  const items = await listLogRecords();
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
    title.textContent = `${item.date || '날짜미상'} · ${item.client || '대상자 미입력'} (${item.method || ''}/${item.type || ''})`;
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
      clearLoadedAudio();
      state.record = { ...createEmptyRecord(), ...item };
      syncFormFromRecord();
      setSaveState('로컬 기록 불러옴');
      el('savedLogsModal').close();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger btn-sm';
    delBtn.textContent = '삭제';
    delBtn.addEventListener('click', async () => {
      await deleteLogRecord(item.id);
      openSavedLogsModal();
    });

    actions.append(loadBtn, delBtn);
    row.append(meta, actions);
    listEl.appendChild(row);
  });
}

async function handleExportEncryptedBackup() {
  const password = window.prompt('백업 파일을 잠글 비밀번호를 입력하세요 (최소 4자):');
  if (!password || password.length < 4) {
    showToast('비밀번호는 4자 이상 입력해야 합니다.', 'error');
    return;
  }
  const logs = await listLogRecords();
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
    const decrypted = await decryptBackupPayload(parsed, password);
    for (const log of decrypted.logs || []) {
      await saveLogRecord(log);
    }
    if (Array.isArray(decrypted.clients)) {
      state.clients = mergeClients(decrypted.clients);
      renderClientSelect();
    }
    showToast(`${(decrypted.logs || []).length}건의 상담일지를 복원했습니다.`, 'success');
    openSavedLogsModal();
  } catch (err) {
    showToast(`복원 실패 (비밀번호 또는 파일 확인): ${err.message}`, 'error');
  }
}

// =====================================================
// 설정 모달 & 이벤트 바인딩
// =====================================================
function openSettingsModal() {
  const s = state.settings;
  el('settingClientId').value = s.googleClientId || '';
  el('settingDefaultFolderPath').value = s.defaultFolderPath || DEFAULT_SHARED_FOLDER_PATH.join('/');
  el('settingSourceFolderId').value = s.sourceFolderId || '';
  el('settingSaveFolderId').value = s.saveFolderId || '';
  el('settingLocalWhisperUrl').value = s.localWhisperUrl || '';
  el('settingOllamaUrl').value = s.ollamaUrl || '';
  el('settingOllamaModel').value = s.ollamaModel || '';
  el('settingSharedPcMode').checked = Boolean(s.sharedPcMode);
  el('settingsModal').showModal();
}

function saveSettingsFromModal() {
  state.settings = {
    googleClientId: el('settingClientId').value.trim(),
    defaultFolderPath:
      el('settingDefaultFolderPath').value.trim() || DEFAULT_SHARED_FOLDER_PATH.join('/'),
    sourceFolderId: el('settingSourceFolderId').value.trim(),
    saveFolderId: el('settingSaveFolderId').value.trim(),
    localWhisperUrl: el('settingLocalWhisperUrl').value.trim() || 'http://127.0.0.1:8000/transcribe',
    ollamaUrl: el('settingOllamaUrl').value.trim() || 'http://127.0.0.1:11434',
    ollamaModel: el('settingOllamaModel').value.trim() || 'qwen2.5:7b',
    sharedPcMode: el('settingSharedPcMode').checked,
  };
  state.resolvedDefaultFolder = null;
  saveSettings(state.settings);
  el('settingsModal').close();
  showToast('설정이 저장되었습니다.', 'success');
}

function bindTimeInputs() {
  const startSel = el('fieldTimeStart');
  const endSel = el('fieldTimeEnd');
  const presetSel = el('fieldTimeSlotPreset');
  const displayInput = el('fieldTimeDisplay');

  const updateFromPair = () => {
    if (startSel.value && endSel.value) {
      const range = `${startSel.value}~${endSel.value}`;
      state.record.time = range;
      displayInput.value = range;
      renderSheetPreview();
      markDirty();
    }
  };

  startSel.addEventListener('change', () => {
    const startIdx = startSel.selectedIndex;
    if (startIdx > 0 && (endSel.selectedIndex <= startIdx)) {
      const nextIdx = Math.min(endSel.options.length - 1, startIdx + 1);
      endSel.selectedIndex = nextIdx;
    }
    updateFromPair();
  });

  endSel.addEventListener('change', updateFromPair);

  presetSel.addEventListener('change', () => {
    if (!presetSel.value) return;
    const [s, e] = presetSel.value.split('~');
    startSel.value = s;
    endSel.value = e;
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

function bindEvents() {
  // 모달 닫기 공통
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      el(btn.dataset.closeModal)?.close();
    });
  });

  el('btnOpenPreLoginSettings').addEventListener('click', openSettingsModal);
  el('btnOpenPreLoginGuide').addEventListener('click', () => el('guideModal').showModal());
  el('btnStaffLogin').addEventListener('click', () => handleStaffLogin({ fromGate: true }));

  el('btnOpenSettings').addEventListener('click', openSettingsModal);
  el('btnSaveSettings').addEventListener('click', saveSettingsFromModal);
  el('btnOpenGuide').addEventListener('click', () => el('guideModal').showModal());

  el('btnWipeLocalData').addEventListener('click', async () => {
    if (!window.confirm('이 브라우저에 저장된 상담일지와 대상자 목록을 모두 영구 삭제할까요? (구글 드라이브 파일은 유지됩니다)')) {
      return;
    }
    await wipeAllLocalSensitiveData();
    state.clients = [];
    state.counselors = [];
    state.record = createEmptyRecord();
    renderClientSelect();
    renderCounselorHistory();
    syncFormFromRecord();
    setSaveState('로컬 데이터 삭제됨');
    showToast('브라우저의 로컬 상담 데이터를 모두 삭제했습니다.', 'success');
  });

  // 구글 드라이브 연결 / 로그아웃
  el('btnDriveAuth').addEventListener('click', async () => {
    if (isDriveAuthenticated()) {
      clearDriveAuth();
      state.driveEmail = '';
      state.resolvedDefaultFolder = null;
      state.driveNavStack = [];
      updateDriveAuthUi();
      showLoginGate();
      showToast('로그아웃되어 화면이 잠겼습니다.');
      return;
    }
    await handleStaffLogin({ fromGate: false });
  });

  // 시설 드라이브 불러오기 모달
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
  el('driveSearchInput').addEventListener('input', refreshDriveFilesList);

  document.querySelectorAll('[data-drive-filter]').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('[data-drive-filter]').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      state.driveFilter = tab.dataset.driveFilter;
      state.driveNavStack = [];
      refreshDriveFilesList();
    });
  });

  // PC 파일 & 녹음
  el('localSourceInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await handleLocalSourceFile(file);
    e.target.value = '';
  });

  el('btnStartRecord').addEventListener('click', startMicRecording);
  el('btnStopRecord').addEventListener('click', stopMicRecording);
  el('btnTranscribeAudio').addEventListener('click', runAudioTranscription);
  el('btnAutoFillJournal').addEventListener('click', runAutoFillJournal);

  // 기본정보 및 본문 바인딩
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
    if (e.target.value) {
      state.record.client = e.target.value;
      el('fieldClientInput').value = e.target.value;
      renderSheetPreview();
      markDirty();
    }
  });

  el('fieldClientInput').addEventListener('input', (e) => {
    state.record.client = e.target.value;
    if (!state.clients.includes(e.target.value)) {
      el('fieldClientSelect').value = '';
    }
    renderSheetPreview();
    markDirty();
  });

  el('btnSaveClientPreset').addEventListener('click', () => {
    const name = el('fieldClientInput').value.trim();
    if (!name) {
      showToast('목록에 저장할 대상자 성명(또는 코드)을 입력하세요.', 'error');
      return;
    }
    state.clients = saveClientPreset(name);
    renderClientSelect();
    el('fieldClientSelect').value = name;
    showToast(`대상자 목록에 '${name}'을(를) 추가했습니다.`, 'success');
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
      markDirty();
    });
  });

  // 새 일지 / 목록 / 저장 / 출력
  el('btnNewLog').addEventListener('click', () => {
    if (state.isDirty && !window.confirm('현재 작성 중인 내용을 비우고 새 상담일지를 시작할까요?')) {
      return;
    }
    clearLoadedAudio();
    const keepCounselor = state.record.counselor;
    state.record = createEmptyRecord();
    state.record.counselor = keepCounselor;
    state.isDirty = false;
    syncFormFromRecord();
    setSaveState('새 일지');
  });

  el('btnOpenSavedLogs').addEventListener('click', openSavedLogsModal);
  el('btnSaveLocal').addEventListener('click', handleSaveLocal);
  el('btnSaveToDrive').addEventListener('click', handleSaveToDrive);
  el('btnDownloadWord').addEventListener('click', () => downloadWordDocument(state.record));
  el('btnPrintPdf').addEventListener('click', () => window.print());

  el('btnExportEncryptedBackup').addEventListener('click', handleExportEncryptedBackup);
  el('importBackupInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await handleImportEncryptedBackup(file);
    e.target.value = '';
  });

  window.addEventListener('beforeunload', (e) => {
    if (state.settings.sharedPcMode && state.isDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

function init() {
  populateTimeSelectors();
  renderClientSelect();
  renderCounselorHistory();
  updateDriveAuthUi();
  bindEvents();
  syncFormFromRecord();
  setSaveState('새 일지');
  showLoginGate();
}

init();
