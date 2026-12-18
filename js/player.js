// 循环播放: sentences read one after another, round and round, to listen to
// while doing something else. Inside the APK a native foreground service does
// the reading (native/android/PlaylistService.java), so it goes on with the
// screen off or in another app. On the web the page reads them itself and
// keeps the screen awake while it does.
import { isNative, nativeApi } from './platform.js';
import * as speech from './speech.js';

const KEY = 'jps.player.v1'; // the list being played, to pick it up again if the page reloads
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The pause after each reading: at least gapMs, or the reading's own length × factor.
export const GAPS = {
  short: { label: '1 秒', gapMs: 1000, factor: 0 },
  long: { label: '3 秒', gapMs: 3000, factor: 0 },
  shadow: { label: '够跟读一遍', gapMs: 1200, factor: null }, // null: the 跟读 pause setting
};

// 列表循环 goes round the list, 单曲循环 repeats one sentence (⏮ ⏭ still move on),
// 随机播放 goes round the list in a shuffled order.
export const MODES = { list: '列表循环', one: '单曲循环', shuffle: '随机播放' };
export const MODE_ORDER = ['list', 'one', 'shuffle'];

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// The playing order: as listed, or shuffled with firstId (if given) first.
function orderFor(base, mode, firstId) {
  if (mode !== 'shuffle') return base;
  const first = base.find((x) => x.id === firstId);
  const rest = shuffle(base.filter((x) => x !== first));
  return first ? [first, ...rest] : rest;
}

const newSession = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// One step per reading. items: [{ id, ja, zh }] in playing order.
// rep: which reading of the Japanese (0, 1, …), or -1 for the Chinese meaning.
export function buildSteps(items, { repeat = 1, gap = 'short', zh = false, rate = 1, gapFactor = 1.3 } = {}) {
  const g = GAPS[gap] || GAPS.short;
  const steps = [];
  items.forEach((s, k) => {
    if (zh && s.zh) steps.push({ k, rep: -1, lang: 'zh-CN', text: s.zh, rate: Math.max(1, rate), gapMs: 500, gapFactor: 0 });
    for (let rep = 0; rep < repeat; rep++) {
      steps.push({ k, rep, lang: 'ja-JP', text: s.ja, rate, gapMs: g.gapMs, gapFactor: g.factor ?? gapFactor });
    }
  });
  return steps;
}

// p: { title, meta, base, items, opts, mode, steps, step, status: 'playing' | 'paused', note, session, stale },
// null when stopped. base: the sentences as listed; items: in playing order; meta: what the page needs
// to find the list again; stale (APK): changed while paused, so it is sent again on resume.
let p = null;
const subs = new Set();
export const onChange = (f) => subs.add(f);
export const current = () => p;
const emit = () => subs.forEach((f) => f(p));

// The sentence being read: { item, step }.
export function now() {
  if (!p) return null;
  const step = p.steps[p.step];
  return { item: p.items[step.k], step };
}

function save() {
  try {
    if (p && isNative) {
      const { title, meta, base, items, opts, mode, steps, session } = p;
      localStorage.setItem(KEY, JSON.stringify({ title, meta, base, items, opts, mode, steps, session }));
    }
    else localStorage.removeItem(KEY);
  } catch { /* storage full or blocked */ }
}

const stepLabel = (s) => `${s.k + 1} / ${p.items.length}${s.rep < 0 ? ' · 中文' : s.rep > 0 ? ` · 第 ${s.rep + 1} 遍` : ''}`;

// ----- inside the APK

let bridge = null;
const nat = async () => bridge || (bridge = await nativeApi());

async function nativeStart() {
  const n = await nat();
  p.session = newSession();
  p.stale = false;
  save();
  await n.playlistStart({
    title: p.title,
    session: p.session,
    mode: p.mode,
    from: p.step,
    steps: p.steps.map((s) => ({
      text: speech.forSpeech(s.text),
      lang: s.lang,
      rate: s.rate,
      gapMs: s.gapMs,
      gapFactor: s.gapFactor,
      k: s.k,
      label: stepLabel(s),
      detail: `${speech.forSpeech(p.items[s.k].ja)}\n${p.items[s.k].zh || ''}`.trim(),
    })),
  });
}

// What the service reports: { status: 'playing' | 'paused' | 'stopped', step, session, note }.
function fromService(e) {
  if (!e) return;
  if (!p && e.status !== 'stopped') {
    // The page was reloaded while the service kept on reading.
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (saved?.steps?.length && saved.session === e.session) p = { ...saved, step: 0, status: e.status, note: '' };
    } catch { /* nothing saved */ }
    if (!p) return;
  }
  if (!p || (e.session && e.session !== p.session)) return; // about a list that was replaced
  if (e.status === 'stopped') {
    p = null;
    save();
    emit();
    return;
  }
  if (Number.isInteger(e.step) && e.step >= 0 && e.step < p.steps.length) p.step = e.step;
  p.status = e.status;
  if (e.note) p.note = e.note;
  emit();
}

if (isNative) {
  nativeApi().then(async (n) => {
    bridge = n;
    n.onPlaylist(fromService);
    try {
      const st = await n.playlistStatus();
      if (st.status === 'stopped') save();
      else fromService(st);
    } catch { /* older build without the service */ }
  });
}

// ----- on the web

let token = 0;
let lock = null;

async function keepAwake(on) {
  if (isNative || typeof navigator === 'undefined' || !navigator.wakeLock) return;
  try {
    if (on && !lock && document.visibilityState === 'visible') {
      const l = await navigator.wakeLock.request('screen');
      l.addEventListener('release', () => { if (lock === l) lock = null; });
      lock = l;
      if (p?.status !== 'playing') keepAwake(false); // paused while the request was out
    } else if (!on && lock) {
      const l = lock;
      lock = null;
      await l.release();
    }
  } catch {
    lock = null;
  }
}

if (!isNative && typeof document !== 'undefined') {
  // The screen lock is dropped whenever the page is hidden; take it again on return.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && p?.status === 'playing') keepAwake(true);
  });
}

function stopWeb() {
  token++;
  speech.stop();
  keepAwake(false);
}

async function runWeb() {
  const my = ++token;
  keepAwake(true);
  let fails = 0;
  while (p && my === token && p.status === 'playing') {
    const s = p.steps[p.step];
    emit();
    const t0 = performance.now();
    let ok = false;
    try {
      ok = await speech.speak(s.text, { rate: s.rate, lang: s.lang, voiceURI: p.voiceURI });
    } catch (e) {
      console.error(e);
    }
    if (!p || my !== token) return;
    if (ok === null) {
      await sleep(300); // cut off by something else: read it again
      continue;
    }
    if (ok === false) {
      if (++fails >= 3) {
        p.status = 'paused';
        p.note = '没有读出声音。去「导入·设置」看看日语声音，或者调大音量。';
        keepAwake(false);
        emit();
        return;
      }
    } else fails = 0;
    await sleep(Math.max(s.gapMs, (performance.now() - t0) * s.gapFactor));
    if (!p || my !== token) return;
    p.step = nextStep();
  }
}

// After a reading: the next one, or back to the start of the sentence for 单曲循环.
function nextStep() {
  const k = p.steps[p.step].k;
  const n = p.step + 1;
  if (p.mode === 'one' && (n >= p.steps.length || p.steps[n].k !== k)) return p.steps.findIndex((x) => x.k === k);
  return n % p.steps.length;
}

const firstStepOf = (k) => Math.max(0, p.steps.findIndex((x) => x.k === k));

// (Re)starts the reading at p.step.
function go() {
  p.status = 'playing';
  p.note = '';
  emit();
  if (!isNative) {
    runWeb();
    return;
  }
  const mine = p;
  nativeStart().catch((e) => {
    if (p !== mine) return;
    p.status = 'paused';
    p.note = `没放起来：${e?.message || e}`;
    emit();
  });
}

// ----- controls

// Starts reading items (in their listed order, or shuffled), from sentence fromId if given.
// opts: see buildSteps, plus voiceURI. meta: anything the page wants back (which list it was).
export function start({ title, meta = null, items, opts = {}, mode = 'list', fromId = null }) {
  const base = items.map(({ id, ja, zh }) => ({ id, ja, zh }));
  if (!base.length) return false;
  if (!isNative) stopWeb();
  const order = orderFor(base, mode, fromId);
  const steps = buildSteps(order, opts);
  p = { title, meta, base, items: order, opts, mode, steps, step: 0, status: 'playing', note: '', session: '', stale: false };
  p.step = firstStepOf(Math.max(0, order.findIndex((x) => x.id === fromId)));
  save();
  go();
  return true;
}

// New settings (每句读几遍, the pause, 中文) or a new order: rebuilt around the sentence being read.
function rebuild() {
  const id = now().item.id;
  p.items = orderFor(p.base, p.mode, id);
  p.steps = buildSteps(p.items, p.opts);
  p.step = firstStepOf(Math.max(0, p.items.findIndex((x) => x.id === id)));
  if (p.status === 'playing') {
    if (!isNative) stopWeb();
    go();
  } else {
    p.stale = isNative;
    save();
    emit();
  }
}

export function setOpts(opts) {
  if (!p) return;
  p.opts = { ...p.opts, ...opts };
  rebuild();
}

export function setMode(mode) {
  if (!p || p.mode === mode || !MODES[mode]) return;
  const reorder = mode === 'shuffle' || p.mode === 'shuffle';
  p.mode = mode;
  if (reorder) {
    rebuild();
    return;
  }
  save();
  emit();
  if (isNative) nat().then((n) => n.playlistCommand('mode', null, mode));
}

export function pause() {
  if (!p || p.status !== 'playing') return false;
  p.status = 'paused';
  if (isNative) nat().then((n) => n.playlistCommand('pause'));
  else stopWeb();
  emit();
  return true;
}

export function resume() {
  if (!p || p.status === 'playing') return;
  if (!isNative || p.stale) {
    go();
    return;
  }
  p.status = 'playing';
  p.note = '';
  emit();
  nat().then((n) => n.playlistCommand('resume'));
}

// Jumps d sentences ahead (or back), round the list, and reads from there.
export function skip(d) {
  if (!p) return;
  const n = p.items.length;
  const k = (((p.steps[p.step].k + d) % n) + n) % n;
  p.step = firstStepOf(k);
  if (!isNative || p.stale) {
    go();
    return;
  }
  p.status = 'playing';
  p.note = '';
  emit();
  const step = p.step;
  nat().then((b) => b.playlistCommand('seek', step));
}

export function stop() {
  if (!p) return;
  if (isNative) nat().then((n) => n.playlistCommand('stop'));
  else stopWeb();
  p = null;
  save();
  emit();
}
