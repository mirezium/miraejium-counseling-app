/**
 * 외부 서버 전송 없는 로컬 음성 -> 텍스트 변환 모듈
 * 1) 브라우저 온디바이스 Whisper (Transformers.js WebGPU / WASM)
 * 2) 내 PC 로컬 Whisper 서버 (http://127.0.0.1:8000/transcribe 등 localhost 전용)
 */

let whisperPipelinePromise = null;

/**
 * 오디오 Blob을 16kHz Mono Float32Array로 디코딩 (브라우저 내장 Web Audio API)
 */
async function decodeAudioTo16kMono(audioBlob) {
  const arrayBuffer = await audioBlob.arrayBuffer();
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('이 브라우저는 오디오 디코딩(Web Audio API)을 지원하지 않습니다.');
  }

  const tempCtx = new AudioCtx();
  let decoded;
  try {
    decoded = await tempCtx.decodeAudioData(arrayBuffer);
  } finally {
    await tempCtx.close().catch(() => {});
  }

  const targetSampleRate = 16000;
  const targetLength = Math.max(1, Math.ceil(decoded.duration * targetSampleRate));
  const offlineCtx = new OfflineAudioContext(1, targetLength, targetSampleRate);
  const source = offlineCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(offlineCtx.destination);
  source.start(0);

  const rendered = await offlineCtx.startRendering();
  return rendered.getChannelData(0);
}

async function getBrowserWhisperPipeline(onProgress) {
  if (!whisperPipelinePromise) {
    whisperPipelinePromise = (async () => {
      onProgress?.(5, '로컬 음성인식 엔진(Transformers.js) 불러오는 중...');
      const { pipeline, env } = await import(
        'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.4.0'
      );

      env.allowLocalModels = false;
      env.useBrowserCache = true;

      const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
      const device = hasWebGpu ? 'webgpu' : 'wasm';
      const dtype = hasWebGpu ? 'fp32' : 'q8';

      onProgress?.(12, `한국어 Whisper 모델 준비 중 (${device.toUpperCase()})...`);

      const transcriber = await pipeline(
        'automatic-speech-recognition',
        'Xenova/whisper-base',
        {
          device,
          dtype,
          progress_callback: (info) => {
            if (info?.status === 'progress' && typeof info.progress === 'number') {
              const pct = Math.min(85, 12 + Math.round(info.progress * 0.7));
              onProgress?.(pct, `로컬 모델 다운로드/캐시 중 (${Math.round(info.progress)}%)...`);
            }
          },
        }
      );

      return transcriber;
    })().catch((err) => {
      whisperPipelinePromise = null;
      throw err;
    });
  }
  return whisperPipelinePromise;
}

/**
 * 브라우저 내부에서 오디오 파일 변환 (사용자 음성은 외부로 전송되지 않음)
 */
export async function transcribeWithBrowserWhisper(audioBlob, onProgress) {
  onProgress?.(2, '오디오 파일 디코딩 중...');
  const audioData = await decodeAudioTo16kMono(audioBlob);

  const transcriber = await getBrowserWhisperPipeline(onProgress);
  onProgress?.(88, '음성을 한국어 텍스트로 변환하는 중 (기기 내부 처리)...');

  const result = await transcriber(audioData, {
    language: 'korean',
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
    return_timestamps: false,
  });

  onProgress?.(100, '변환 완료 (외부 전송 0건)');
  return (result?.text || '').trim();
}

/**
 * 사용자가 직접 실행한 내 PC 로컬 Whisper 서버(localhost/127.0.0.1)로만 요청
 */
function assertLocalhostUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('로컬 Whisper 서버 주소 형식이 올바르지 않습니다.');
  }
  const allowedHosts = ['localhost', '127.0.0.1', '[::1]'];
  if (!allowedHosts.includes(parsed.hostname)) {
    throw new Error('개인정보 보호를 위해 로컬 Whisper 서버는 localhost 또는 127.0.0.1 주소만 허용됩니다.');
  }
  return parsed.toString();
}

export async function transcribeWithLocalServer(audioBlob, fileName, serverUrl, onProgress) {
  const safeUrl = assertLocalhostUrl(serverUrl);
  onProgress?.(25, '내 PC 로컬 Whisper 서버로 전달 중...');

  const formData = new FormData();
  formData.append('file', audioBlob, fileName || 'recording.webm');
  formData.append('language', 'ko');

  const resp = await fetch(safeUrl, {
    method: 'POST',
    body: formData,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`로컬 Whisper 서버 오류 (${resp.status}): ${errText || resp.statusText}`);
  }

  onProgress?.(90, '변환 결과 정리 중...');
  const data = await resp.json();
  const text = (data.text || data.transcript || '').trim();
  onProgress?.(100, '변환 완료');
  return text;
}
