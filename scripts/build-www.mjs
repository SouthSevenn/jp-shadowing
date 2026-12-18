// Builds www/ for the APK: the web app as is, a flag telling it that it runs
// inside the app, and native/bridge.js bundled into www/js/native.js.
import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const out = 'www';
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

for (const item of ['index.html', 'style.css', 'manifest.webmanifest', 'icons', 'js']) {
  await cp(item, `${out}/${item}`, { recursive: true });
}

const html = await readFile(`${out}/index.html`, 'utf8');
const marker = '<script type="module"';
if (!html.includes(marker)) throw new Error('index.html: module script tag not found');
await writeFile(`${out}/index.html`, html.replace(marker, `<script>window.__NATIVE__ = true;</script>\n  ${marker}`));

await build({
  entryPoints: ['native/bridge.js'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  outfile: `${out}/js/native.js`,
});

console.log('www/ ready');
