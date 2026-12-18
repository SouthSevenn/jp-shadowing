// Turns imported text into sentences: { id, ja, zh, hint, gloss, swap, section }.
// Two formats are read:
//   1. Markdown tables whose header has a 日本語 column (the 千句帐 layout:
//      | # | 中文 | 日本語 | 读音提示 | 词义 | 可替换 |, 词义 optional). The nearest heading above a
//      table becomes the sentences' section.
//   2. Plain lines "日语<TAB>中文[<TAB>读音提示<TAB>可替换]". If the first
//      column has no kana and the second does, the two are swapped.

const KANA = /[぀-ヿ]/;

const clean = (s) => String(s ?? '')
  .replace(/\*\*|__|`/g, '')
  .replace(/<br\s*\/?>/gi, ' ')
  .trim();

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map(clean);
}

const isSeparator = (cells) => cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));

function headerColumns(cells) {
  const find = (re) => cells.findIndex((c) => re.test(c));
  const ja = find(/^(日本語|日语|日文|japanese)$/i);
  if (ja < 0) return null;
  return {
    id: find(/^(#|id|编号|番号|no\.?)$/i),
    zh: find(/^(中文|汉语|chinese|意思|意味)$/i),
    ja,
    hint: find(/读音|読み|reading|注音/i),
    gloss: find(/词义|詞義|単語|意味解释|gloss/i),
    swap: find(/替换|置き換え|swap|句型/i),
  };
}

// Stable id for sentences that come without one (FNV-1a of the Japanese text).
export function hashId(text) {
  let h = 0x811c9dc5;
  for (const ch of text) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 'h_' + h.toString(36);
}

export function parseSentences(text) {
  const out = [];
  const position = new Map();
  let section = '';
  let cols = null; // null: outside a table; false: a table that is not a sentence table

  const push = (s) => {
    if (!s.ja) return;
    if (!s.id) s.id = hashId(s.ja);
    if (position.has(s.id)) out[position.get(s.id)] = s;
    else { position.set(s.id, out.length); out.push(s); }
  };

  const lines = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { cols = null; continue; }

    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) { section = clean(heading[1]); cols = null; continue; }

    if (line.startsWith('|')) {
      const cells = splitRow(line);
      if (isSeparator(cells)) continue;
      if (cols === null) { cols = headerColumns(cells) || false; continue; }
      if (cols === false) continue;
      const get = (i) => (i >= 0 && i < cells.length ? cells[i] : '');
      push({ id: get(cols.id), ja: get(cols.ja), zh: get(cols.zh), hint: get(cols.hint), gloss: get(cols.gloss), swap: get(cols.swap), section });
      continue;
    }

    cols = null;
    if (raw.includes('\t')) {
      let [a = '', b = '', hint = '', swap = ''] = raw.split('\t').map(clean);
      if (!KANA.test(a) && KANA.test(b)) [a, b] = [b, a];
      push({ id: '', ja: a, zh: b, hint, swap, section });
    }
  }
  return out;
}
