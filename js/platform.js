// The APK build sets window.__NATIVE__ before the app starts and adds
// js/native.js (bundled from native/bridge.js). The web version has neither.
export const isNative = typeof window !== 'undefined' && !!window.__NATIVE__;

let native;
export function nativeApi() {
  if (!isNative) return Promise.resolve(null);
  if (!native) native = import('./native.js');
  return native;
}
