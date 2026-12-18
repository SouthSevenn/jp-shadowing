// Everything is kept in localStorage on the device: sentences, review
// progress, shadowing counts, settings and the GitHub sync config.

const KEYS = {
  sentences: 'jps.sentences.v1',
  progress: 'jps.progress.v1',
  reps: 'jps.reps.v1',
  settings: 'jps.settings.v1',
  github: 'jps.github.v1',
};

const DEFAULTS = { newPerDay: 50, rate: 0.9, voiceURI: '', autoPlay: true, gapFactor: 1.3, shadowTarget: 100 };
const GITHUB_DEFAULTS = { owner: '', repo: '', branch: 'main', path: '千句帐.md', token: '', lastSync: '' };

// Days until the next review after each correct answer:
// learned today → day 1 → day 3 → day 7 → day 14 → day 30 → every 30 days.
const GAPS = [1, 2, 4, 7, 16, 30];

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
let settings = { ...DEFAULTS, ...load(KEYS.settings, {}) };
let github = { ...GITHUB_DEFAULTS, ...load(KEYS.github, {}) };
let index = new Map();
const reindex = () => { index = new Map(sentences.map((s) => [s.id, s])); };
reindex();

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => fmt(new Date());
export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return fmt(new Date(y, m - 1, d + n));
}

export const getSentences = () => sentences;
export const getSentence = (id) => index.get(id);
export const getProgress = (id) => progress[id];
export const getReps = (id) => reps[id] || 0;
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

const same = (a, b) => ['ja', 'zh', 'hint', 'swap', 'section'].every((k) => (a[k] || '') === (b[k] || ''));

// Merge imported sentences by id. Progress is keyed by id, so it survives.
// replaceSrc: the import is the full list for that source (GitHub sync), so
// sentences from that source that are no longer in it are dropped, and the
// file's order is kept.
export function importSentences(list, src, { replaceSrc = false } = {}) {
  const incoming = list.map((s) => ({ ...s, src }));
  const ids = new Set(incoming.map((s) => s.id));
  let added = 0;
  let updated = 0;
  let removed = 0;
  for (const n of incoming) {
    const old = index.get(n.id);
    if (!old) added++;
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
    for (const n of incoming) if (!index.has(n.id)) sentences.push(n);
  }

  save(KEYS.sentences, sentences);
  reindex();
  return { total: incoming.length, added, updated, removed };
}

const saveProgress = () => save(KEYS.progress, progress);

// A new sentence counts toward today's quota the first time it is shown.
export function markSeen(id) {
  if (progress[id]) return;
  const t = today();
  progress[id] = { stage: 0, due: t, first: t, lapses: 0 };
  saveProgress();
}

export function grade(id, ok) {
  const t = today();
  const p = progress[id] || (progress[id] = { stage: 0, due: t, first: t, lapses: 0 });
  if (ok) {
    p.due = addDays(t, GAPS[Math.min(p.stage, GAPS.length - 1)]);
    p.stage += 1;
    p.learned = true;
  } else {
    if (p.stage > 0) p.lapses += 1;
    p.stage = 0;
    p.due = t;
  }
  p.last = t;
  saveProgress();
}

export function plan(filter = () => true) {
  const t = today();
  const due = [];
  const fresh = [];
  for (const s of sentences) {
    if (!filter(s)) continue;
    const p = progress[s.id];
    if (!p) fresh.push(s.id);
    else if (p.due <= t) due.push(s.id);
  }
  const newToday = Object.values(progress).filter((p) => p.first === t).length;
  return { due, fresh, newLeft: Math.max(0, settings.newPerDay - newToday) };
}

export const learnedCount = () => sentences.filter((s) => progress[s.id]?.learned).length;

export function addRep(id, n = 1) {
  reps[id] = (reps[id] || 0) + n;
  save(KEYS.reps, reps);
  return reps[id];
}

// Backups never include the GitHub token.
export function exportAll() {
  const { token, ...gh } = github;
  return { app: 'jp-shadowing', version: 1, exported: new Date().toISOString(), sentences, progress, reps, settings, github: gh };
}

export function importAll(data) {
  if (!data || data.app !== 'jp-shadowing' || !Array.isArray(data.sentences)) throw new Error('not a backup');
  sentences = data.sentences;
  progress = data.progress || {};
  reps = data.reps || {};
  settings = { ...DEFAULTS, ...(data.settings || {}) };
  github = { ...GITHUB_DEFAULTS, ...(data.github || {}), token: github.token };
  save(KEYS.sentences, sentences);
  save(KEYS.progress, progress);
  save(KEYS.reps, reps);
  save(KEYS.settings, settings);
  save(KEYS.github, github);
  reindex();
}

export function clearAll() {
  Object.values(KEYS).forEach((k) => localStorage.removeItem(k));
  sentences = [];
  progress = {};
  reps = {};
  settings = { ...DEFAULTS };
  github = { ...GITHUB_DEFAULTS };
  reindex();
}
