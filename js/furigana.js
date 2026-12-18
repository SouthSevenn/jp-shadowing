// Furigana from the 读音提示 column: every 「語（よみ）」 in the hint is found in
// the sentence and its reading is placed over the kanji (or English word).
//   申し訳（もうしわけ） → 申(もう)し訳(わけ)
//   取り組む（とりくむ） also matches the conjugated 取り組んで → 取(と)り組(く)
//   Design Compiler（デザインコンパイラ） → reading over the whole English name

const KANJI = '\\u3400-\\u9fff々〆ヶ';
const KANA = 'ぁ-ゖァ-ヺー';
const PAIR = new RegExp(
  `((?:[${KANJI}${KANA}]*[${KANJI}][${KANJI}${KANA}]*)|(?:[A-Za-z][A-Za-z0-9.&'\\- ]*[A-Za-z0-9])|[A-Za-z]|[0-9０-９]+)\\s*[（(]\\s*([${KANA}・ ]+?)\\s*[)）]`,
  'gu',
);
const IS_KANJI = new RegExp(`[${KANJI}]`, 'u');
const toHira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Splits a word into kanji runs and kana, and gives each kanji run its part of
// the reading. Returns [{ off, len, rt }] for the kanji runs, or null.
function splitReading(word, reading) {
  const parts = word.match(new RegExp(`[${KANJI}]+|[^${KANJI}]`, 'gu')) || [];
  const re = new RegExp(`^${parts.map((p) => (IS_KANJI.test(p) ? '(.+?)' : escRe(toHira(p)))).join('')}$`, 'u');
  const m = toHira(reading).match(re);
  if (!m) return null;
  const runs = [];
  let off = 0;
  let g = 1;
  for (const p of parts) {
    if (IS_KANJI.test(p)) runs.push({ off, len: p.length, rt: m[g++] });
    off += p.length;
  }
  return runs;
}

function findAll(text, needle, ci = false) {
  const out = [];
  if (!needle) return out;
  const hay = ci ? text.toLowerCase() : text;
  const n = ci ? needle.toLowerCase() : needle;
  for (let i = hay.indexOf(n); i >= 0; i = hay.indexOf(n, i + n.length)) out.push(i);
  return out;
}

// Ruby segments for `text`: [{ from, to, rt }], sorted and not overlapping.
export function rubySegments(text, hint) {
  text = String(text || '');
  const segs = [];
  for (const m of String(hint || '').matchAll(PAIR)) {
    let word = m[1].trim();
    const reading = m[2].replace(/\s+/g, '');
    if (!reading) continue;
    if (!IS_KANJI.test(word)) {
      // English name or number: the reading goes over the whole thing.
      for (const at of findAll(text, word, /[A-Za-z]/.test(word))) segs.push({ from: at, to: at + word.length, rt: reading });
      continue;
    }
    // The match can pick up Chinese text right before the word; trim it off.
    const stemOf = (w) => w.replace(new RegExp(`[${KANA}]+$`, 'u'), '');
    while (word.length > 1 && !text.includes(word) && !text.includes(stemOf(word))) word = word.slice(1);
    if (!IS_KANJI.test(word)) continue;
    const runs = splitReading(word, reading) || [{ off: 0, len: stemOf(word).length, rt: reading }];
    // Dictionary form in the hint, conjugated form in the sentence: match the stem.
    const hits = text.includes(word) ? findAll(text, word) : findAll(text, stemOf(word));
    for (const at of hits) for (const r of runs) segs.push({ from: at + r.off, to: at + r.off + r.len, rt: r.rt });
  }
  // Longer segments win; drop anything overlapping one already placed.
  segs.sort((a, b) => (b.to - b.from) - (a.to - a.from) || a.from - b.from);
  const placed = [];
  for (const s of segs) if (!placed.some((p) => s.from < p.to && p.from < s.to)) placed.push(s);
  return placed.sort((a, b) => a.from - b.from);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The sentence as HTML with <ruby> over every word the hint gives a reading for.
// `marks` (optional, from scoring) adds a class per character range.
export function rubyHtml(text, hint, { marks = null } = {}) {
  text = String(text || '');
  const segs = rubySegments(text, hint);
  const markAt = (i) => marks?.find((m) => i >= m.from && i < m.to)?.mark;
  const wrap = (html, i) => {
    const m = markAt(i);
    return m && m !== 'ok' ? `<span class="m-${m}">${html}</span>` : html;
  };
  let out = '';
  let i = 0;
  for (const s of segs) {
    for (; i < s.from; i++) out += wrap(esc(text[i]), i);
    out += wrap(`<ruby>${esc(text.slice(s.from, s.to))}<rt>${esc(s.rt)}</rt></ruby>`, s.from);
    i = s.to;
  }
  for (; i < text.length; i++) out += wrap(esc(text[i]), i);
  return out;
}

// What is left of the hint once the readings are shown as furigana
// (notes like 「おっしゃる＝「言う」的尊敬语」), or '' if nothing is left.
export function hintNotes(text, hint) {
  if (!hint) return '';
  const segs = rubySegments(text, hint);
  if (!segs.length) return hint;
  let rest = String(hint).replace(PAIR, (all, word) => {
    const w = word.trim();
    return String(text).includes(w) || rubySegments(text, all).length ? '' : all;
  });
  rest = rest.replace(/^[\s、，,；;／/]+|[\s、，,；;／/]+$/g, '').replace(/([、，,；;／/]\s*){2,}/g, '；');
  return rest;
}

// The hint without the 「語（よみ）」 pairs whose word is no longer in `text`
// (after the sentence was changed); notes after ； stay.
export function pruneHint(text, hint) {
  if (!hint) return '';
  const kept = String(hint).replace(PAIR, (all, word) => (String(text).includes(word.trim()) || rubySegments(text, all).length ? all : ''));
  return kept
    .replace(/^[\s、，,]+|[\s、，,]+$/g, '')
    .replace(/([、，,]\s*){2,}/g, '、')
    .replace(/[、，,]\s*([；;])/g, '$1')
    .replace(/([；;])\s*[、，,]/g, '$1')
    .replace(/^[；;]\s*/, '');
}
