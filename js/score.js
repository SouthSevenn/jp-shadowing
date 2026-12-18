// Scores what speech recognition heard against the sentence, and explains
// the score: which parts were missed, added or heard differently, and how
// many points each one cost.
//
// Score = matched characters × 2 ÷ (characters in the sentence + characters heard).
// Punctuation, spaces and 〇〇 don't count; katakana counts as hiragana; a word
// with its reading in the 读音提示 column (申し訳（もうしわけ）) counts the same
// whether it is heard in kanji or in kana.
import { rubySegments } from './furigana.js';

const IGNORE = /[\s、。，,.．!?！？「」『』【】（）()[\]…‥・〜~\-—―"'“”:：;；*＊/／]/u;
const KANJI_OR_DIGIT = /[\u3400-\u9fff々〆0-9０-９]/u;

const NUM = '〇一二三四五六七八九';
const toCmp = (s) => s.normalize('NFKC').toLowerCase()
  .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
  .replace(/[0-9]/g, (d) => NUM[d]); // 3 and 三 count as the same

// Splits text into scored units: one per character, or one per word the hint
// gives a reading for (compared by that reading). Each unit remembers where it
// sits in the text.
function units(text, hint) {
  const segs = rubySegments(text, hint);
  const out = [];
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('〇〇', i)) { i += 2; continue; }
    const seg = segs.find((g) => g.from === i);
    if (seg) {
      const cmp = [...toCmp(seg.rt)].filter((c) => !IGNORE.test(c));
      out.push({ cmp, from: seg.from, to: seg.to });
      i = seg.to;
      continue;
    }
    const ch = String.fromCodePoint(text.codePointAt(i));
    if (!IGNORE.test(ch) && ch !== '〇') {
      const cmp = [...toCmp(ch)].filter((c) => !IGNORE.test(c));
      // raw: a kanji or digit with no reading to compare by
      if (cmp.length) out.push({ cmp, from: i, to: i + ch.length, raw: KANJI_OR_DIGIT.test(ch) });
    }
    i += ch.length;
  }
  return out;
}

const flat = (us) => us.flatMap((u, k) => u.cmp.map((c) => ({ c, u: k })));
const pts = (lcs, la, lb) => (la + lb ? Math.round((200 * lcs) / (la + lb)) : 0);

// Longest common subsequence, as a list of steps through both strings:
// ['eq', ai, bi], ['miss', ai] (in the sentence, not heard), ['extra', bi].
function align(A, B) {
  const n = A.length;
  const m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i].c === B[j].c ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const steps = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i].c === B[j].c) steps.push(['eq', i++, j++]);
    else if (j >= m || (i < n && dp[i + 1][j] >= dp[i][j + 1])) steps.push(['miss', i++]);
    else steps.push(['extra', j++]);
  }
  return { steps, lcs: dp[0][0] };
}

const slice = (text, us, ks) => (ks.length ? text.slice(Math.min(...ks.map((k) => us[k].from)), Math.max(...ks.map((k) => us[k].to))) : '');

export function scoreSpeech(heard, sentence) {
  const ja = sentence.ja || '';
  const ua = units(ja, sentence.hint);
  const ub = units(String(heard || ''), sentence.hint);
  const A = flat(ua);
  const B = flat(ub);
  const { steps, lcs } = align(A, B);
  const la = A.length;
  const lb = B.length;
  const value = la && lb ? pts(lcs, la, lb) : 0;

  // Group each stretch between matched characters into one item.
  const items = [];
  let miss = [];
  let extra = [];
  const flush = () => {
    if (!miss.length && !extra.length) return;
    const wantUnits = [...new Set(miss.map((i) => A[i].u))];
    const gotUnits = [...new Set(extra.map((j) => B[j].u))];
    const want = slice(ja, ua, wantUnits);
    const got = slice(String(heard), ub, gotUnits);
    let fixed;
    if (miss.length && extra.length) fixed = pts(lcs + miss.length, la, lb - extra.length + miss.length);
    else if (miss.length) fixed = pts(lcs + miss.length, la, lb + miss.length);
    else fixed = pts(lcs, la, lb - extra.length);
    const type = miss.length && extra.length ? 'sub' : miss.length ? 'miss' : 'extra';
    // A kanji with no reading on one side, kana of about the right length on
    // the other: maybe the same word, only written differently.
    const kanaLike = (side, units, other) => {
      const raw = units.filter((k) => side[k].raw).length;
      const kana = [...other].filter((c) => /[ぁ-ゖァ-ヺー]/.test(c)).length;
      return raw > 0 && !KANJI_OR_DIGIT.test(other) && kana >= raw && kana <= raw * 3;
    };
    const spelling = type === 'sub' && (kanaLike(ua, wantUnits, got) || kanaLike(ub, gotUnits, want));
    items.push({ type, want, got, cost: Math.max(0, fixed - value), spelling });
    miss = [];
    extra = [];
  };
  const matched = new Array(ua.length).fill(0);
  for (const st of steps) {
    if (st[0] === 'eq') {
      flush();
      matched[A[st[1]].u]++;
    } else if (st[0] === 'miss') miss.push(st[1]);
    else extra.push(st[2] ?? st[1]);
  }
  flush();

  // Per-unit marks for showing the sentence: ok / part / miss.
  const marks = ua.map((u, k) => ({ from: u.from, to: u.to, mark: matched[k] === u.cmp.length ? 'ok' : matched[k] ? 'part' : 'miss' }));
  return { value, lcs, la, lb, items, marks };
}
