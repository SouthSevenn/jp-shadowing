// Text-to-speech and speech recognition through the browser's Web Speech API.

const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
let voices = [];
const listeners = new Set();

function refreshVoices() {
  voices = synth ? synth.getVoices() : [];
  listeners.forEach((f) => f());
}
if (synth) {
  refreshVoices();
  if (synth.addEventListener) synth.addEventListener('voiceschanged', refreshVoices);
  else synth.onvoiceschanged = refreshVoices;
}

export const ttsSupported = !!synth;
export const onVoices = (f) => listeners.add(f);
export const japaneseVoices = () => voices.filter((v) => /^ja([-_]|$)/i.test(v.lang));

// 〇〇 marks a slot to fill in; it is read the way Japanese speakers read it.
const forSpeech = (text) => String(text).replace(/〇〇/g, 'まるまる').replace(/\*\*/g, '');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Resolves true when finished, false on error, null when interrupted.
export async function speak(text, { rate = 1, voiceURI = '' } = {}) {
  if (!synth) return false;
  if (synth.speaking || synth.pending) {
    synth.cancel();
    await wait(60); // Chrome may drop an utterance queued right after cancel()
  }
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(forSpeech(text));
    u.lang = 'ja-JP';
    u.rate = rate;
    const voice = (voiceURI && voices.find((v) => v.voiceURI === voiceURI)) || japaneseVoices()[0];
    if (voice) u.voice = voice;
    let settled = false;
    let started = false;
    const t0 = performance.now();
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => finish(started), 15000 + text.length * 500);
    u.onstart = () => { started = true; };
    // Some engines report "end" at once without making a sound; count that as a failure.
    u.onend = () => finish(started || performance.now() - t0 > 300);
    u.onerror = (e) => finish(e.error === 'interrupted' || e.error === 'canceled' ? null : false);
    synth.speak(u);
  });
}

export const stop = () => { if (synth) synth.cancel(); };

const Recognition = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : undefined;
export const srSupported = !!Recognition;

const SR_ERRORS = {
  'not-allowed': '没有麦克风权限，在浏览器设置里允许使用麦克风。',
  'service-not-allowed': '这个浏览器不允许语音识别。',
  'audio-capture': '找不到麦克风。',
  'no-speech': '没听到声音，再说一次试试。',
  network: '语音识别要联网。',
};

export function listen() {
  return new Promise((resolve, reject) => {
    const rec = new Recognition();
    rec.lang = 'ja-JP';
    rec.interimResults = false;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let text = '';
    rec.onresult = (e) => { text = Array.from(e.results).map((r) => r[0].transcript).join(''); };
    rec.onerror = (e) => reject(new Error(SR_ERRORS[e.error] || `语音识别出错：${e.error}`));
    rec.onend = () => resolve(text);
    try { rec.start(); } catch (e) { reject(e); }
  });
}

// Punctuation, spaces and 〇〇 are ignored, and katakana counts as hiragana.
export function normalize(s) {
  return String(s)
    .replace(/〇〇/g, '')
    .replace(/[\s、。，,.．!?！？「」『』（）()[\]…‥・〜~\-—―"'“”:：;；]/g, '')
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

// 0–100: how much of the two strings lines up (longest common subsequence).
export function similarity(a, b) {
  const A = [...normalize(a)];
  const B = [...normalize(b)];
  if (!A.length || !B.length) return 0;
  let prev = new Array(B.length + 1).fill(0);
  for (let i = 1; i <= A.length; i++) {
    const cur = new Array(B.length + 1).fill(0);
    for (let j = 1; j <= B.length; j++) {
      cur[j] = A[i - 1] === B[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return Math.round((2 * prev[B.length] / (A.length + B.length)) * 100);
}
