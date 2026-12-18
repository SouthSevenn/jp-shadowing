// Text-to-speech and speech recognition: the browser's Web Speech API on the
// web, the phone's own engines (through native.js) inside the APK.
import { isNative, nativeApi } from './platform.js';

export { isNative };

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

export const ttsSupported = isNative || !!synth;
export const onVoices = (f) => listeners.add(f);
// Inside the app the system engine picks the voice, so there is nothing to choose.
export const japaneseVoices = () => (isNative ? [] : voices.filter((v) => /^ja([-_]|$)/i.test(v.lang)));

// Inside the app: true / false whether the engine has Japanese; null on the web.
export async function nativeJapaneseSupported() {
  const n = await nativeApi();
  return n ? n.japaneseSupported() : null;
}

export async function openVoiceInstall() {
  const n = await nativeApi();
  if (n) await n.openInstall();
}

// 〇〇 marks a slot to fill in; it is read the way Japanese speakers read it.
export const forSpeech = (text) => String(text).replace(/〇〇/g, 'まるまる').replace(/\*\*/g, '');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A Chinese voice, for reading the meaning (循环播放's 先读中文).
const chineseVoice = () => voices.find((v) => /^(zh|cmn)[-_](CN|Hans)/i.test(v.lang)) || voices.find((v) => /^(zh|cmn)([-_]|$)/i.test(v.lang));
export const hasChineseVoice = () => isNative || !!chineseVoice();

let speakGen = 0; // bumped by every speak() and stop()

// Resolves true when finished, false on error, null when interrupted.
export async function speak(text, { rate = 1, voiceURI = '', lang = 'ja-JP' } = {}) {
  if (isNative) return (await nativeApi()).speak(forSpeech(text), rate, lang);
  if (!synth) return false;
  const my = ++speakGen;
  if (synth.speaking || synth.pending) {
    synth.cancel();
    await wait(60); // Chrome may drop an utterance queued right after cancel()
    if (my !== speakGen) return null; // stopped, or something else spoke meanwhile
  }
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(forSpeech(text));
    const zh = /^zh/i.test(lang);
    u.lang = zh ? 'zh-CN' : 'ja-JP';
    u.rate = rate;
    const voice = zh ? chineseVoice() : (voiceURI && voices.find((v) => v.voiceURI === voiceURI)) || japaneseVoices()[0];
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

export function stop() {
  speakGen++;
  if (isNative) nativeApi().then((n) => n.stop());
  else if (synth) synth.cancel();
}

const Recognition = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : undefined;
export const srSupported = isNative || !!Recognition;

const SR_ERRORS = {
  'not-allowed': '没有麦克风权限，在浏览器设置里允许使用麦克风。',
  'service-not-allowed': '这个浏览器不允许语音识别。',
  'audio-capture': '找不到麦克风。',
  'no-speech': '没听到声音，再说一次试试。',
  network: '语音识别要联网。',
};

export async function listen() {
  if (isNative) return (await nativeApi()).listen();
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

// Press and hold: keeps listening until finish() (the finger lifts). The
// browser recognizer runs in continuous mode and is restarted if it stops on
// its own. onText gets the text so far as it comes in.
export async function holdStart(onText) {
  if (isNative) return (await nativeApi()).holdStart(onText);
  if (!Recognition) throw new Error('这个浏览器不支持语音识别。');
  const segs = [];
  let cur = '';
  let holding = true;
  let rec = null;
  let fatal = null;
  let ended = Promise.resolve();
  const text = () => segs.concat(cur ? [cur] : []).join('');
  const begin = () => {
    const r = new Recognition();
    r.lang = 'ja-JP';
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;
    cur = '';
    r.onresult = (e) => {
      cur = Array.from(e.results).map((x) => x[0].transcript).join('');
      onText?.(text());
    };
    r.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') fatal = e.error; };
    ended = new Promise((resolve) => {
      r.onend = () => {
        if (cur) segs.push(cur);
        cur = '';
        rec = null;
        if (holding && !fatal) begin();
        resolve();
      };
    });
    rec = r;
    r.start();
  };
  begin();
  return {
    async finish() {
      holding = false;
      if (rec) {
        const done = ended;
        try { rec.stop(); } catch { /* already stopped */ }
        await Promise.race([done, wait(3000)]);
      }
      if (!text() && fatal) throw new Error(SR_ERRORS[fatal] || `语音识别出错：${fatal}`);
      return text();
    },
  };
}

