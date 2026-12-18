// Tap-a-word: splits a sentence into words and finds what each one means.
// Where the words come from, in order:
//   1. the 词义 column: 「語＝意思」 entries, separated by ；
//   2. the 读音提示 column: every 「語（よみ）」 word
//   3. BASIC below: particles, polite endings and other common little words
//   4. whatever is left, as words without a meaning yet
// A word's reading is built from the furigana over it.

import { rubySegments } from './furigana.js';

export const BASIC = {
  'は': '助词，提示主题（这里读 wa）',
  'が': '助词，表示主语；放在句子中间也可以是“但是”',
  'を': '助词，表示动作的对象（读 o）',
  'に': '助词，表示时间、地点、对象、目的',
  'で': '助词，表示动作的地点、手段、原因',
  'と': '助词，“和”；也用来引用（〜と思う、〜と申します）',
  'の': '助词，“的”；也能把前面的话变成名词',
  'も': '助词，“也”',
  'へ': '助词，表示方向（读 e）',
  'や': '助词，列举“……和……等”',
  'か': '放在句尾表示疑问',
  'ね': '句尾，“……吧”“……呢”，寻求认同',
  'よ': '句尾，提醒、告诉对方',
  'から': '“从……”；也表示“因为……”',
  'まで': '“到……为止”',
  'までに': '“在……之前”（期限）',
  'より': '“比……”；放在形容词前是“更”',
  'ので': '“因为……”（比「から」客气）',
  'のですが': '“……，不过／所以……”，先交代情况再提问或请求',
  'けど': '“但是……”（口语）',
  'など': '“……等”',
  'だけ': '“只，仅仅”',
  'しか': '“只”，后面接否定',
  'ほど': '“大约”；“……的程度”',
  'くらい': '“大约，左右”',
  'です': '礼貌的句尾，“是……”',
  'でした': '「です」的过去式，“（那时）是……”',
  'ですか': '“是……吗？”',
  'でしょうか': '“……吗？”，比「ですか」更客气',
  'ます': '动词的礼貌形',
  'ました': '动词礼貌形的过去式',
  'ません': '动词礼貌形的否定，“不……”',
  'ませんでした': '“（那时）没……”',
  'ますか': '“……吗？”',
  'ください': '“请……”',
  'てください': '“请（您）……”',
  'ています': '“正在……”，或表示一直持续的状态',
  'ていました': '“（那时）一直在……”',
  'ている': '“正在……”，或表示持续的状态',
  'ていただけますか': '“能请您……吗？”，很礼貌的请求',
  'いただけますか': '“能请您……吗？”，很礼貌的请求',
  'いただき': '「もらう」的谦让说法，“得到，承蒙”',
  'いただきました': '“承蒙您……了”，「もらいました」的谦让说法',
  'ていただきました': '“（别人）为我……了”，谦虚的说法',
  'てもよろしいでしょうか': '“我可以……吗？”，很礼貌的征求许可',
  'たい': '“想……”',
  'たいです': '“想……”',
  'たくて': '“想……，所以……”（说理由的口语）',
  'ながら': '“一边……一边……”',
  'について': '“关于……”',
  'として': '“作为……”',
  'によって': '“根据……，因……而不同”',
  'ために': '“为了……”',
  'ための': '“为了……的”',
  'という': '“叫做……的”',
  'ということ': '“……这件事”',
  'ということです': '“也就是……”',
  'ということでしょうか': '“您的意思是……吗？”',
  'たところ': '“……了以后（结果是……）”',
  'ところ': '“……的时候”；「〜たところ」是“试了以后结果……”',
  'こと': '“事情”；放在动词后面把它变成名词',
  'もの': '“东西”；「〜たもの」是“……来的东西”',
  'よう': '“像……一样”',
  'ように': '“为了能……”；“像……一样”',
  'ようにしています': '“我平时注意做到……”',
  'かどうか': '“是否……”',
  'この': '“这个”',
  'その': '“那个”（离对方近，或刚提到的）',
  'あの': '“那个”（离双方都远）',
  'どの': '“哪个”',
  'これ': '“这个”',
  'それ': '“那个”；“那”',
  'どれ': '“哪个”',
  'どこ': '“哪里”',
  'どんな': '“什么样的”',
  'どのような': '“什么样的”（礼貌）',
  'どのくらい': '“多少，多久”',
  'どちら': '“哪一个”（两者之中，礼貌）',
  'いつ': '“什么时候”',
  'なぜ': '“为什么”',
  'そう': '“那样”',
  'とても': '“非常”',
  'すごく': '“非常”（口语）',
  'もう': '“再”；“已经”',
  'まだ': '“还，尚未”',
  'また': '“另外，还有”；“又”',
  'ぜひ': '“一定，务必”',
  'まず': '“首先”',
  'ずつ': '“各……，逐渐地……”',
  'それぞれ': '“各自，分别”',
  'ほとんど': '“几乎，大部分”',
  'みんな': '“大家”',
  'ほか': '“其他”',
  'もっと': '“更，更加”',
  'うまく': '“顺利地，好好地”',
  'うまくいく': '“进展顺利”',
  'うまくいきました': '“进展顺利了，成功了”',
  'ゆっくり': '“慢慢地”',
  'そこで': '“于是”（因为前面的情况，采取了对策）',
  'しかし': '“但是”（书面、正式）',
  'それに': '“而且”',
  'しかも': '“而且，更何况”',
  'ただ': '“不过，只是”',
  'つまり': '“也就是说”',
  'なおさら': '“更加”',
  'ありがとうございます': '“谢谢”',
  'ありがとうございました': '“谢谢（您刚才的……）”',
  'すみません': '“不好意思，对不起”',
  'はい': '“是的，好的”',
  'はじめまして': '“初次见面”',
  'よろしくお願いいたします': '“请多关照”',
  'ございます': '「あります」的郑重说法',
  'あります': '“有，在”（东西）',
  'ありません': '“没有”',
  'います': '“有，在”（人、动物）',
  'します': '“做”',
  'して': '“做”的て形，“做……然后”',
  'した': '“做了”',
  'しています': '“正在做；一直在做”',
  'します。': '“做”',
  'できる': '“能，会”',
  'できます': '“能，会”',
  'できました': '“做到了，完成了”',
  'できない': '“不能”',
  'できません': '“不能”',
  'できれば': '“如果能……的话”',
  'なる': '“变成”',
  'なります': '“变成；（结果）是”',
  'なるのでしょうか': '“会变成……吗？”（客气地问）',
  'いきたい': '“想（今后一直）……下去”',
  'きました': '“（一直）……过来了”',
  'みたい': '“好像……”',
  'ぐらい': '“大约，左右”',
  'いました': '“（那时）有，在”；接在「〜て」后面是“（那时）一直在……”',
  'いる': '“有，在”（人）；接在「〜て」后面表示正在……或持续的状态',
  'していました': '“（那时）一直在做……”',
  'していません': '“没有在做……”',
  'しました': '“做了”',
  'する': '“做”；放在汉语词后面把它变成动词（研究する＝做研究）',
  'しながら': '“一边做……一边……”',
  'してきた': '“一直做过来的”',
  'してきました': '“一直做过来了”',
  'し': '「する」（做）的变形',
  'ておきます': '“事先做好……”',
  'おきます': '接在「〜て」后面：“事先做好……”',
  'しておく': '“事先做好……”',
  'お': '敬语前缀，加在名词前面表示礼貌（お時間、お仕事）',
  'ご': '敬语前缀，多加在汉语词前面（ご相談）',
  'ごとに': '“每……”（回路ごとに＝每个电路）',
  'な': '接在「大切」「合理的」这类词后面，修饰后面的名词',
  'なので': '“因为是……”',
  'なのですが': '“是……，不过／所以……”，先交代情况',
  'なのは': '“……的（事）是”',
  'なら': '“如果是……的话”',
  'ではなく': '“不是……（而是）”',
  'にとって': '“对……来说”',
  'まったく': '“完全，全然”',
  'だ': '「です」的简体，“是……”',
  'だと': '“是……（地）”，后面接「思う」「おっしゃる」等',
  'である': '“是”（书面）',
  'あること': '“有……这件事”',
  'ある': '“有，在”（东西、事情）',
  'あれば': '“如果有……的话”',
  'うれしい': '“高兴”',
  'とき': '“……的时候”',
  'そのため': '“因此，所以”',
  'おっしゃって': '“说”，「言う」的尊敬语（て形）',
  'おっしゃっていました': '“（您刚才）说过”，「言っていました」的尊敬语',
  'よろしい': '“好，可以”（「いい」的礼貌说法）',
  'もよろしいでしょうか': '“（我）可以……吗？”，很礼貌地征求许可',
  'いたします': '“做”，「します」的谦让语',
  'よろしく': '“（请）多关照”',
  'させていただきたい': '“请允许我……”，很谦虚的说法',
  'させていただきたいのですが': '“想请允许我……”，很谦虚地开口',
  'すれば': '“如果做……的话”',
  'すればよいでしょうか': '“应该……才好呢？”',
  'のでしょうか': '“……呢？”，客气的疑问',
  'されています': '“（对方）在……”，尊敬的说法；也可以是被动“被……”',
  'されている': '“被……”；也可以是尊敬的说法',
  'になりました': '“变成了……”；「参考になりました」＝很有参考价值',
  'になる': '“变成……”',
  'なんです': '“是……嘛”，口语里解释情况',
  'んです': '“……嘛”，口语里说明理由或情况',
  'しておくと': '“事先做好……的话”',
  'よい': '“好”',
  'たら': '“……了以后；如果……”',
  'ても': '“即使……也”',
  'ば': '“如果……就”',
  'のは': '“……的（事）是”',
  'のが': '“……这件事”（作主语）',
  'のですか': '“……吗？”（询问情况）',
  'として': '“作为……”',
  'だということです': '“是……这么回事”',
  'したい': '“想做……”',
  'したいです': '“想做……”',
  'したくて': '“想……，所以……”（口语说理由）',
  'いただいて': '“承蒙，得到”（「もらって」的谦让语）',
  'いただいてもよろしいでしょうか': '“可以给我……吗？”，很礼貌的请求',
  'になっていますでしょうか': '“……了吗？”，很客气地确认',
};

const PUNCT = /[\s、。，,．.！!？?「」『』（）()【】・…〜~：:；;／/“”"'—\-]/u;

// 「語＝意思」 entries of the 词义 column.
export function parseGloss(gloss) {
  return String(gloss || '')
    .split(/[；;]/)
    .map((e) => e.trim())
    .filter(Boolean)
    .map((e) => {
      const i = e.search(/[＝=]/);
      return i > 0 ? { word: e.slice(0, i).trim(), meaning: e.slice(i + 1).trim() } : null;
    })
    .filter(Boolean);
}

function allAt(text, word) {
  const out = [];
  if (!word) return out;
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + word.length)) out.push(i);
  return out;
}

// The 「語（よみ）」 words of the hint, with where they are in the sentence.
function hintWords(text, hint) {
  const out = [];
  const re = /([^\s、，,；;（(）)]+?(?: [A-Za-z][A-Za-z0-9]*)*)\s*[（(]\s*([぀-ヿ・ ]+?)\s*[)）]/gu;
  for (const m of String(hint || '').matchAll(re)) {
    let word = m[1].trim();
    while (word.length > 1 && !text.includes(word)) word = word.slice(1); // drop Chinese stuck in front
    if (!text.includes(word)) continue;
    for (const at of allAt(text, word)) out.push({ from: at, to: at + word.length, word });
  }
  return out;
}

// Words of the sentence: [{ from, to, word, reading, meaning, kind }] with kind
// 'gloss' | 'hint' | 'basic' | 'none'. Punctuation is left out.
export function wordUnits(text, hint, gloss) {
  text = String(text || '');
  const ruby = rubySegments(text, hint);
  const crossesRuby = (u) => ruby.some((r) => r.from < u.to && u.from < r.to && (r.from < u.from || r.to > u.to));
  const units = [];
  const free = (u) => !units.some((p) => u.from < p.to && p.from < u.to);
  const place = (cands) => {
    cands.sort((a, b) => (b.to - b.from) - (a.to - a.from) || a.from - b.from);
    for (const c of cands) if (free(c) && !crossesRuby(c)) units.push(c);
  };

  const glossEntries = parseGloss(gloss);
  place(glossEntries.flatMap((g) => allAt(text, g.word).map((at) => ({ from: at, to: at + g.word.length, word: g.word, meaning: g.meaning, kind: 'gloss' }))));
  place(hintWords(text, hint).map((h) => ({ ...h, meaning: '', kind: 'hint' })));

  // The gaps: common little words first (longest match), the rest as unknown words.
  units.sort((a, b) => a.from - b.from);
  const gaps = [];
  let at = 0;
  for (const u of [...units, { from: text.length, to: text.length }]) {
    if (u.from > at) gaps.push([at, u.from]);
    at = Math.max(at, u.to);
  }
  const keys = Object.keys(BASIC).sort((a, b) => b.length - a.length);
  for (const [from, to] of gaps) {
    let i = from;
    let unknownFrom = -1;
    const flush = (end) => {
      if (unknownFrom >= 0 && end > unknownFrom) units.push({ from: unknownFrom, to: end, word: text.slice(unknownFrom, end), meaning: '', kind: 'none' });
      unknownFrom = -1;
    };
    while (i < to) {
      if (PUNCT.test(text[i])) {
        flush(i);
        i++;
        continue;
      }
      const k = keys.find((w) => text.startsWith(w, i) && i + w.length <= to);
      if (k && !crossesRuby({ from: i, to: i + k.length })) {
        flush(i);
        units.push({ from: i, to: i + k.length, word: k, meaning: BASIC[k], kind: 'basic' });
        i += k.length;
      } else {
        if (unknownFrom < 0) unknownFrom = i;
        i++;
      }
    }
    flush(to);
  }

  units.sort((a, b) => a.from - b.from);
  // Reading: the furigana over the word's kanji, the kana as written.
  for (const u of units) {
    let r = '';
    let hasRuby = false;
    for (let i = u.from; i < u.to;) {
      const seg = ruby.find((s) => s.from === i);
      if (seg) {
        r += seg.rt;
        hasRuby = true;
        i = seg.to;
      } else r += text[i++];
    }
    u.reading = hasRuby ? r : '';
  }
  return units;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The sentence with every word in a tappable <span class="w" data-i>, and the
// furigana inside (ruby: false leaves it out). `active` is the word picked.
export function wordsHtml(text, hint, units, { ruby = true, active = -1 } = {}) {
  text = String(text || '');
  const segs = ruby ? rubySegments(text, hint) : [];
  const plain = (from, to) => {
    let h = '';
    for (let j = from; j < to;) {
      const s = segs.find((x) => x.from === j);
      if (s) {
        h += `<ruby>${esc(text.slice(s.from, s.to))}<rt>${esc(s.rt)}</rt></ruby>`;
        j = s.to;
      } else h += esc(text[j++]);
    }
    return h;
  };
  let out = '';
  let i = 0;
  units.forEach((u, k) => {
    if (u.from > i) out += plain(i, u.from);
    out += `<span class="w${k === active ? ' on' : ''}" data-action="word" data-i="${k}">${plain(u.from, u.to)}</span>`;
    i = u.to;
  });
  return out + plain(i, text.length);
}

// The 词义 entries whose word is still in `text`.
export const pruneGloss = (text, gloss) => parseGloss(gloss).filter((g) => String(text).includes(g.word)).map((g) => `${g.word}＝${g.meaning}`).join('；');
