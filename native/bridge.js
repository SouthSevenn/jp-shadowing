// Native side of the APK build. scripts/build-www.mjs bundles this file with
// esbuild into www/js/native.js; js/platform.js loads it only inside the app.
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { App } from '@capacitor/app';
import { registerPlugin } from '@capacitor/core';

// Once a listener is registered, Android's back button no longer closes the
// app by itself; the handler decides (and calls exitApp when it should).
export const onBackButton = (handler) => App.addListener('backButton', handler);
export const exitApp = () => App.exitApp();
// The app comes back to the front (from the background or another app).
export const onResume = (handler) => App.addListener('resume', handler);

// 循环播放: the app's own plugin (native/android/PlaylistPlugin.java) runs a
// foreground service that reads the list, so it goes on with the screen off.
const Playlist = registerPlugin('Playlist');
export const playlistStart = (plan) => Playlist.start(plan);
export const playlistCommand = (cmd, step = null, value = null) => Playlist.command({ cmd, step, value });
export const playlistStatus = () => Playlist.status();
export const onPlaylist = (handler) => Playlist.addListener('playlist', handler);

// The plugin never settles speak() when the utterance is stopped, so the
// current one is settled here (with null) whenever it is cut off.
let current = null;

export function speak(text, rate = 1, lang = 'ja-JP') {
  if (current) current(null);
  return new Promise((resolve) => {
    const finish = (result) => {
      if (current === finish) current = null;
      resolve(result);
    };
    current = finish;
    TextToSpeech.speak({ text, lang, rate, pitch: 1.0, volume: 1.0 })
      .then(() => finish(true))
      .catch(() => finish(false));
  });
}

export async function stop() {
  if (current) current(null);
  try { await TextToSpeech.stop(); } catch { /* nothing playing */ }
}

export async function japaneseSupported() {
  try {
    return (await TextToSpeech.isLanguageSupported({ lang: 'ja-JP' })).supported;
  } catch {
    return false;
  }
}

export const openInstall = () => TextToSpeech.openInstall();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ensureMic() {
  const { available } = await SpeechRecognition.available();
  if (!available) throw new Error('这台手机没有可用的语音识别服务。');
  let perm = await SpeechRecognition.checkPermissions();
  if (perm.speechRecognition !== 'granted') perm = await SpeechRecognition.requestPermissions();
  if (perm.speechRecognition !== 'granted') throw new Error('没有麦克风权限。在系统设置 → 应用 → 千句跟读 → 权限里允许麦克风。');
}

function speechError(e) {
  const msg = String(e?.message || e);
  if (/network/i.test(msg)) return new Error('语音识别要联网。');
  if (/busy/i.test(msg)) return new Error('语音识别正忙，稍等一下再试。');
  return new Error(`语音识别出错：${msg}`);
}

// Tap: listens until the recognizer decides the speaker has finished.
export async function listen() {
  await ensureMic();
  try {
    const res = await SpeechRecognition.start({ language: 'ja-JP', maxResults: 1, partialResults: false, popup: false });
    return res.matches?.[0] || '';
  } catch (e) {
    if (/no match|no speech input|didn't understand/i.test(String(e?.message || e))) return ''; // shown as "没听清"
    throw speechError(e);
  }
}

// Press and hold: keeps listening until finish() (the finger lifts).
// partialResults also turns on the recognizer's dictation mode, which rides
// over pauses; if it still ends on its own, a new session starts and the
// pieces are joined. onText gets the text so far as it comes in.
export async function holdStart(onText) {
  await ensureMic();
  const segs = [];
  let cur = '';
  let events = 0;
  let holding = true;
  const text = () => segs.concat(cur ? [cur] : []).join('');
  const sub = await SpeechRecognition.addListener('partialResults', (d) => {
    events++;
    const t = d?.matches?.[0];
    if (t) {
      cur = t;
      onText?.(text());
    }
  });
  const listening = async () => {
    try { return (await SpeechRecognition.isListening()).listening; } catch { return false; }
  };
  const begin = () => SpeechRecognition.start({ language: 'ja-JP', maxResults: 1, partialResults: true, popup: false });
  try {
    await begin();
  } catch (e) {
    sub.remove();
    throw speechError(e);
  }
  const watcher = (async () => {
    while (holding) {
      await sleep(400);
      if (!holding || (await listening())) continue;
      await sleep(600); // the session's final result comes just after it ends
      if (cur) segs.push(cur);
      cur = '';
      if (holding) {
        try { await begin(); } catch { holding = false; }
      }
    }
  })();
  return {
    async finish() {
      holding = false;
      await watcher;
      if (await listening()) {
        const seen = events;
        try { await SpeechRecognition.stop(); } catch { /* already stopped */ }
        for (let i = 0; i < 20 && events === seen; i++) await sleep(100); // up to 2 s for the final result
        await sleep(150);
      }
      sub.remove();
      return text();
    },
  };
}

// Writes the backup to the app cache and opens the share sheet, from which
// it can be saved to Files, Drive, LINE and so on.
export async function saveAndShare(name, text) {
  const { uri } = await Filesystem.writeFile({ path: name, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 });
  try {
    await Share.share({ title: name, files: [uri], dialogTitle: '保存备份' });
  } catch (e) {
    if (!/cancel/i.test(String(e?.message || e))) throw e;
  }
}
