// Everything is kept in localStorage on the device: sentences, the day each
// sentence first arrived, test results, read-aloud counts, scores, self-rated
// levels, settings and the GitHub sync config. (progress is the review state
// of the old 练习 page; it is only kept so backups stay complete.)

const KEYS = {
  sentences: 'jps.sentences.v1',
  progress: 'jps.progress.v1',
  reps: 'jps.reps.v1',
  scores: 'jps.scores.v1',
  levels: 'jps.levels.v1',
  added: 'jps.added.v1',
  tests: 'jps.tests.v1',
  mastered: 'jps.mastered.v1',
  edits: 'jps.edits.v1',
  settings: 'jps.settings.v1',
  github: 'jps.github.v1',
};

const DEFAULTS = {
  testSize: 50, rate: 0.9, voiceURI: '', autoPlay: true, gapFactor: 1.3, shadowTarget: 100, furigana: true, autoSync: true,
  // 循环播放 in 句库: 列表循环 / 单曲循环 / 随机播放, readings per sentence, the pause, Chinese first
  playMode: 'list', playRepeat: 1, playGap: 'short', playZh: false,
};
const GITHUB_DEFAULTS = { owner: '', repo: '', branch: 'main', path: '千句帐.md', token: '', lastSync: '' };

const load = (key, fallback) => {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
};
const save = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { console.error(e); }
};

let sentences = load(KEYS.sentences, []);
let progress = load(KEYS.progress, {});
let reps = load(KEYS.reps, {});
let scores = load(KEYS.scores, {});
let levels = load(KEYS.levels, {});
let added = load(KEYS.added, {}); // id → 'YYYY-MM-DD' the sentence first showed up on this device
let tests = { byId: {}, rounds: [], ...load(KEYS.tests, {}) };
let mastered = load(KEYS.mastered, {}); // id → { day, at }: when it was last set to 熟练
// id → { ja, zh, hint, gloss, at }: the sentence as changed on this device. It
// sits on top of what syncing brings, so a sync doesn't undo it.
let edits = load(KEYS.edits, {});
let settings = { ...DEFAULTS, ...load(KEYS.settings, {}) };
let github = { ...GITHUB_DEFAULTS, ...load(KEYS.github, {}) };
let rawIndex = new Map(); // as imported
let merged = []; // with this device's changes on top
let index = new Map();
const EDITABLE = ['ja', 'zh', 'hint', 'gloss'];
function reindex() {
  rawIndex = new Map(sentences.map((s) => [s.id, s]));
  merged = sentences.map((s) => {
    const e = edits[s.id];
    if (!e) return s;
    const out = { ...s, edited: true };
    for (const k of EDITABLE) if (e[k] != null) out[k] = e[k];
    return out;
  });
  index = new Map(merged.map((s) => [s.id, s]));
}
reindex();

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => fmt(new Date());

// Sentences that arrived before the day was recorded (older versions) count
// as arriving the first time this version runs.
function stampNew() {
  const t = today();
  let changed = false;
  for (const s of sentences) if (!added[s.id]) { added[s.id] = t; changed = true; }
  if (changed) save(KEYS.added, added);
}
stampNew();

export const getSentences = () => merged;
export const getSentence = (id) => index.get(id);
export const getOriginal = (id) => rawIndex.get(id); // without this device's changes
export const getEdits = () => merged.filter((s) => edits[s.id]).map((s) => ({ ...edits[s.id], id: s.id, orig: rawIndex.get(s.id) }));

// Changes a sentence on this device only. Fields equal to the imported ones
// are not kept; when nothing differs any more the change is dropped.
export function setEdit(id, fields) {
  const orig = rawIndex.get(id);
  if (!orig) return;
  const e = {};
  for (const k of EDITABLE) if (fields[k] != null && fields[k] !== (orig[k] || '')) e[k] = fields[k];
  if (Object.keys(e).length) edits[id] = { ...e, at: new Date().toISOString() };
  else delete edits[id];
  save(KEYS.edits, edits);
  reindex();
}

export function clearEdit(id) {
  delete edits[id];
  save(KEYS.edits, edits);
  reindex();
}
export const getReps = (id) => reps[id] || 0;
export const getScore = (id) => scores[id]; // { best, last, n, at }
export const getLevel = (id) => levels[id] || 0; // 0 not rated, 1 生疏, 2 能说, 3 熟练
export const getAdded = (id) => added[id] || '';
export const getTest = (id) => tests.byId[id]; // { best, last, n, at, day }
export const getRounds = () => tests.rounds; // newest last
export const getMastered = (id) => mastered[id]; // { day, at } while the level is 熟练
export const getSettings = () => settings;
export const getGithub = () => github;

export function setSetting(key, value) {
  settings = { ...settings, [key]: value };
  save(KEYS.settings, settings);
}

export function setGithub(cfg) {
  github = { ...github, ...cfg };
  save(KEYS.github, github);
}

const same = (a, b) => ['ja', 'zh', 'hint', 'gloss', 'swap', 'section'].every((k) => (a[k] || '') === (b[k] || ''));

// Merge imported sentences by id. Progress is keyed by id, so it survives.
// replaceSrc: the import is the full list for that source (GitHub sync), so
// sentences from that source that are no longer in it are dropped, and the
// file's order is kept.
export function importSentences(list, src, { replaceSrc = false } = {}) {
  const incoming = list.map((s) => ({ ...s, src }));
  const ids = new Set(incoming.map((s) => s.id));
  let addedCount = 0;
  let updated = 0;
  let removed = 0;
  for (const n of incoming) {
    const old = rawIndex.get(n.id);
    if (!old) addedCount++;
    else if (!same(old, n)) updated++;
  }

  if (replaceSrc) {
    const kept = sentences.filter((s) => {
      if (ids.has(s.id)) return false;
      if (s.src === src) { removed++; return false; }
      return true;
    });
    sentences = [...incoming, ...kept];
  } else {
    const byId = new Map(incoming.map((s) => [s.id, s]));
    sentences = sentences.map((s) => byId.get(s.id) || s);
    for (const n of incoming) if (!rawIndex.has(n.id)) sentences.push(n);
  }

  save(KEYS.sentences, sentences);
  // A change made on this device that the file now has too isn't needed any more.
  let folded = 0;
  for (const n of incoming) {
    const e = edits[n.id];
    if (e && (e.ja ?? n.ja) === n.ja && (e.zh ?? n.zh) === (n.zh || '')) {
      delete edits[n.id];
      folded++;
    }
  }
  if (folded) save(KEYS.edits, edits);
  reindex();
  stampNew();
  return { total: incoming.length, added: addedCount, updated, removed, folded };
}

// Days that brought new sentences, newest first: [{ day, n }].
export function addedDays() {
  const counts = new Map();
  for (const s of sentences) {
    const d = added[s.id];
    if (d) counts.set(d, (counts.get(d) || 0) + 1);
  }
  return [...counts].map(([day, n]) => ({ day, n })).sort((a, b) => (a.day < b.day ? 1 : -1));
}

export const sentencesAddedOn = (day) => merged.filter((s) => added[s.id] === day);

export function recordTest(id, value) {
  const old = tests.byId[id] || { best: 0, n: 0 };
  tests.byId[id] = { best: Math.max(old.best, value), last: value, n: old.n + 1, at: new Date().toISOString(), day: today() };
  save(KEYS.tests, tests);
}

// One finished round: { day (the batch tested), n, avg, pass, grade, at }.
export function recordRound(round) {
  tests.rounds = [...tests.rounds, round].slice(-200);
  save(KEYS.tests, tests);
}

export function addRep(id, n = 1) {
  reps[id] = (reps[id] || 0) + n;
  save(KEYS.reps, reps);
  return reps[id];
}

export function recordScore(id, value) {
  const old = scores[id] || { best: 0, n: 0 };
  scores[id] = { best: Math.max(old.best, value), last: value, n: old.n + 1, at: new Date().toISOString() };
  save(KEYS.scores, scores);
  return scores[id];
}

export function setLevel(id, level) {
  if (level) levels[id] = level;
  else delete levels[id];
  save(KEYS.levels, levels);
  if (level === 3) mastered[id] = { day: today(), at: new Date().toISOString() };
  else delete mastered[id];
  save(KEYS.mastered, mastered);
}

// Sentences set to 熟练 on that day (and still 熟练).
export const masteredOn = (day) => merged.filter((s) => mastered[s.id]?.day === day);

// Backups never include the GitHub token.
export function exportAll() {
  const { token, ...gh } = github;
  return { app: 'jp-shadowing', version: 1, exported: new Date().toISOString(), sentences, progress, reps, scores, levels, added, tests, mastered, edits, settings, github: gh };
}

export function importAll(data) {
  if (!data || data.app !== 'jp-shadowing' || !Array.isArray(data.sentences)) throw new Error('not a backup');
  sentences = data.sentences;
  progress = data.progress || {};
  reps = data.reps || {};
  scores = data.scores || {};
  levels = data.levels || {};
  added = data.added || {};
  tests = { byId: {}, rounds: [], ...(data.tests || {}) };
  mastered = data.mastered || {};
  edits = data.edits || {};
  settings = { ...DEFAULTS, ...(data.settings || {}) };
  github = { ...GITHUB_DEFAULTS, ...(data.github || {}), token: github.token };
  save(KEYS.sentences, sentences);
  save(KEYS.progress, progress);
  save(KEYS.reps, reps);
  save(KEYS.scores, scores);
  save(KEYS.levels, levels);
  save(KEYS.added, added);
  save(KEYS.tests, tests);
  save(KEYS.mastered, mastered);
  save(KEYS.edits, edits);
  save(KEYS.settings, settings);
  save(KEYS.github, github);
  reindex();
  stampNew();
}

export function clearAll() {
  Object.values(KEYS).forEach((k) => localStorage.removeItem(k));
  sentences = [];
  progress = {};
  reps = {};
  scores = {};
  levels = {};
  added = {};
  tests = { byId: {}, rounds: [] };
  mastered = {};
  edits = {};
  settings = { ...DEFAULTS };
  github = { ...GITHUB_DEFAULTS };
  reindex();
}
