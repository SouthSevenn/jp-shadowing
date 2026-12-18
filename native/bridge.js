// Native side of the APK build. scripts/build-www.mjs bundles this file with
// esbuild into www/js/native.js; js/platform.js loads it only inside the app.
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { App } from '@capacitor/app';

// Once a listener is registered, Android's back button no longer closes the
// app by itself; the handler decides (and calls exitApp when it should).
export const onBackButton = (handler) => App.addListener('backButton', handler);
export const exitApp = () => App.exitApp();

// The plugin never settles speak() when the utterance is stopped, so the
// current one is settled here (with null) whenever it is cut off.
let current = null;

export function speak(text, rate = 1) {
  if (current) current(null);
  return new Promise((resolve) => {
    const finish = (result) => {
      if (current === finish) current = null;
      resolve(result);
    };
    current = finish;
    TextToSpeech.speak({ text, lang: 'ja-JP', rate, pitch: 1.0, volume: 1.0 })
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

export async function listen() {
  const { available } = await SpeechRecognition.available();
  if (!available) throw new Error('这台手机没有可用的语音识别服务。');
  let perm = await SpeechRecognition.checkPermissions();
  if (perm.speechRecognition !== 'granted') perm = await SpeechRecognition.requestPermissions();
  if (perm.speechRecognition !== 'granted') throw new Error('没有麦克风权限。在系统设置 → 应用 → 千句跟读 → 权限里允许麦克风。');
  try {
    const res = await SpeechRecognition.start({ language: 'ja-JP', maxResults: 1, partialResults: false, popup: false });
    return res.matches?.[0] || '';
  } catch (e) {
    const msg = String(e?.message || e);
    if (/no match|no speech input|didn't understand/i.test(msg)) return ''; // shown as "没听清"
    if (/network/i.test(msg)) throw new Error('语音识别要联网。');
    if (/busy/i.test(msg)) throw new Error('语音识别正忙，稍等一下再试。');
    throw new Error(`语音识别出错：${msg}`);
  }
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
