import { parseSentences } from './parse.js';
import * as store from './store.js';
import * as speech from './speech.js';
import { fetchGithubFile } from './github.js';
import { DEMO_TEXT } from './demo.js';
import { isNative, nativeApi } from './platform.js';
import * as recorder from './recorder.js';
import { scoreSpeech } from './score.js';
import { rubyHtml, hintNotes, pruneHint } from './furigana.js';
import { wordUnits, wordsHtml, pruneGloss } from './words.js';
import { PASS, RETRY_COST, REACT, SELF, sentenceScore, pickRound, roundSummary, GRADE_WORDS } from './quiz.js';
import * as player from './player.js';

const VERSION = '0.9.1';
const REPO = 'SouthSevenn/jp-shadowing';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n) => String(n).padStart(2, '0');

const state = {
  tab: 'test',
  // day: the batch picked on the 测试 home page; run: the round in progress
  // { day, ids, i, results, retry, cur } with cur the sentence being asked.
  quiz: { day: null, run: null },
  // level: which 熟练度 to step through ('all' or '0'–'3'); heard: last 🎤 result { id, text, value }
  // holding: the 🎤 button is held down; finishing: it was let go and the text is coming; live: text so far
  shadow: { id: null, looping: false, hideJa: false, peek: false, level: 'all', heard: null, listening: false, holding: false, finishing: false, live: '', recording: false, word: null, editing: null },
  // word: the word tapped in the 跟读 sentence { id, i, looping, n, listening, heard }
  // editing: the sentence being changed { id, ja, zh, hint, gloss } (what is typed so far)
  // pl: the 歌单 that is open (a section name, '*' for all); setOpen: its 播放设置 are unfolded
  lib: { q: '', open: null, level: 'all', pl: null, setOpen: false },
  msg: null, // { kind: 'ok' | 'err' | 'info', text } on the import page
};
let loopToken = 0;

// ---------- helpers

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2400);
}

const labelId = (s) => (s.id.startsWith('h_') ? '' : s.id);

function fmtTime(iso) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 循环播放 makes way for anything else that speaks or listens.
const hush = () => player.pause();

async function say(text, slow = false) {
  hush();
  const st = store.getSettings();
  const ok = await speech.speak(text, { rate: slow ? Math.max(0.5, st.rate * 0.7) : st.rate, voiceURI: st.voiceURI });
  if (ok === false) toast('没有朗读出声音。去「导入·设置」看看日语语音，或者调大音量。');
  return ok;
}

// Self-rated 熟练度; 0 means not rated yet.
const LEVELS = ['未评', '生疏', '能说', '熟练'];
const levelBadge = (lv) => (lv ? `<span class="badge lv${lv}">${LEVELS[lv]}</span>` : '');
const levelMatch = (filter) => (s) => filter === 'all' || store.getLevel(s.id) === Number(filter);

function levelChips(current, action, all = store.getSentences()) {
  const counts = [0, 0, 0, 0];
  for (const s of all) counts[store.getLevel(s.id)]++;
  const opts = [['all', '全部', all.length], ...LEVELS.map((name, i) => [String(i), name, counts[i]])];
  return `<div class="chips" role="group" aria-label="按熟练度筛选">${opts.map(([v, name, n]) => `
    <button class="chip ${v === String(current) ? 'on' : ''} ${Number(v) > 0 ? `lv${v}` : ''}" data-action="${action}" data-v="${v}">${name}<small>${n}</small></button>`).join('')}
  </div>`;
}

const scoreTag = (p) => `<span class="score ${p >= 85 ? 'good' : p >= 60 ? 'mid' : 'low'}">${p} 分</span>`;

// The Japanese sentence, with furigana over the words the 读音提示 gives readings for.
const jaHtml = (s) => (store.getSettings().furigana ? rubyHtml(s.ja, s.hint) : esc(s.ja));

// The 读音提示 line. With furigana on, only what isn't already above the kanji.
function hintHtml(s) {
  if (!s.hint) return '';
  if (!store.getSettings().furigana) return `<p class="hint"><span>读音</span>${esc(s.hint)}</p>`;
  const notes = hintNotes(s.ja, s.hint);
  return notes ? `<p class="hint"><span>备注</span>${esc(notes)}</p>` : '';
}

function deductItem(it) {
  const q = (t) => `「<span lang="ja">${esc(t)}</span>」`;
  const what = it.type === 'miss' ? `漏了${q(it.want)}` : it.type === 'extra' ? `多了${q(it.got)}` : `${q(it.want)}识别成了${q(it.got)}`;
  const note = it.spelling ? '<small>可能只是写法不同（汉字 / 假名 / 数字），不一定是说错了</small>' : '';
  return `<li><b class="cost">−${it.cost || '<1'}</b><span>${what}${note}</span></li>`;
}

// What recognition heard and its score; with the sentence `s` (null while the
// answer is still hidden), also where the points went.
function heardHtml(text, s) {
  if (!text) return '<div class="heard">没听清，再说一次试试？</div>';
  if (!s) return `<div class="heard"><span class="tag">你说的</span><span lang="ja">${esc(text)}</span></div>`;
  const r = scoreSpeech(text, s);
  const shown = r.items.slice(0, 8);
  return `
    <div class="heard">
      <div><span class="tag">识别到</span><span lang="ja">${esc(text)}</span>${scoreTag(r.value)}</div>
      ${r.items.length ? `
        <div class="diff-orig"><span class="tag">原句</span><span lang="ja">${rubyHtml(s.ja, '', { marks: r.marks })}</span></div>
        <ul class="deduct">${shown.map(deductItem).join('')}${r.items.length > shown.length ? `<li class="muted">还有 ${r.items.length - shown.length} 处</li>` : ''}</ul>`
        : '<p class="deduct-ok">全部对上了 💯</p>'}
      <details class="calc"><summary>分数怎么算</summary>
        <p>对上的字数 ${r.lcs} × 2 ÷（原句 ${r.la} 字 + 识别到 ${r.lb} 字）× 100 = ${r.value} 分。原句里标红的是没对上的部分。</p>
        <p>每一项前面的分数：只把这一处改对，能多得几分。</p>
        <p>不算分的：标点、空格、〇〇。片假名和平假名、3 和「三」算一样；读音提示里有读音的词，识别成汉字或假名都算对。</p>
      </details>
    </div>`;
}

// While the 🎤 button is held: the text recognized so far.
const liveHtml = (t) => `<div class="heard live"><span class="tag">${t.holding ? '正在听' : '识别中'}</span><span id="live-text" lang="ja">${esc(t.live || '…')}</span></div>`;

function micLabel(t, idle) {
  if (t.holding) return '🎤 松手结束';
  if (t.finishing) return '识别中…';
  if (t.listening) return '正在听…';
  return idle;
}

const HOLD_HINT = '短按：说完自动停 · 长按：按住一直听，松手结束';

// ---------- rendering

function render() {
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  const views = { test: viewTest, shadow: viewShadow, library: viewLibrary, settings: viewSettings };
  const main = $('#main');
  main.innerHTML = views[state.tab]();
  main.classList.toggle('swipeable', state.tab === 'shadow');
  if (state.tab === 'library') renderLibList();
  if (state.tab === 'settings' && isNative) checkNativeVoice();
  markPlaying();
}

async function checkNativeVoice() {
  const ok = await speech.nativeJapaneseSupported();
  const el = $('#native-voice-status');
  if (!el) return;
  el.innerHTML = ok
    ? '<div class="msg ok">日语语音可以用。</div>'
    : `<div class="warn">没找到日语语音。${NATIVE_VOICE_HELP}</div>`;
}

function viewEmpty() {
  return `
  <div class="card empty">
    <div class="big-ico">📭</div>
    <h2>还没有句子</h2>
    <p class="muted">去「导入·设置」从 GitHub 同步千句帐，或者粘贴句子。也可以先用示例句试一试。</p>
    <div class="actions">
      <button class="btn" data-action="load-demo">用示例句试试</button>
      <button class="btn primary" data-action="goto" data-tab="settings">去导入</button>
    </div>
  </div>`;
}

// ----- 测试: each day, the sentences that arrived that day

const md = (day) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
const dayLabel = (day) => (day === store.today() ? '今天' : md(day));

function newCur() {
  return { shownAt: performance.now(), hidden: false, pressAt: 0, seconds: null, tries: [], texts: [], miss: false, revealed: false, result: null, listening: false, holding: false, finishing: false, live: '' };
}

const currentQuiz = () => {
  const run = state.quiz.run;
  return run && run.i < run.ids.length ? store.getSentence(run.ids[run.i]) : null;
};

// What a day's test asks. Today: the sentences set to 熟练 today first, then
// the ones that arrived today. Earlier days: the ones that arrived that day.
function quizPool(day) {
  if (day !== store.today()) return store.sentencesAddedOn(day);
  const mastered = store.masteredOn(day);
  const ids = new Set(mastered.map((s) => s.id));
  return [...mastered, ...store.sentencesAddedOn(day).filter((s) => !ids.has(s.id))];
}

// When the sentence was set to 熟练 today, or ''.
const markedToday = (id) => {
  const m = store.getMastered(id);
  return m && m.day === store.today() ? m.at : '';
};

// Days with something to test, newest first: [{ day, n }].
function quizDays() {
  const t = store.today();
  const days = store.addedDays().filter((d) => d.day !== t);
  const n = quizPool(t).length;
  return n ? [{ day: t, n }, ...days] : days;
}

// The batch the home page offers: the chosen day, else today, else the newest day.
function quizDay() {
  const days = quizDays();
  if (state.quiz.day && days.some((d) => d.day === state.quiz.day)) return state.quiz.day;
  return days[0]?.day || store.today();
}

// Today's 熟练 sentences against the round size: the 0–50 bar.
function masteredBar() {
  const size = store.getSettings().testSize;
  const n = store.masteredOn(store.today()).length;
  return `
  <div class="mastered-bar ${n >= size ? 'full' : ''}">
    <div class="mb-top"><span>今天标了「熟练」、加进测试的</span><b>${n} / ${size}</b></div>
    <div class="progress"><i style="width:${Math.min(100, Math.round((n / size) * 100))}%"></i></div>
  </div>`;
}

function viewTest() {
  if (!store.getSentences().length) return viewEmpty();
  const run = state.quiz.run;
  if (!run) return viewTestHome();
  if (run.i >= run.ids.length) return viewTestDone();
  return viewTestCard();
}

const RULES = `
  <details class="calc rules"><summary>评分规则</summary>
    <p><b>准确度</b>：和跟读打分一样，比对你说的和原句，0–100 分。</p>
    <p><b>反应</b>：从出现中文到按下 🎤，${REACT.FREE} 秒内不扣分，${REACT.FREE}–${REACT.SLOW} 秒扣 ${REACT.SLOW_COST} 分，超过 ${REACT.SLOW} 秒扣 ${REACT.LATE_COST} 分。App 切到后台过就不计时。</p>
    <p><b>重说</b>：第一次没到 ${PASS} 分，可以再说一次，第二次扣 ${RETRY_COST} 分，算两次里高的那次。</p>
    <p><b>不会</b>：直接看答案，这句 0 分。</p>
    <p>一句 ${PASS} 分以上算过关。整轮看平均分：S ≥ 90，A ≥ 80，B ≥ 70，C ≥ 60，其余 D。</p>
    <p>手机不能语音识别时，看完答案自己评：说对了 ${SELF.good}，差一点 ${SELF.close}，不会 ${SELF.miss}。</p>
  </details>`;

function viewTestHome() {
  const st = store.getSettings();
  const t = store.today();
  const days = quizDays();
  const day = quizDay();
  const pool = quizPool(day);
  const fresh = store.sentencesAddedOn(day).length;
  const size = Math.min(st.testSize, pool.length);
  const testedToday = pool.filter((s) => store.getTest(s.id)?.day === t).length;
  const roundsToday = store.getRounds().filter((r) => r.on === t);
  const best = roundsToday.length ? Math.max(...roundsToday.map((r) => r.avg)) : null;
  const history = store.getRounds().slice(-5).reverse();
  const gh = store.getGithub();
  const noneToday = !days.some((d) => d.day === t);
  return `
  <section class="card stats">
    <div class="stat"><b>${fresh}</b><span>${day === t ? '今天新加' : `${md(day)} 新加`}</span></div>
    <div class="stat"><b>${testedToday}</b><span>今天测过</span></div>
    <div class="stat"><b>${best ?? '–'}</b><span>今天最好平均分</span></div>
  </section>
  ${days.length > 1 ? `<div class="chips" role="group" aria-label="选哪天加的句子">${days.slice(0, 7).map((d) => `
    <button class="chip ${d.day === day ? 'on' : ''}" data-action="quiz-day" data-v="${d.day}">${dayLabel(d.day)}<small>${d.n}</small></button>`).join('')}
  </div>` : ''}
  ${noneToday && day === days[0]?.day ? `<p class="muted">今天还没有新句子，也还没有标「熟练」的，先测最近一批（${md(day)} 加的）。</p>` : ''}
  ${day === t ? `
  <section class="card plan">
    ${masteredBar()}
    <p class="muted">跟读时标成「熟练」的句子会自动加进今天的测试，排在最前面；不够 ${st.testSize} 句的，用今天新加的句子补上。</p>
  </section>` : ''}
  <button class="btn primary big" data-action="quiz-start" ${size ? '' : 'disabled'}>${size ? `开始测试（${size} 句）` : '这天没有句子'}</button>
  <p class="muted">测法：看中文 → 按 🎤 说出日语 → 自动打分、显示答案。一轮最多 ${st.testSize} 句，先出还没测过的（标了「熟练」的排最前），再出上次分低的。</p>
  ${RULES}
  ${history.length ? `
  <h3 class="sub">最近的成绩</h3>
  <ul class="rounds">${history.map((r) => `
    <li><span class="grade-chip g${r.grade}">${r.grade}</span><span>${fmtTime(r.at)}${r.retry ? ' · 错题' : ''}</span><span class="muted">${md(r.day)} 的句子 · ${r.n} 句 · 平均 ${r.avg} · 过关 ${r.pass}</span></li>`).join('')}
  </ul>` : ''}
  ${gh.token ? `<div class="row"><button class="btn small" data-action="gh-sync-quick">↻ 从 GitHub 同步</button>${gh.lastSync ? `<span class="muted">上次 ${fmtTime(gh.lastSync)}</span>` : ''}</div>` : ''}`;
}

function quizStart(ids, { retry = false } = {}) {
  const day = quizDay();
  const list = ids || pickRound(quizPool(day), { size: store.getSettings().testSize, today: store.today(), getTest: store.getTest, markedAt: markedToday });
  if (!list.length) return;
  state.quiz.run = { day, ids: list, i: 0, results: [], retry, cur: newCur() };
  render();
  window.scrollTo(0, 0);
}

function quizPress(cur) {
  if (cur.pressAt) return;
  cur.pressAt = performance.now();
  cur.seconds = cur.hidden ? null : Math.round((cur.pressAt - cur.shownAt) / 100) / 10;
}

function partsHtml(r) {
  if (r.skipped) return '<li>点了「不会」</li>';
  if (r.self) return `<li>自评：${{ good: '说对了', close: '差一点', miss: '不会' }[r.self]}</li>`;
  return [
    `<li>准确度 <b>${r.acc}</b>${r.tries > 1 ? `（第 ${r.used + 1} 次）` : ''}</li>`,
    `<li>反应 ${r.seconds == null ? '没计时' : `${r.seconds} 秒`}${r.react ? ` <b class="cost">−${r.react}</b>` : '，不扣分'}</li>`,
    r.retry ? `<li>重说 <b class="cost">−${r.retry}</b></li>` : '',
  ].join('');
}

function viewTestCard() {
  const run = state.quiz.run;
  const s = currentQuiz();
  if (!s) {
    quizNext(true);
    return viewTest();
  }
  const cur = run.cur;
  const n = run.ids.length;
  const r = cur.result;
  const sr = speech.srSupported;
  const last = run.i === n - 1;

  let feedback = '';
  if (cur.holding || cur.finishing) feedback = liveHtml(cur);
  else if (cur.miss && !cur.revealed) feedback = '<div class="heard">没听清，再说一次试试？（这次不算）</div>';
  else if (!cur.revealed && cur.tries.length) {
    feedback = `<div class="heard"><div><span class="tag">第 ${cur.tries.length} 次</span><span lang="ja">${esc(cur.texts.at(-1))}</span>${scoreTag(cur.tries.at(-1))}</div>
      <p class="muted">没到 ${PASS} 分。可以再说一次（扣 ${RETRY_COST} 分，算高的那次），或者直接看答案。</p></div>`;
  }

  const answer = cur.revealed ? `
    <div class="answer">
      <p class="ja" lang="ja">${jaHtml(s)}</p>
      ${hintHtml(s)}
      <div class="row">
        <button class="btn small" data-action="speak">▶ 朗读</button>
        <button class="btn small" data-action="speak-slow">慢速</button>
      </div>
    </div>
    ${r ? `
    <div class="quiz-score">
      <div class="qs-num ${r.value >= PASS ? 'good' : r.value >= 60 ? 'mid' : 'low'}"><b>${r.value}</b><span>本句得分</span></div>
      <ul class="qs-parts">${partsHtml(r)}</ul>
    </div>
    ${r.text ? heardHtml(r.text, s) : ''}` : ''}` : '<p class="prompt">看着中文，直接用日语说出来</p>';

  let buttons;
  if (cur.revealed && r) {
    buttons = `<button class="btn" data-action="to-shadow" data-id="${esc(s.id)}">去跟读</button>
      <button class="btn primary" data-action="quiz-next">${last ? '看结果' : '下一句'}</button>`;
  } else if (cur.revealed) { // no speech recognition: rate yourself
    buttons = `<div class="self3">
      <button class="btn bad" data-action="quiz-self" data-v="miss">不会</button>
      <button class="btn" data-action="quiz-self" data-v="close">差一点</button>
      <button class="btn ok" data-action="quiz-self" data-v="good">说对了</button></div>`;
  } else if (sr) {
    const again = cur.tries.length > 0;
    buttons = `<button class="btn hold-btn ${cur.holding ? 'holding' : ''} ${again ? '' : 'primary'}" data-action="quiz-listen" data-hold="qz" ${cur.listening && !cur.holding ? 'disabled' : ''}>${micLabel(cur, again ? `🎤 再说一次（−${RETRY_COST}）` : '🎤 说出日语')}</button>
      ${again ? '<button class="btn" data-action="quiz-reveal">看答案</button>' : '<button class="btn bad" data-action="quiz-skip">不会</button>'}`;
  } else {
    buttons = '<button class="btn bad" data-action="quiz-skip">不会</button><button class="btn primary" data-action="quiz-reveal">显示答案</button>';
  }

  return `
  <div class="session-top"><span>第 ${run.i + 1} / ${n} 句${run.retry ? ' · 错题重测' : ''}</span><button class="btn small ghost" data-action="quiz-quit">结束</button></div>
  <div class="progress"><i style="width:${Math.round((run.i / n) * 100)}%"></i></div>
  <article class="card flash">
    <div class="meta"><span>${esc(s.section || '')}</span><span>${esc(labelId(s))}</span></div>
    <p class="zh" lang="zh-CN">${esc(s.zh || '（没有中文）')}</p>
    ${feedback}
    ${answer}
  </article>
  <div class="actions">${buttons}</div>
  ${sr && !cur.revealed ? `<p class="muted center hold-hint">🎤 ${HOLD_HINT}</p>` : ''}
  <p class="muted center kbd-hint">键盘：回车 下一句</p>`;
}

function viewTestDone() {
  const run = state.quiz.run;
  const sum = roundSummary(run.results);
  const sorted = [...run.results].sort((a, b) => a.value - b.value);
  const wrong = run.results.filter((r) => r.value < PASS);
  return `
  <div class="card done">
    <div class="grade-big g${sum.grade}">${sum.grade}</div>
    <h2>${GRADE_WORDS[sum.grade]}</h2>
    <p class="muted">${sum.n} 句 · 平均 ${sum.avg} 分 · 过关 ${sum.pass} 句（${PASS} 分以上）</p>
  </div>
  <div class="actions">
    ${wrong.length ? `<button class="btn primary" data-action="quiz-retry">错题重测（${wrong.length} 句）</button>` : ''}
    <button class="btn ${wrong.length ? '' : 'primary span2'}" data-action="quiz-home">回到测试首页</button>
  </div>
  <h3 class="sub">这一轮的句子（分低的在前）</h3>
  <ul class="results">${sorted.map((r) => {
    const s = store.getSentence(r.id);
    if (!s) return '';
    return `
    <li class="item">
      <div class="item-top"><span>${esc(labelId(s))}</span>${scoreTag(r.value)}</div>
      <p class="zh" lang="zh-CN">${esc(s.zh)}</p>
      <p class="ja" lang="ja">${jaHtml(s)}</p>
      <div class="row"><button class="btn small" data-action="speak-id" data-id="${esc(s.id)}">▶ 朗读</button><button class="btn small" data-action="to-shadow" data-id="${esc(s.id)}">去跟读</button></div>
    </li>`;
  }).join('')}</ul>`;
}

async function quizListen() {
  const cur = state.quiz.run?.cur;
  const s = currentQuiz();
  if (!cur || !s || cur.listening || cur.revealed) return;
  quizPress(cur);
  Object.assign(cur, { listening: true, miss: false });
  hush();
  speech.stop();
  render();
  let text = null;
  try {
    text = await speech.listen();
  } catch (e) {
    toast(e.message);
  }
  finishQuizListen(cur, s, text);
}

function finishQuizListen(cur, s, text) {
  Object.assign(cur, { listening: false, holding: false, finishing: false, live: '' });
  if (state.quiz.run?.cur !== cur || cur.revealed) return; // moved on meanwhile
  if (text) {
    cur.texts.push(text);
    cur.tries.push(scoreSpeech(text, s).value);
    if (cur.tries.at(-1) >= PASS || cur.tries.length >= 2) return quizReveal();
  } else cur.miss = true;
  if (state.tab === 'test') render();
}

function quizFinalize(cur, extra = {}) {
  const run = state.quiz.run;
  const s = currentQuiz();
  if (!run || !s || cur.result) return;
  const sc = sentenceScore({ tries: cur.tries, seconds: cur.seconds, ...extra });
  cur.result = { id: s.id, ...sc, seconds: cur.seconds, tries: cur.tries.length, text: sc.used >= 0 ? cur.texts[sc.used] : '', skipped: !!extra.skipped, self: extra.self || null };
  store.recordTest(s.id, sc.value);
  run.results.push(cur.result);
}

function quizReveal() {
  const cur = state.quiz.run?.cur;
  const s = currentQuiz();
  if (!cur || !s || cur.revealed) return;
  cancelHold();
  cur.revealed = true;
  if (speech.srSupported) quizFinalize(cur, cur.tries.length ? {} : { skipped: true });
  if (state.tab === 'test') render();
  if (store.getSettings().autoPlay) say(s.ja);
}

function quizSkip() {
  const cur = state.quiz.run?.cur;
  if (!cur || cur.revealed) return;
  cancelHold();
  quizFinalize(cur, { skipped: true });
  quizReveal();
}

function quizSelf(kind) {
  const cur = state.quiz.run?.cur;
  if (!cur || !cur.revealed || cur.result) return;
  quizFinalize(cur, { self: kind });
  quizNext();
}

// silent: called while drawing, for a sentence that was deleted by a sync.
function quizNext(silent = false) {
  const run = state.quiz.run;
  if (!run || run.i >= run.ids.length) return;
  if (!silent && !run.cur.result) return;
  speech.stop();
  run.i++;
  while (run.i < run.ids.length && !store.getSentence(run.ids[run.i])) run.i++;
  run.cur = newCur();
  if (run.i >= run.ids.length && run.results.length) {
    store.recordRound({ day: run.day, on: store.today(), ...roundSummary(run.results), retry: run.retry, at: new Date().toISOString() });
  }
  if (!silent) {
    render();
    window.scrollTo(0, 0);
  }
}

function quizQuit() {
  const run = state.quiz.run;
  if (run && run.i < run.ids.length && run.results.length && !confirm('结束这一轮测试？已经测过的句子，分数会保留。')) return;
  cancelHold();
  speech.stop();
  state.quiz.run = null;
  render();
}

// ----- shadowing

// The sentences prev/next steps through: those at the chosen 熟练度, plus the
// current one (so rating it doesn't make it jump away).
function shadowNav() {
  const sh = state.shadow;
  const match = levelMatch(sh.level);
  return store.getSentences().filter((s) => s.id === sh.id || match(s));
}

function currentShadow() {
  const sh = state.shadow;
  let s = sh.id && store.getSentence(sh.id);
  if (!s) {
    s = store.getSentences().find(levelMatch(sh.level)) || null;
    sh.id = s ? s.id : null;
  }
  return s;
}

function viewShadow() {
  if (!store.getSentences().length) return viewEmpty();
  const sh = state.shadow;
  const chips = levelChips(sh.level, 'sh-level');
  const s = currentShadow();
  if (!s) {
    return `${chips}
    <div class="card empty"><p class="muted">「${LEVELS[Number(sh.level)] || ''}」这一档还没有句子。跟读时在下面的「熟练度」给句子分档，这里就能只练某一档。</p></div>`;
  }
  if (sh.editing && sh.editing.id === s.id) return editorHtml(s);
  const st = store.getSettings();
  const list = shadowNav();
  const idx = list.findIndex((x) => x.id === s.id);
  const hidden = sh.hideJa && !sh.peek;
  const lv = store.getLevel(s.id);
  const sc = store.getScore(s.id);
  const heard = sh.heard && sh.heard.id === s.id ? sh.heard : null;
  const mine = recorder.lastRecording();
  const hasMine = !!mine && mine.id === s.id;
  const busy = sh.looping || sh.listening || sh.recording;
  const units = hidden ? null : wordUnits(s.ja, s.hint, s.gloss);
  const w = units && sh.word && sh.word.id === s.id && units[sh.word.i] ? sh.word : null;
  return `
  ${chips}
  <div class="shadow-nav">
    <button class="btn small" data-action="sh-move" data-d="-1" ${idx <= 0 ? 'disabled' : ''}>‹ 上一句</button>
    <select data-change="sh-pick" aria-label="选句子">
      ${list.map((x) => `<option value="${esc(x.id)}" ${x.id === s.id ? 'selected' : ''}>${esc(labelId(x))} ${esc(x.ja.slice(0, 20))}</option>`).join('')}
    </select>
    <button class="btn small" data-action="sh-move" data-d="1" ${idx >= list.length - 1 ? 'disabled' : ''}>下一句 ›</button>
  </div>
  <article class="card flash">
    <div class="meta"><span>${esc(s.section || '')}</span><span>${esc(labelId(s))}</span>${levelBadge(lv)}${s.edited ? '<span class="badge due">改过</span>' : ''}<button class="btn small ghost meta-edit" data-action="sh-edit">✎ 修改</button></div>
    <p class="zh" lang="zh-CN">${esc(s.zh)}</p>
    <p class="ja ${hidden ? 'masked' : 'words'}" lang="ja" data-action="sh-peek">${hidden ? jaHtml(s) : wordsHtml(s.ja, s.hint, units, { ruby: st.furigana, active: w ? w.i : -1 })}</p>
    ${hidden ? '' : hintHtml(s)}
    ${sh.hideJa ? `<p class="muted">${hidden ? '点模糊的日语可以偷看一眼' : '再点一下日语就藏起来'}</p>` : ''}
    ${sh.holding || sh.finishing ? liveHtml(sh) : heard ? heardHtml(heard.text, s) : ''}
  </article>

  <div class="counter">${counterHtml(s.id)}</div>
  <div class="actions">
    <button class="btn" data-action="sh-play" ${busy ? 'disabled' : ''}>▶ 播放一次</button>
    <button class="btn ${sh.looping ? 'active' : 'primary'}" data-action="sh-loop" ${sh.listening || sh.recording ? 'disabled' : ''}>${sh.looping ? '■ 停止' : '🔁 循环跟读'}</button>
    <button class="btn" data-action="sh-plus">+1 遍</button>
    <button class="btn" data-action="sh-hide">${sh.hideJa ? '显示日语' : '隐藏日语'}</button>
  </div>

  <section class="card tools">
    <div class="tool">
      <span class="tool-label">熟练度</span>
      <div class="seg">${[1, 2, 3].map((v) => `<button class="seg-btn lv${v} ${lv === v ? 'on' : ''}" data-action="set-level" data-v="${v}">${LEVELS[v]}</button>`).join('')}</div>
    </div>
    ${masteredBar()}
    ${speech.srSupported ? `
    <div class="tool">
      <span class="tool-label">发音打分</span>
      <div class="tool-body">
        <button class="btn small hold-btn ${sh.holding ? 'holding' : ''}" data-action="sh-listen" data-hold="sh" ${busy && !sh.holding ? 'disabled' : ''}>${micLabel(sh, '🎤 读一遍打分')}</button>
        <span class="muted">${sc ? `最高 ${sc.best} 分 · 上次 ${sc.last} 分` : '还没打过分'}</span>
      </div>
      <p class="muted tool-hint">${HOLD_HINT}</p>
    </div>` : ''}
    ${recorder.recSupported ? `
    <div class="tool">
      <span class="tool-label">录音</span>
      <div class="tool-body">
        <button class="btn small ${sh.recording ? 'rec-on' : ''}" data-action="sh-rec" ${sh.looping || sh.listening ? 'disabled' : ''}>${sh.recording ? '■ 停止 <span id="rec-time">0:00</span>' : '● 录音'}</button>
        <button class="btn small" data-action="sh-mine" ${hasMine && !busy ? '' : 'disabled'}>▶ 听我的</button>
        <button class="btn small" data-action="sh-compare" ${hasMine && !busy ? '' : 'disabled'}>⇄ 原音 + 我的</button>
      </div>
    </div>` : ''}
    <p class="muted tools-note">打分：手机把你读的话识别成文字，和原句比对。录音只保留最近一次。</p>
  </section>

  <label class="field"><span>速度</span>
    <div class="range-row"><input type="range" min="0.5" max="1.3" step="0.05" value="${st.rate}" data-setting="rate"><output data-out="rate">${st.rate.toFixed(2)}x</output></div>
  </label>
  ${voiceWarning()}
  <p class="muted">单个练词：点句子里的词，会单独读这个词，还能看意思、循环听、给这个词打分。</p>
  <p class="muted">换句：点「上一句 / 下一句」，或者在屏幕中间左右滑：向左滑下一句，向右滑上一句。</p>
  <p class="muted">循环跟读：播放一遍，停下来留时间给你跟着说，再播放下一遍，每轮自动 +1 遍。先看着日语跟读，熟了再点「隐藏日语」。</p>
  ${w ? wordSheet(units[w.i], w) : ''}`;
}

// ----- change a sentence on this device (the 千句帐 file stays as it is)

function editorHtml(s) {
  const d = state.shadow.editing;
  const orig = store.getOriginal(s.id) || s;
  return `
  <article class="card editor">
    <div class="meta"><span>${esc(s.section || '')}</span><span>${esc(labelId(s))}</span><span class="badge new">修改中</span></div>
    <label class="field"><span>日语</span><textarea data-draft="ja" lang="ja" rows="3">${esc(d.ja)}</textarea></label>
    <label class="field"><span>中文</span><textarea data-draft="zh" lang="zh-CN" rows="2">${esc(d.zh)}</textarea></label>
    <details>
      <summary>读音提示、词义（新写的汉字词可以在这里补上）</summary>
      <label class="field"><span>读音提示：写成「語（よみ）」，用「、」隔开</span><textarea data-draft="hint" lang="ja" rows="3">${esc(d.hint)}</textarea></label>
      <label class="field"><span>词义：写成「語＝意思」，用「；」隔开</span><textarea data-draft="gloss" lang="ja" rows="4">${esc(d.gloss)}</textarea></label>
    </details>
    ${s.edited ? `<p class="muted orig">千句帐里的原句：<span lang="ja">${esc(orig.ja)}</span></p>` : ''}
    <div class="actions">
      <button class="btn" data-action="sh-edit-cancel">取消</button>
      <button class="btn primary" data-action="sh-edit-save">保存</button>
    </div>
    ${s.edited ? '<button class="btn small bad" data-action="sh-edit-reset">恢复成千句帐里的原句</button>' : ''}
    <p class="muted">只改这台设备上的这一句，之后同步也不会被覆盖；测试、打分、点词都按改好的来。想让千句帐也改过来：去「导入·设置」→「改过的句子」，复制给小克。</p>
  </article>`;
}

function startEdit() {
  const s = currentShadow();
  if (!s) return;
  cancelHold();
  stopLoop();
  stopMedia();
  closeWord();
  state.shadow.editing = { id: s.id, ja: s.ja, zh: s.zh || '', hint: s.hint || '', gloss: s.gloss || '' };
  render();
  window.scrollTo(0, 0);
}

function saveEdit() {
  const d = state.shadow.editing;
  const s = d && store.getSentence(d.id);
  if (!s) return;
  const ja = d.ja.trim();
  if (!ja) return toast('日语不能是空的');
  // Readings and meanings of words that are gone from the sentence go too.
  store.setEdit(s.id, { ja, zh: d.zh.trim(), hint: pruneHint(ja, d.hint.trim()), gloss: pruneGloss(ja, d.gloss.trim()) });
  state.shadow.editing = null;
  state.shadow.heard = null;
  render();
  toast(store.getSentence(s.id).edited ? '改好了（只改了这台设备上的）' : '和千句帐里的一样，没有改动');
}

function editsText() {
  const list = store.getEdits();
  const lines = [`千句跟读里改过的句子（${list.length} 句）：`];
  for (const e of list) {
    const o = e.orig || {};
    lines.push('', e.id);
    if (e.ja != null) lines.push(`日语原句：${o.ja || ''}`, `日语改成：${e.ja}`);
    if (e.zh != null) lines.push(`中文原句：${o.zh || ''}`, `中文改成：${e.zh}`);
    if (e.hint != null) lines.push(`读音提示改成：${e.hint}`);
    if (e.gloss != null) lines.push(`词义改成：${e.gloss}`);
  }
  return lines.join('\n');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

function editsSection() {
  const list = store.getEdits();
  if (!list.length) return '';
  return `
  <section class="card">
    <h2>改过的句子（${list.length}）</h2>
    <p class="muted">这些句子是在这台设备上改的，同步不会覆盖。复制给小克，等千句帐也改好、再同步之后，这里会自动清掉。</p>
    <ul class="edits">${list.map((e) => `
      <li><b>${esc(e.id)}</b><span lang="ja">${esc(e.orig?.ja || '')}</span><span class="arrow">→ <span lang="ja">${esc(e.ja ?? e.orig?.ja ?? '')}</span></span>${e.zh != null ? `<span class="muted">中文：${esc(e.zh)}</span>` : ''}</li>`).join('')}
    </ul>
    <div class="row"><button class="btn small primary" data-action="copy-edits">复制给小克</button></div>
  </section>`;
}

// ----- tap a word in the 跟读 sentence: hear it alone, see what it means

function wordSheet(u, w) {
  const heard = w.heard
    ? `<div class="heard">${w.heard.text ? `<span class="tag">识别到</span><span lang="ja">${esc(w.heard.text)}</span>${scoreTag(w.heard.value)}` : '没听清，再说一次试试？'}</div>`
    : '';
  const kindNote = u.kind === 'basic' ? '<span class="tag">常用小词</span>' : '';
  return `
  <div class="word-sheet" role="dialog" aria-label="单词">
    <div class="ws-head">
      <div class="ws-title"><span class="ws-word" lang="ja">${esc(u.word)}</span>${u.reading ? `<span class="ws-read" lang="ja">${esc(u.reading)}</span>` : ''}</div>
      <button class="btn small ghost" data-action="word-close" aria-label="关闭">✕</button>
    </div>
    <p class="ws-mean">${kindNote}${u.meaning ? esc(u.meaning) : '<span class="muted">这个词还没有释义。</span>'}</p>
    <div class="ws-btns">
      <button class="btn" data-action="word-say">▶ 读这个词</button>
      <button class="btn" data-action="word-slow">慢速</button>
      <button class="btn ${w.looping ? 'active' : ''}" data-action="word-loop" ${w.listening ? 'disabled' : ''}>${w.looping ? `■ 停止（${w.n} 遍）` : '🔁 循环'}</button>
      ${speech.srSupported ? `<button class="btn" data-action="word-listen" ${w.listening || w.looping ? 'disabled' : ''}>${w.listening ? '正在听…' : '🎤 跟读打分'}</button>` : ''}
    </div>
    ${heard}
    <a class="ws-dict" href="https://cjjc.weblio.jp/content/${encodeURIComponent(u.word)}" target="_blank" rel="noopener">在 Weblio 日中词典里查 ›</a>
  </div>`;
}

const currentWord = () => {
  const s = currentShadow();
  const w = state.shadow.word;
  if (!s || !w || w.id !== s.id) return null;
  return wordUnits(s.ja, s.hint, s.gloss)[w.i] || null;
};

let wordToken = 0;
function stopWordLoop() {
  wordToken++;
  const w = state.shadow.word;
  if (w?.looping) {
    w.looping = false;
    speech.stop();
  }
}

function sayWord(slow = false) {
  const u = currentWord();
  if (!u) return null;
  return say(u.reading || u.word, slow);
}

function openWord(i) {
  const s = currentShadow();
  if (!s) return;
  const same = state.shadow.word && state.shadow.word.id === s.id && state.shadow.word.i === i;
  stopLoop();
  stopMedia();
  if (!same) state.shadow.word = { id: s.id, i, looping: false, n: 0, listening: false, heard: null };
  render();
  sayWord();
}

function closeWord() {
  stopWordLoop();
  state.shadow.word = null;
}

// Says the word, waits about as long as it took (times the 跟读 pause setting), again and again.
async function wordLoop() {
  const w = state.shadow.word;
  if (!w) return;
  if (w.looping) {
    stopWordLoop();
    render();
    return;
  }
  stopLoop();
  stopMedia();
  const my = ++wordToken;
  Object.assign(w, { looping: true, n: 0, heard: null });
  render();
  const alive = () => w.looping && my === wordToken && state.shadow.word === w;
  while (alive()) {
    const t0 = performance.now();
    const ok = await sayWord();
    if (!alive() || ok === false) break;
    if (ok === null) {
      await sleep(300);
      continue;
    }
    await sleep(Math.max(1000, (performance.now() - t0) * store.getSettings().gapFactor));
    if (!alive()) break;
    w.n++;
    const b = $('[data-action="word-loop"]');
    if (b) b.textContent = `■ 停止（${w.n} 遍）`;
  }
  if (my === wordToken && state.shadow.word === w) {
    w.looping = false;
    if (state.tab === 'shadow') render();
  }
}

// Say just the word; scored against the word alone.
async function wordListen() {
  const w = state.shadow.word;
  const u = currentWord();
  if (!w || !u || w.listening) return;
  stopWordLoop();
  stopMedia();
  hush();
  Object.assign(w, { listening: true, heard: null });
  render();
  let text = null;
  try {
    text = await speech.listen();
  } catch (e) {
    toast(e.message);
  }
  w.listening = false;
  if (state.shadow.word !== w) return;
  const target = { ja: u.word, hint: u.reading ? `${u.word}（${u.reading}）` : '' };
  w.heard = { text: text || '', value: text ? scoreSpeech(text, target).value : null };
  if (state.tab === 'shadow') render();
}

function counterHtml(id) {
  const target = store.getSettings().shadowTarget || 100;
  const reps = store.getReps(id);
  return `<div class="progress"><i style="width:${Math.min(100, Math.round((reps / target) * 100))}%"></i></div>
    <div class="count"><b>${reps}</b> / ${target} 遍</div>`;
}

function updateShadowCounter() {
  const el = $('.counter');
  const s = currentShadow();
  if (el && s) el.innerHTML = counterHtml(s.id);
}

function stopLoop() {
  state.shadow.looping = false;
  loopToken++;
  speech.stop();
}

// Recording, playback of it, and TTS all stop before anything else makes a sound.
let recTimer = 0;

function afterRecordStop() {
  clearInterval(recTimer);
  state.shadow.recording = false;
  if (state.tab === 'shadow') render();
}

function stopMedia() {
  stopWordLoop();
  recorder.stopPlayback();
  if (recorder.isRecording()) recorder.stop().then(afterRecordStop);
}

async function toggleRecord() {
  const sh = state.shadow;
  if (sh.recording) {
    const r = await recorder.stop();
    afterRecordStop();
    if (r && state.tab === 'shadow' && currentShadow()?.id === r.id) playMine();
    return;
  }
  const s = currentShadow();
  if (!s) return;
  stopLoop();
  hush();
  try {
    await recorder.start(s.id, {
      onAutoStop: () => {
        afterRecordStop();
        toast('录满 30 秒，自动停了');
      },
    });
  } catch (e) {
    toast(e.message);
    return;
  }
  sh.recording = true;
  const t0 = Date.now();
  clearInterval(recTimer);
  recTimer = setInterval(() => {
    const el = $('#rec-time');
    const sec = Math.floor((Date.now() - t0) / 1000);
    if (el) el.textContent = `${Math.floor(sec / 60)}:${pad(sec % 60)}`;
  }, 250);
  render();
}

async function playMine() {
  const s = currentShadow();
  const r = recorder.lastRecording();
  if (!s || !r || r.id !== s.id) return;
  hush();
  speech.stop();
  if ((await recorder.play(r)) === false) toast('录音放不出来，再录一次试试。');
}

async function compareWithOriginal() {
  const s = currentShadow();
  const r = recorder.lastRecording();
  if (!s || !r || r.id !== s.id) return;
  recorder.stopPlayback();
  const ok = await say(s.ja);
  if (ok === null || state.tab !== 'shadow' || state.shadow.id !== s.id) return;
  await sleep(400);
  if (state.tab === 'shadow' && state.shadow.id === s.id && !state.shadow.looping && !state.shadow.recording) {
    if ((await recorder.play(r)) === false) toast('录音放不出来，再录一次试试。');
  }
}

async function shadowListen() {
  const sh = state.shadow;
  const s = currentShadow();
  if (!s || sh.listening) return;
  stopLoop();
  stopMedia();
  hush();
  sh.listening = true;
  sh.heard = null;
  render();
  let text = null;
  try {
    text = await speech.listen();
  } catch (e) {
    toast(e.message);
  }
  finishShadowListen(s, text);
}

function finishShadowListen(s, text) {
  const sh = state.shadow;
  if (text) store.recordScore(s.id, scoreSpeech(text, s).value);
  Object.assign(sh, { listening: false, holding: false, finishing: false, live: '' });
  if (text != null && sh.id === s.id) sh.heard = { id: s.id, text };
  if (state.tab === 'shadow') render();
}

// ----- press and hold the 🎤 button: listen until the finger lifts

let hold = null; // { kind: 'sh' | 'qz', s, target, ctrl, error }

function holdBegin(kind) {
  if (hold) return;
  const target = kind === 'sh' ? state.shadow : state.quiz.run?.cur;
  const s = kind === 'sh' ? currentShadow() : currentQuiz();
  if (!target || !s || target.listening) return;
  if (kind === 'sh') {
    stopLoop();
    stopMedia();
  } else {
    if (target.revealed) return;
    quizPress(target);
    target.miss = false;
    speech.stop();
  }
  hush();
  Object.assign(target, { listening: true, holding: true, finishing: false, live: '', heard: null });
  navigator.vibrate?.(12);
  render();
  const h = { kind, s, target };
  h.ctrl = speech.holdStart((t) => {
    target.live = t;
    const el = $('#live-text');
    if (el && hold === h) el.textContent = t;
  }).catch((e) => {
    h.error = e;
    return null;
  });
  hold = h;
}

async function holdEnd() {
  const h = hold;
  if (!h) return;
  hold = null;
  Object.assign(h.target, { holding: false, finishing: true });
  render();
  let text = null;
  const ctrl = await h.ctrl;
  if (ctrl) {
    try {
      text = await ctrl.finish();
    } catch (e) {
      toast(e.message);
    }
  } else if (h.error) toast(h.error.message);
  if (h.kind === 'sh') finishShadowListen(h.s, text);
  else finishQuizListen(h.target, h.s, text);
}

// Leaving the page while holding: stop listening and drop the result.
function cancelHold() {
  const h = hold;
  if (!h) return;
  hold = null;
  Object.assign(h.target, { listening: false, holding: false, finishing: false, live: '' });
  h.ctrl.then((c) => c?.finish()).catch(() => {});
}

async function shadowLoop() {
  const sh = state.shadow;
  if (sh.looping) {
    stopLoop();
    render();
    return;
  }
  stopMedia();
  const my = ++loopToken;
  sh.looping = true;
  render();
  const alive = () => sh.looping && my === loopToken;
  while (alive()) {
    const s = currentShadow();
    if (!s) break;
    const t0 = performance.now();
    const ok = await say(s.ja);
    if (!alive() || ok === false) break; // say() already showed why
    if (ok === null) {
      await sleep(300); // interrupted from outside: try again without counting
      continue;
    }
    const dur = performance.now() - t0;
    await sleep(Math.max(1200, dur * store.getSettings().gapFactor));
    if (!alive()) break;
    store.addRep(s.id);
    if (state.tab === 'shadow') updateShadowCounter();
  }
  if (my === loopToken) {
    sh.looping = false;
    if (state.tab === 'shadow') render();
  }
}

function moveShadowTo(id) {
  const wasLooping = state.shadow.looping;
  cancelHold();
  stopLoop();
  stopMedia();
  state.shadow.id = id;
  state.shadow.peek = false;
  state.shadow.heard = null;
  closeWord();
  render();
  if (wasLooping) shadowLoop();
}

function moveShadow(d) {
  const list = shadowNav();
  const idx = list.findIndex((x) => x.id === state.shadow.id);
  const next = list[idx + d];
  if (next) moveShadowTo(next.id);
}

// A swipe on the 跟读 page: d = 1 for the next sentence, -1 for the previous.
function swipeShadow(d) {
  const list = shadowNav();
  const idx = list.findIndex((x) => x.id === state.shadow.id);
  const next = list[idx + d];
  if (!next) {
    toast(d > 0 ? '已经是最后一句了' : '已经是第一句了');
    return false;
  }
  moveShadowTo(next.id);
  $('.flash')?.classList.add(d > 0 ? 'enter-from-right' : 'enter-from-left');
  navigator.vibrate?.(8);
  return true;
}

function setShadowLevelFilter(v) {
  const sh = state.shadow;
  sh.level = v;
  const cur = sh.id && store.getSentence(sh.id);
  if (!cur || !levelMatch(v)(cur)) {
    const first = store.getSentences().find(levelMatch(v));
    if (first) moveShadowTo(first.id);
    else {
      stopLoop();
      stopMedia();
      sh.id = null;
      render();
    }
    return;
  }
  render();
}

// ----- library: 歌单 (one per 千句帐 group, plus 全部句子) and 循环播放 (js/player.js)

const ICON = {
  listen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1v-6h3zM3 19a2 2 0 0 0 2 2h1v-6H3z"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" class="fill"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5h3.5v15H7zM13.5 4.5H17v15h-3.5z" class="fill"/></svg>',
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5v14"/><path d="M19 5.5v13L9 12z" class="fill"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 5v14"/><path d="M5 5.5v13L15 12z" class="fill"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" class="fill"/><circle cx="12" cy="12" r="1.6" class="fill"/><circle cx="19" cy="12" r="1.6" class="fill"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/></svg>',
  // 播放模式
  list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>',
  one: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/><path d="M11 10.5l1.5-1v5.5" stroke-width="1.8"/></svg>',
  shuffle: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 3h5v5"/><path d="M4 20L21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/></svg>',
};

const ALL = '*'; // the 全部句子 歌单
const secCode = (sec) => (sec === ALL ? '全部' : sec.split(/[\s・]/)[0] || sec);
const secName = (sec) => (sec === ALL ? '全部句子' : sec.slice(secCode(sec).length).trim() || sec);
const inSec = (sec) => (s) => sec === ALL || (s.section || '未分类') === sec;

// The 歌单 in 千句帐 order: [{ key, code, name, items }].
function playlists(all) {
  const m = new Map();
  for (const s of all) {
    const k = s.section || '未分类';
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(s);
  }
  return [{ key: ALL, items: all }, ...[...m].map(([key, items]) => ({ key, items }))].map((x) => ({ ...x, code: secCode(x.key), name: secName(x.key) }));
}

// The cover: the group's code on a colour of its own.
function coverHtml(key, big = false) {
  const code = secCode(key);
  const hue = key === ALL ? 215 : ({ A: 220, B: 160, C: 35, D: 275, E: 15 }[code[0]] ?? 190) + (parseInt(code.slice(1), 10) || 0) * 23;
  return `<span class="cover ${big ? 'big' : ''}" style="--h:${hue % 360}"><b>${esc(code)}</b><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span></span>`;
}

const levelSummary = (items) => {
  const c = [0, 0, 0, 0];
  for (const s of items) c[store.getLevel(s.id)]++;
  return [c[1] && `生疏 ${c[1]}`, c[2] && `能说 ${c[2]}`, c[3] && `熟练 ${c[3]}`].filter(Boolean).join(' · ');
};

const playingMeta = () => player.current()?.meta || null;

function viewLibrary() {
  const all = store.getSentences();
  if (!all.length) return viewEmpty();
  if (state.lib.pl && !all.some(inSec(state.lib.pl))) state.lib.pl = null; // the group is gone
  if (state.lib.pl) return viewPlaylist(all);
  const t = store.today();
  const fresh = all.filter((s) => store.getAdded(s.id) === t).length;
  const tested = all.filter((s) => store.getTest(s.id)).length;
  return `
  <input type="search" placeholder="搜日语、中文或编号" value="${esc(state.lib.q)}" data-input="lib-q">
  <p class="muted">共 ${all.length} 句 · 今天新加 ${fresh} · 测过 ${tested}</p>
  <div id="lib-list"></div>`;
}

// 句库 home: the 歌单, or what the search finds.
function renderLibList() {
  const el = $('#lib-list');
  if (!el) return;
  const all = store.getSentences();
  const q = state.lib.q.trim().toLowerCase();
  if (!q) {
    const on = playingMeta();
    el.innerHTML = `
    <details class="card set-card" data-details="pl-set" ${state.lib.setOpen ? 'open' : ''}>
      <summary><span class="ps-title">${ICON.gear}播放设置</span><small data-out="play-sum">${esc(playSummary())}</small><span class="chev" aria-hidden="true">›</span></summary>
      <div class="play-set">${playSetHtml()}</div>
    </details>
    <h3 class="pls-title">歌单 <small>点开看句子，点一句就从那句开始放</small></h3>
    <div class="pls">${playlists(all).map((pl) => `
      <div class="pl-card ${on?.pl === pl.key ? 'live' : ''}" role="button" tabindex="0" data-action="pl-open" data-v="${esc(pl.key)}">
        ${coverHtml(pl.key)}
        <span class="pl-meta"><b>${esc(pl.name)}</b><small>${pl.items.length} 句${levelSummary(pl.items) ? ` · ${levelSummary(pl.items)}` : ''}</small></span>
        <button class="pl-go" data-action="pl-play" data-v="${esc(pl.key)}" aria-label="播放「${esc(pl.name)}」">${ICON.play}</button>
      </div>`).join('')}
    </div>`;
    markPlaying();
    return;
  }
  const list = all.filter((s) => [s.ja, s.zh, s.id, s.hint, s.section].some((x) => (x || '').toLowerCase().includes(q)));
  if (!list.length) {
    el.innerHTML = '<p class="muted center">没有找到</p>';
    return;
  }
  const groups = new Map();
  for (const s of list) {
    const k = s.section || '未分类';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  el.innerHTML = [...groups].map(([sec, items]) => `
    <div class="lib-group">
      <h3><span>${esc(sec)}</span><small>${items.length}</small></h3>
      <ul class="songs">${items.map((s) => songRow(s, -1)).join('')}</ul>
    </div>`).join('');
  markPlaying();
}

// One 歌单: header, 熟练度 filter (it also decides what plays), the sentences.
function viewPlaylist(all) {
  const key = state.lib.pl;
  const pool = all.filter(inSec(key));
  const items = pool.filter(levelMatch(state.lib.level));
  const lvName = state.lib.level === 'all' ? '' : LEVELS[Number(state.lib.level)];
  return `
  <button class="btn small ghost back" data-action="pl-back">${ICON.back}歌单</button>
  <section class="card pl-head">
    <div class="pl-hero">
      ${coverHtml(key, true)}
      <div><h2>${esc(secName(key))}</h2><p class="muted">${pool.length} 句${levelSummary(pool) ? ` · ${levelSummary(pool)}` : ''}</p></div>
    </div>
    <button class="btn primary block pl-playall" data-action="pl-play" data-v="${esc(key)}" ${items.length ? '' : 'disabled'}>${ICON.play}播放${lvName ? `「${lvName}」` : '全部'}（${items.length}）</button>
    <div class="play-set">
      <h3 class="ps-title">${ICON.gear}播放设置</h3>
      ${playSetHtml()}
    </div>
  </section>
  ${levelChips(state.lib.level, 'lib-level', pool)}
  ${items.length ? `<ol class="songs">${items.map((s, i) => songRow(s, i)).join('')}</ol>` : '<p class="muted center">这个歌单里没有这一档的句子</p>'}`;
}

// 播放设置: on the 歌单 page, folded on the 歌单 list, and in 导入·设置.
function playSummary() {
  const st = store.getSettings();
  const g = player.GAPS[st.playGap] || player.GAPS.short;
  return `${player.MODES[st.playMode] || player.MODES.list} · 每句 ${st.playRepeat} 遍 · 停 ${g.label}${st.playZh && speech.hasChineseVoice() ? ' · 先读中文' : ''}`;
}

function playSetHtml() {
  const st = store.getSettings();
  const zhOk = speech.hasChineseVoice();
  const chip = (action, k, v, label, on) => `<button class="chip ${on ? 'on' : ''}" data-action="${action}" data-k="${k}" data-v="${v}">${label}</button>`;
  return `
  <div class="opt-row"><span>模式</span><div class="chips">${player.MODE_ORDER.map((m) => chip('play-mode-set', 'playMode', m, player.MODES[m], st.playMode === m)).join('')}</div></div>
  <div class="opt-row"><span>每句读</span><div class="chips">${[1, 2, 3].map((v) => chip('play-opt', 'playRepeat', v, `${v} 遍`, st.playRepeat === v)).join('')}</div></div>
  <div class="opt-row"><span>读完停</span><div class="chips">${Object.entries(player.GAPS).map(([k, x]) => chip('play-opt', 'playGap', k, x.label, st.playGap === k)).join('')}</div></div>
  <label class="check"><input type="checkbox" data-setting="playZh" ${st.playZh && zhOk ? 'checked' : ''} ${zhOk ? '' : 'disabled'}>每句先读一遍中文意思${zhOk ? '' : '（这个浏览器没有中文声音）'}</label>
  <p class="muted small">${isNative
    ? '锁屏、切到别的 App 也会接着放；通知栏里能暂停、下一句、停止。在 App 里朗读、录音、打分时自动暂停。正在放的时候改设置，会从当前这句用新设置接着放。'
    : '网页版放的时候屏幕保持常亮，锁屏或切走就停。想锁屏听，用 App 版。正在放的时候改设置，会从当前这句用新设置接着放。'}</p>`;
}

// After a setting changed (here or from the bar): light up the right chips without redrawing the page.
function syncPlaySet() {
  const st = store.getSettings();
  document.querySelectorAll('[data-action="play-mode-set"], [data-action="play-opt"]').forEach((c) => c.classList.toggle('on', String(st[c.dataset.k]) === c.dataset.v));
  document.querySelectorAll('[data-out="play-sum"]').forEach((e) => { e.textContent = playSummary(); });
}

// A sentence as a 歌: in a 歌单 (i ≥ 0) a tap plays from it; in search results a tap unfolds it.
// ⋯ unfolds it either way: 读音、替换、成绩, 朗读 / 去跟读.
function songRow(s, i) {
  const open = state.lib.open === s.id;
  const reps = store.getReps(s.id);
  const sc = store.getScore(s.id);
  const te = store.getTest(s.id);
  const stats = [reps ? `读了 ${reps} 遍` : '', sc ? `打分最高 ${sc.best}` : '', te ? `测试 ${te.last} 分（最高 ${te.best}）` : ''].filter(Boolean).join(' · ');
  const badge = te
    ? `<span class="badge ${te.last >= PASS ? 'learning' : te.last >= 60 ? 'due' : 'lv1'}">测 ${te.last}</span>`
    : store.getAdded(s.id) === store.today() ? '<span class="badge new">今天新加</span>' : '';
  const inList = i >= 0;
  return `
  <li class="item song ${open ? 'open' : ''}" data-action="${inList ? 'song-play' : 'lib-toggle'}" data-id="${esc(s.id)}">
    ${inList ? `<span class="no"><b>${i + 1}</b><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span></span>` : ''}
    <div class="song-body">
      <div class="item-top"><span>${esc(labelId(s))}</span><span class="badges">${s.edited ? '<span class="badge due">改过</span>' : ''}${levelBadge(store.getLevel(s.id))}${badge}</span></div>
      <p class="ja" lang="ja">${jaHtml(s)}</p>
      <p class="zh" lang="zh-CN">${esc(s.zh)}</p>
      ${open ? `
      <div class="song-more" data-action="none">
        ${stats ? `<p class="item-stats">${stats}</p>` : ''}
        ${hintHtml(s)}
        ${s.swap ? `<p class="hint"><span>替换</span>${esc(s.swap)}</p>` : ''}
        <div class="row">
          <button class="btn small" data-action="speak-id" data-id="${esc(s.id)}">▶ 朗读一遍</button>
          <button class="btn small" data-action="to-shadow" data-id="${esc(s.id)}">去跟读</button>
          ${inList ? '' : `<button class="btn small" data-action="play-from" data-id="${esc(s.id)}">从这句开始放</button>`}
        </div>
      </div>` : ''}
    </div>
    <button class="more" data-action="lib-toggle" data-id="${esc(s.id)}" aria-label="${open ? '收起' : '展开'}" aria-expanded="${open}">${ICON.more}</button>
  </li>`;
}

// Plays 歌单 key (only the sentences at 熟练度 level), from sentence fromId if given.
function startPlay(key, level = 'all', fromId = null) {
  const st = store.getSettings();
  const items = store.getSentences().filter(inSec(key)).filter(levelMatch(level));
  if (!items.length) {
    toast('这个歌单里没有句子');
    return;
  }
  cancelHold();
  stopLoop();
  stopMedia();
  player.start({
    title: `${secCode(key) === '全部' ? '全部句子' : `${secCode(key)} ${secName(key)}`}${level === 'all' ? '' : ` · ${LEVELS[Number(level)]}`}`,
    meta: { pl: key, level },
    items,
    mode: st.playMode in player.MODES ? st.playMode : 'list',
    fromId,
    opts: {
      repeat: st.playRepeat,
      gap: st.playGap,
      zh: st.playZh && speech.hasChineseVoice(),
      rate: st.rate,
      gapFactor: st.gapFactor,
      voiceURI: st.voiceURI,
    },
  });
}

function playOpts() {
  const st = store.getSettings();
  return { repeat: st.playRepeat, gap: st.playGap, zh: st.playZh && speech.hasChineseVoice() };
}

function cycleMode() {
  const cur = store.getSettings().playMode;
  const i = player.MODE_ORDER.indexOf(cur);
  const mode = player.MODE_ORDER[(i + 1) % player.MODE_ORDER.length];
  setPlayMode(mode);
  toast(player.MODES[mode]);
}

function setPlayMode(mode) {
  store.setSetting('playMode', mode);
  player.setMode(mode);
  syncPlaySet();
}

function markPlaying() {
  const id = player.now()?.item.id;
  document.querySelectorAll('.item.playing').forEach((el) => { if (el.dataset.id !== id) el.classList.remove('playing'); });
  if (id) document.querySelectorAll(`.item[data-id="${CSS.escape(id)}"]`).forEach((el) => el.classList.add('playing'));
  const on = playingMeta()?.pl;
  document.querySelectorAll('.pl-card').forEach((el) => el.classList.toggle('live', el.dataset.v === on));
  const head = $('.pl-head .cover');
  if (head) head.classList.toggle('live', !!on && on === state.lib.pl);
}

function renderPlayer() {
  const el = $('#player');
  const cur = player.now();
  const p = player.current();
  document.body.classList.toggle('has-player', !!cur);
  document.body.classList.toggle('player-paused', !!cur && p.status !== 'playing');
  if (!cur) {
    el.innerHTML = '';
    markPlaying();
    return;
  }
  const { item, step } = cur;
  const playing = p.status === 'playing';
  const pos = `${step.k + 1} / ${p.items.length}${step.rep < 0 ? ' · 中文' : step.rep > 0 ? ` · 第 ${step.rep + 1} 遍` : ''}`;
  el.innerHTML = `
  <div class="pl ${playing ? 'on' : ''}">
    <button class="pl-info" data-paction="locate" aria-label="在句库里看这句">
      <span class="pl-top"><b>${ICON.listen}${esc(p.title)}</b><span>${playing ? '' : '已暂停 · '}${pos}</span></span>
      <span class="pl-ja" lang="ja">${esc(item.ja)}</span>
      ${p.note ? `<span class="pl-note">${esc(p.note)}</span>` : `<span class="pl-zh">${esc(item.zh)}</span>`}
    </button>
    <div class="pl-btns">
      <button class="pl-mode" data-paction="mode" aria-label="播放模式：${player.MODES[p.mode]}，点一下换">${ICON[p.mode]}</button>
      <button data-paction="prev" aria-label="上一句">${ICON.prev}</button>
      <button class="pl-main" data-paction="${playing ? 'pause' : 'resume'}" aria-label="${playing ? '暂停' : '继续'}">${playing ? ICON.pause : ICON.play}</button>
      <button data-paction="next" aria-label="下一句">${ICON.next}</button>
      <button data-paction="close" aria-label="停止循环播放">${ICON.close}</button>
    </div>
  </div>`;
  markPlaying();
}

const playerActions = {
  mode: cycleMode,
  prev: () => player.skip(-1),
  next: () => player.skip(1),
  pause: () => player.pause(),
  resume: () => {
    cancelHold();
    stopLoop();
    stopMedia();
    player.resume();
  },
  close: () => player.stop(),
  // Opens the 歌单 being played and scrolls to the sentence.
  locate: () => {
    const id = player.now()?.item.id;
    const meta = playingMeta();
    if (!id || !meta) return;
    if (state.tab !== 'library' || state.lib.pl !== meta.pl || state.lib.level !== meta.level || state.lib.q) {
      state.lib.pl = meta.pl;
      state.lib.level = meta.level;
      state.lib.q = '';
      switchTab('library');
    }
    document.querySelector(`.item[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  },
};

// ----- import & settings

function voiceWarning() {
  if (isNative) return ''; // checked on the settings page; failures show a toast
  if (!speech.ttsSupported) return '<div class="warn">这个浏览器不支持朗读，换 Chrome 试试。</div>';
  if (!speech.japaneseVoices().length) {
    return '<div class="warn">没找到日语语音。在手机设置里搜「文字转语音」，把首选引擎设成 Google，再在引擎设置里下载日语语音数据，然后重新打开这个页面。</div>';
  }
  return '';
}

const NATIVE_VOICE_HELP = '在手机设置里搜「文字转语音」，把首选引擎设成 Google，再在引擎设置里下载日语语音数据。';

function voiceField() {
  if (isNative) {
    return `<p class="muted">朗读用的是手机的系统语音引擎（Google 文字转语音）。</p>
      <div id="native-voice-status"></div>
      <button class="btn small" data-action="voice-install">打开语音数据设置</button>`;
  }
  const voices = speech.japaneseVoices();
  if (!voices.length) return voiceWarning();
  const uri = store.getSettings().voiceURI;
  return `<select data-setting="voiceURI">
    <option value="">自动选择</option>
    ${voices.map((v) => `<option value="${esc(v.voiceURI)}" ${v.voiceURI === uri ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}
  </select>`;
}

function viewSettings() {
  const st = store.getSettings();
  const gh = store.getGithub();
  const msg = state.msg ? `<div class="msg ${state.msg.kind}">${esc(state.msg.text)}</div>` : '';
  const attrs = 'autocapitalize="off" autocomplete="off" spellcheck="false"';
  return `
  <section class="card">
    <h2>导入句子</h2>
    <p class="muted">认两种格式：千句帐的表格（# | 中文 | 日本語 | 读音提示 | 可替换），或者一行一句「日语 ⇥ 中文」（中间用 Tab 隔开）。编号相同的句子会被更新，测试成绩、跟读次数都会保留。</p>
    ${msg}

    <h3 class="sub">从 GitHub 私有仓库同步</h3>
    <div class="grid2">
      <label class="field"><span>用户名</span><input type="text" id="gh-owner" value="${esc(gh.owner)}" ${attrs}></label>
      <label class="field"><span>仓库名</span><input type="text" id="gh-repo" value="${esc(gh.repo)}" ${attrs}></label>
      <label class="field"><span>分支</span><input type="text" id="gh-branch" value="${esc(gh.branch)}" ${attrs}></label>
      <label class="field"><span>文件路径</span><input type="text" id="gh-path" value="${esc(gh.path)}" ${attrs}></label>
    </div>
    <label class="field"><span>令牌（只存在这台设备上）</span><input type="password" id="gh-token" value="${esc(gh.token)}" placeholder="github_pat_…" ${attrs}></label>
    <div class="row">
      <button class="btn primary" data-action="gh-sync">保存并同步</button>
      ${gh.lastSync ? `<span class="muted">上次同步：${fmtTime(gh.lastSync)}</span>` : ''}
    </div>
    <label class="check"><input type="checkbox" data-setting="autoSync" ${st.autoSync ? 'checked' : ''}>打开 App、切回 App 时自动同步</label>
    <details>
      <summary>怎么生成只读令牌？</summary>
      <ol>
        <li>打开 <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub 新建令牌页面</a>（Settings → Developer settings → Personal access tokens → Fine-grained tokens）。</li>
        <li>Repository access 选「Only select repositories」，只选放千句帐的那个私有仓库。</li>
        <li>Permissions 里把「Contents」设成「Read-only」，其他不用动。</li>
        <li>生成以后复制令牌，粘贴到上面。过期了就再生成一个。</li>
      </ol>
    </details>

    <h3 class="sub">粘贴文本</h3>
    <textarea id="paste" placeholder="把千句帐的内容，或者「日语⇥中文」粘贴到这里"></textarea>
    <div class="row"><button class="btn" data-action="paste-import">导入粘贴的内容</button></div>

    <h3 class="sub">从文件导入</h3>
    <input type="file" id="file-import" accept=".md,.txt,.tsv,.csv,text/plain,text/markdown">
  </section>

  <section class="card">
    <h2>测试和朗读</h2>
    <label class="field"><span>每轮测试最多几句</span><input type="number" min="1" max="200" inputmode="numeric" value="${st.testSize}" data-setting="testSize"></label>
    <label class="field"><span>朗读速度</span>
      <div class="range-row"><input type="range" min="0.5" max="1.3" step="0.05" value="${st.rate}" data-setting="rate"><output data-out="rate">${st.rate.toFixed(2)}x</output></div>
    </label>
    <label class="field"><span>跟读时停顿多久（原句时长的几倍）</span>
      <div class="range-row"><input type="range" min="0.8" max="3" step="0.1" value="${st.gapFactor}" data-setting="gapFactor"><output data-out="gapFactor">${st.gapFactor.toFixed(1)} 倍</output></div>
    </label>
    <label class="field"><span>每句跟读目标遍数</span><input type="number" min="1" max="1000" inputmode="numeric" value="${st.shadowTarget}" data-setting="shadowTarget"></label>
    <label class="check"><input type="checkbox" data-setting="autoPlay" ${st.autoPlay ? 'checked' : ''}>测试时显示答案后自动朗读</label>
    <label class="check"><input type="checkbox" data-setting="furigana" ${st.furigana ? 'checked' : ''}>在汉字和英文上面标读音（来自「读音提示」）</label>
    <div class="field"><span>日语声音</span><div id="voice-field">${voiceField()}</div></div>
    <button class="btn small" data-action="test-voice">试听</button>
  </section>

  <section class="card">
    <h2>循环播放（句库的歌单）</h2>
    <div class="play-set">${playSetHtml()}</div>
  </section>

  ${editsSection()}

  <section class="card">
    <h2>数据</h2>
    <p class="muted">句子和成绩只存在这台设备上。换手机、清除浏览器数据之前，先导出备份。备份里不含令牌。</p>
    <div class="row">
      <button class="btn small" data-action="export">导出备份</button>
      <label class="btn small">导入备份<input type="file" id="backup-import" accept=".json,application/json" hidden></label>
      <button class="btn small bad" data-action="reset">清空全部数据</button>
    </div>
  </section>
  <p class="muted center">千句跟读 v${VERSION}${isNative ? ' · App 版' : ' · 网页版'}</p>
  ${isNative ? '<div class="row" style="justify-content:center"><button class="btn small" data-action="check-update">检查更新</button></div>' : ''}`;
}

const newer = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

async function checkUpdate() {
  toast('检查中…');
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    const rel = await res.json();
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    if (latest && newer(latest, VERSION)) {
      state.msg = { kind: 'info', text: `有新版本 v${latest}，点页面最下面的按钮下载。安装时选「更新」，句子和成绩都会保留。` };
      render();
      $('#main').insertAdjacentHTML('beforeend', `<p class="center"><a class="btn primary" href="${esc(rel.html_url)}">去下载 v${esc(latest)}</a></p>`);
      window.scrollTo(0, document.body.scrollHeight);
    } else {
      toast(`已经是最新版本（v${VERSION}）`);
    }
  } catch {
    toast('检查失败，检查一下网络。');
  }
}

function doImport(text, src, label) {
  const list = parseSentences(text);
  if (!list.length) {
    state.msg = { kind: 'err', text: '没有找到句子。格式要是千句帐的表格，或者「日语⇥中文」一行一句。' };
    return false;
  }
  const r = store.importSentences(list, src);
  state.msg = { kind: 'ok', text: `${label}：读到 ${r.total} 句，新增 ${r.added}，更新 ${r.updated}。` };
  return true;
}

async function ghSync(fromForm) {
  let cfg = store.getGithub();
  if (fromForm) {
    cfg = {
      owner: $('#gh-owner').value.trim(),
      repo: $('#gh-repo').value.trim(),
      branch: $('#gh-branch').value.trim() || 'main',
      path: $('#gh-path').value.trim() || '千句帐.md',
      token: $('#gh-token').value.trim(),
    };
    store.setGithub(cfg);
    cfg = store.getGithub();
  }
  if (!cfg.owner || !cfg.repo || !cfg.token) {
    state.msg = { kind: 'err', text: '用户名、仓库名和令牌都要填。' };
    render();
    return;
  }
  state.msg = { kind: 'info', text: '同步中…' };
  if (state.tab === 'settings') render();
  else toast('同步中…');
  try {
    const list = parseSentences(await fetchGithubFile(cfg));
    if (!list.length) throw new Error('文件里没有找到句子表格。');
    const r = store.importSentences(list, 'github', { replaceSrc: true });
    store.setGithub({ lastSync: new Date().toISOString() });
    state.msg = { kind: 'ok', text: `同步完成：共 ${r.total} 句，新增 ${r.added}，更新 ${r.updated}，删除 ${r.removed}。${r.folded ? `你改的 ${r.folded} 句，千句帐里也改好了。` : ''}` };
  } catch (e) {
    state.msg = { kind: 'err', text: e.message };
  }
  toast(state.msg.text);
  render();
}

// Quietly pulls the 千句帐 when the app opens or comes back to the front, at
// most once a minute. Only says something when sentences changed; problems
// (offline, expired token) show when syncing by hand.
let autoSyncing = false;
async function autoSync() {
  const gh = store.getGithub();
  if (!store.getSettings().autoSync || !gh.token || !gh.owner || !gh.repo || autoSyncing) return;
  if (gh.lastSync && Date.now() - new Date(gh.lastSync).getTime() < 60 * 1000) return;
  if (navigator.onLine === false) return;
  autoSyncing = true;
  try {
    const list = parseSentences(await fetchGithubFile(gh));
    if (!list.length) return;
    const r = store.importSentences(list, 'github', { replaceSrc: true });
    store.setGithub({ lastSync: new Date().toISOString() });
    const changed = [r.added && `新增 ${r.added} 句`, r.updated && `更新 ${r.updated} 句`, r.removed && `删除 ${r.removed} 句`, r.folded && `你改的 ${r.folded} 句千句帐里也改好了`].filter(Boolean);
    if (changed.length) toast(`千句帐自动同步了：${changed.join('，')}`);
    // Redraw unless that would get in the way (typing, listening, recording).
    const typing = document.activeElement?.matches?.('input, textarea, select');
    const busy = hold || state.shadow.listening || state.shadow.recording || state.quiz.run?.cur?.listening || state.shadow.word?.looping || state.shadow.word?.listening || state.shadow.editing;
    if (state.tab !== 'settings' && !typing && !busy) render();
  } catch {
    // stay quiet; the manual sync button shows what is wrong
  } finally {
    autoSyncing = false;
  }
}

async function exportBackup() {
  const text = JSON.stringify(store.exportAll(), null, 1);
  const native = await nativeApi();
  if (native) {
    try {
      await native.saveAndShare(`jp-shadowing-backup-${store.today()}.json`, text);
    } catch (e) {
      toast(`导出失败：${e.message || e}`);
    }
    return;
  }
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `千句跟读-备份-${store.today()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importBackup(file) {
  try {
    store.importAll(JSON.parse(await file.text()));
    state.quiz = { day: null, run: null };
    state.msg = { kind: 'ok', text: '备份恢复好了。' };
  } catch {
    state.msg = { kind: 'err', text: '这个文件不是千句跟读的备份。' };
  }
  render();
}

// ---------- events

function switchTab(tab) {
  if (tab !== state.tab) {
    cancelHold();
    stopLoop();
    stopMedia();
    closeWord();
    state.msg = null;
  }
  state.tab = tab;
  render();
  window.scrollTo(0, 0);
}

const actions = {
  goto: (el) => switchTab(el.dataset.tab),
  'load-demo': () => {
    doImport(DEMO_TEXT, 'demo', '示例句');
    render();
    toast('示例句导入好了');
  },
  'quiz-day': (el) => {
    state.quiz.day = el.dataset.v;
    render();
  },
  'quiz-start': () => quizStart(),
  'quiz-listen': quizListen,
  'quiz-skip': quizSkip,
  'quiz-reveal': quizReveal,
  'quiz-self': (el) => quizSelf(el.dataset.v),
  'quiz-next': () => quizNext(),
  'quiz-quit': quizQuit,
  'quiz-retry': () => {
    const run = state.quiz.run;
    const ids = run.results.filter((r) => r.value < PASS).map((r) => r.id);
    quizStart(ids.sort(() => Math.random() - 0.5), { retry: true });
  },
  'quiz-home': () => {
    state.quiz.run = null;
    render();
  },
  speak: () => say(currentQuiz().ja),
  'speak-slow': () => say(currentQuiz().ja, true),
  'speak-id': (el) => {
    const s = store.getSentence(el.dataset.id);
    if (s) say(s.ja);
  },
  'pl-open': (el) => {
    Object.assign(state.lib, { pl: el.dataset.v, level: 'all', open: null });
    render();
    window.scrollTo(0, 0);
  },
  'pl-back': () => {
    Object.assign(state.lib, { pl: null, level: 'all', open: null });
    render();
    window.scrollTo(0, 0);
  },
  'pl-play': (el) => {
    const key = el.dataset.v;
    startPlay(key, state.lib.pl === key ? state.lib.level : 'all');
  },
  'song-play': (el) => {
    const meta = player.current()?.meta;
    const p = player.current();
    if (meta && meta.pl === state.lib.pl && meta.level === state.lib.level && player.now().item.id === el.dataset.id) {
      if (p.status !== 'playing') playerActions.resume();
      return;
    }
    startPlay(state.lib.pl, state.lib.level, el.dataset.id);
  },
  'play-opt': (el) => {
    const v = el.dataset.k === 'playRepeat' ? Number(el.dataset.v) : el.dataset.v;
    if (store.getSettings()[el.dataset.k] === v) return;
    store.setSetting(el.dataset.k, v);
    syncPlaySet();
    player.setOpts(playOpts());
  },
  'play-mode-set': (el) => {
    if (store.getSettings().playMode !== el.dataset.v) setPlayMode(el.dataset.v);
  },
  'play-from': (el) => {
    const s = store.getSentence(el.dataset.id);
    if (s) startPlay(s.section || '未分类', 'all', s.id);
  },
  'to-shadow': (el) => {
    state.shadow.id = el.dataset.id;
    state.shadow.peek = false;
    state.shadow.heard = null;
    if (!levelMatch(state.shadow.level)(store.getSentence(el.dataset.id) || {})) state.shadow.level = 'all';
    switchTab('shadow');
  },
  'sh-move': (el) => moveShadow(Number(el.dataset.d)),
  'sh-play': () => {
    const s = currentShadow();
    stopMedia();
    if (s) say(s.ja);
  },
  word: (el) => openWord(Number(el.dataset.i)),
  'sh-edit': startEdit,
  'sh-edit-save': saveEdit,
  'sh-edit-cancel': () => {
    state.shadow.editing = null;
    render();
  },
  'sh-edit-reset': () => {
    const d = state.shadow.editing;
    if (!d || !confirm('恢复成千句帐里的原句？这台设备上对这句的修改会删掉。')) return;
    store.clearEdit(d.id);
    state.shadow.editing = null;
    state.shadow.heard = null;
    render();
    toast('恢复成原句了');
  },
  'copy-edits': async () => {
    toast((await copyText(editsText())) ? '复制好了，粘贴给小克就行' : '复制失败了，截图发给小克也可以');
  },
  'word-close': () => {
    closeWord();
    render();
  },
  'word-say': () => {
    stopWordLoop();
    sayWord();
  },
  'word-slow': () => {
    stopWordLoop();
    sayWord(true);
  },
  'word-loop': wordLoop,
  'word-listen': wordListen,
  'sh-loop': shadowLoop,
  'sh-plus': () => {
    const s = currentShadow();
    if (!s) return;
    store.addRep(s.id);
    updateShadowCounter();
    navigator.vibrate?.(8);
  },
  'sh-hide': () => {
    state.shadow.hideJa = !state.shadow.hideJa;
    state.shadow.peek = false;
    render();
  },
  'sh-peek': () => {
    if (!state.shadow.hideJa) return;
    state.shadow.peek = !state.shadow.peek;
    render();
  },
  'sh-level': (el) => setShadowLevelFilter(el.dataset.v),
  'set-level': (el) => {
    const s = currentShadow();
    if (!s) return;
    const v = Number(el.dataset.v);
    const was = markedToday(s.id);
    store.setLevel(s.id, store.getLevel(s.id) === v ? 0 : v); // tapping the chosen one again clears it
    render();
    const size = store.getSettings().testSize;
    const n = store.masteredOn(store.today()).length;
    if (markedToday(s.id)) {
      toast(n === size ? `今天的 ${size} 句测试都是熟练句了 🎉` : `加进今天的测试了（${n} / ${size}）`);
      navigator.vibrate?.(15);
    } else if (was) toast(`从今天的测试里拿掉了（${n} / ${size}）`);
  },
  'sh-listen': shadowListen,
  'sh-rec': toggleRecord,
  'sh-mine': playMine,
  'sh-compare': compareWithOriginal,
  'lib-level': (el) => {
    state.lib.level = el.dataset.v;
    render();
  },
  'lib-toggle': (el) => {
    state.lib.open = state.lib.open === el.dataset.id ? null : el.dataset.id;
    if (state.lib.pl && !state.lib.q) render();
    else renderLibList();
  },
  'gh-sync': () => ghSync(true),
  'gh-sync-quick': () => ghSync(false),
  'paste-import': () => {
    const text = $('#paste').value;
    if (!text.trim()) return toast('先粘贴内容');
    doImport(text, 'paste', '粘贴导入');
    render();
  },
  'test-voice': () => say('こんにちは。今日もよろしくお願いします。'),
  'voice-install': () => speech.openVoiceInstall().catch(() => toast(NATIVE_VOICE_HELP)),
  'check-update': checkUpdate,
  export: exportBackup,
  reset: () => {
    if (!confirm('清空所有句子、成绩和设置？这个操作不能撤销。')) return;
    store.clearAll();
    state.quiz = { day: null, run: null };
    state.shadow.id = null;
    render();
    toast('已清空');
  },
};

function bind() {
  const main = $('#main');

  // 跟读: swipe left for the next sentence, right for the previous one. The
  // card follows the finger a little while it moves sideways.
  let swipe = null;
  const resetCard = () => {
    const card = $('.flash');
    if (card) card.style.transform = card.style.opacity = card.style.transition = '';
  };
  main.addEventListener('touchstart', (e) => {
    swipe = null;
    if (state.tab !== 'shadow' || state.shadow.editing || e.touches.length !== 1) return;
    if (e.target.closest('input, select, textarea, .chips, [data-hold], .word-sheet')) return; // these need the finger themselves
    const t = e.touches[0];
    swipe = { x: t.clientX, y: t.clientY, at: performance.now(), dir: '' };
  }, { passive: true });
  main.addEventListener('touchmove', (e) => {
    if (!swipe || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - swipe.x;
    const dy = t.clientY - swipe.y;
    if (!swipe.dir) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      swipe.dir = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'h' : 'v';
    }
    if (swipe.dir !== 'h') return;
    const card = $('.flash');
    if (card) {
      card.style.transition = 'none';
      card.style.transform = `translateX(${Math.round(dx * 0.35)}px)`;
      card.style.opacity = String(1 - Math.min(0.4, Math.abs(dx) / 600));
    }
  }, { passive: true });
  main.addEventListener('touchend', (e) => {
    const sw = swipe;
    swipe = null;
    if (!sw || sw.dir !== 'h') return;
    const t = e.changedTouches[0];
    const dx = t.clientX - sw.x;
    const dy = t.clientY - sw.y;
    const quick = performance.now() - sw.at < 1000;
    if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && quick && swipeShadow(dx < 0 ? 1 : -1)) return;
    resetCard();
  });
  main.addEventListener('touchcancel', () => {
    swipe = null;
    resetCard();
  });

  // 🎤 buttons: a tap listens until the speaker stops; pressing and holding
  // listens until the finger lifts.
  const HOLD_MS = 350;
  let press = null;
  let suppressClickUntil = 0;
  main.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('[data-hold]');
    if (!el || el.disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    clearTimeout(press?.timer);
    const p = { held: false };
    p.timer = setTimeout(() => {
      if (press !== p) return;
      p.held = true;
      holdBegin(el.dataset.hold);
    }, HOLD_MS);
    press = p;
  });
  const endPress = () => {
    const p = press;
    if (!p) return;
    press = null;
    clearTimeout(p.timer);
    if (p.held) {
      suppressClickUntil = performance.now() + 600; // the click that follows the long press
      holdEnd();
    }
  };
  window.addEventListener('pointerup', endPress);
  window.addEventListener('pointercancel', endPress);
  main.addEventListener('contextmenu', (e) => {
    if (e.target.closest('[data-hold]')) e.preventDefault();
  });

  main.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || !main.contains(el) || el.disabled) return;
    if (el.dataset.hold && (hold || performance.now() < suppressClickUntil)) return;
    actions[el.dataset.action]?.(el, e);
  });

  main.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.setting && t.type === 'range') {
      const v = parseFloat(t.value);
      store.setSetting(t.dataset.setting, v);
      const out = $(`[data-out="${t.dataset.setting}"]`);
      if (out) out.textContent = t.dataset.setting === 'rate' ? `${v.toFixed(2)}x` : `${v.toFixed(1)} 倍`;
    }
    if (t.dataset.draft && state.shadow.editing) state.shadow.editing[t.dataset.draft] = t.value;
    if (t.dataset.input === 'lib-q') {
      state.lib.q = t.value;
      renderLibList();
    }
  });

  main.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.setting && t.type !== 'range') {
      let v = t.value;
      if (t.type === 'checkbox') v = t.checked;
      if (t.type === 'number') {
        v = Math.min(Number(t.max) || 1000, Math.max(1, parseInt(t.value, 10) || 1));
        t.value = v;
      }
      store.setSetting(t.dataset.setting, v);
      if (t.dataset.setting === 'playZh') {
        syncPlaySet();
        player.setOpts(playOpts());
      } else toast('已保存');
    }
    if (t.dataset.change === 'sh-pick') moveShadowTo(t.value);
    if (t.id === 'file-import' && t.files[0]) {
      const file = t.files[0];
      file.text().then((text) => {
        doImport(text, 'file', `从「${file.name}」导入`);
        render();
      });
    }
    if (t.id === 'backup-import' && t.files[0]) importBackup(t.files[0]);
  });

  main.addEventListener('toggle', (e) => {
    if (e.target.dataset?.details === 'pl-set') state.lib.setOpen = e.target.open;
  }, true);

  $('#player').addEventListener('click', (e) => {
    const b = e.target.closest('[data-paction]');
    if (b) playerActions[b.dataset.paction]?.();
  });
  player.onChange(renderPlayer);

  document.querySelector('.tabbar').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b) switchTab(b.dataset.tab);
  });

  document.addEventListener('keydown', (e) => {
    if (state.tab !== 'test' || e.key !== 'Enter' || !state.quiz.run?.cur?.result) return;
    if (e.target instanceof Element && e.target.matches('input, textarea, select, button')) return;
    quizNext();
  });

  speech.onVoices(() => {
    const vf = $('#voice-field');
    if (vf) vf.innerHTML = voiceField();
  });
}

bind();
render();
autoSync();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') autoSync();
  // Time spent in another app doesn't count as thinking time.
  const cur = state.quiz.run?.cur;
  if (document.visibilityState === 'hidden' && cur && !cur.pressAt) cur.hidden = true;
});

// Android back button: stop recording, leave the current test round, go back to 测试, then exit.
nativeApi().then((n) => {
  if (!n) return;
  n.onResume(() => autoSync());
  n.onBackButton(() => {
    if (state.shadow.recording) toggleRecord();
    else if (state.tab === 'shadow' && state.shadow.editing) {
      state.shadow.editing = null;
      render();
    } else if (state.tab === 'shadow' && state.shadow.word) {
      closeWord();
      render();
    } else if (state.tab === 'test' && state.quiz.run) quizQuit();
    else if (state.tab === 'library' && state.lib.pl) actions['pl-back']();
    else if (state.tab !== 'test') switchTab('test');
    else n.exitApp();
  });
});

navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator && !isNative && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
