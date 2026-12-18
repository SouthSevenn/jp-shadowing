// Records the learner reading a sentence aloud and plays it back.
// Only the most recent recording is kept, in memory.

let stream = null;
let rec = null;
let chunks = [];
let stopped = null; // resolves with the new recording when the running one stops
let last = null; // { id, url, ms }
let player = null;
let autoStop = null;

export const recSupported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

const MIC_ERRORS = {
  NotAllowedError: '没有麦克风权限。App：手机设置 → 应用 → 千句跟读 → 权限 → 麦克风，选「允许」。网页：点地址栏左边的图标，允许麦克风。',
  SecurityError: '要用 https 打开网页才能录音。',
  NotFoundError: '没找到麦克风。',
  NotReadableError: '麦克风正被别的 App 占用，关掉它再试。',
};

export const isRecording = () => !!rec;
export const lastRecording = () => last;

function release() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

// Starts recording for sentence `id`. Throws with a message the user can act on.
export async function start(id, { maxMs = 30000, onAutoStop } = {}) {
  if (rec) return;
  stopPlayback();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    throw new Error(MIC_ERRORS[e?.name] || `打不开麦克风：${e?.message || e}`);
  }
  const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported?.(t));
  const r = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  rec = r;
  chunks = [];
  const t0 = performance.now();
  r.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  stopped = new Promise((resolve) => {
    r.onstop = () => {
      clearTimeout(autoStop);
      release();
      rec = null;
      const blob = new Blob(chunks, { type: r.mimeType || mimeType || 'audio/webm' });
      chunks = [];
      if (!blob.size) return resolve(null);
      if (last) URL.revokeObjectURL(last.url);
      last = { id, url: URL.createObjectURL(blob), ms: performance.now() - t0 };
      resolve(last);
    };
  });
  r.start();
  autoStop = setTimeout(() => stop().then((x) => onAutoStop?.(x)), maxMs);
}

// Stops the running recording; resolves with it (or null if nothing was recorded).
export function stop() {
  if (!rec) return Promise.resolve(null);
  if (rec.state !== 'inactive') rec.stop();
  return stopped;
}

// Resolves true when played to the end, false on error, null when stopped.
export function play(r = last) {
  stopPlayback();
  if (!r) return Promise.resolve(false);
  return new Promise((resolve) => {
    const a = new Audio(r.url);
    player = a;
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      if (player === a) player = null;
      resolve(v);
    };
    a.onended = () => done(true);
    a.onerror = () => done(false);
    a.onpause = () => { if (!a.ended) done(null); };
    a.play().catch(() => done(false));
  });
}

export function stopPlayback() {
  const a = player;
  player = null;
  if (a) a.pause();
}

export const isPlaying = () => !!player;
