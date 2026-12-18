// 测试: the rules for scoring one sentence and one round, and which
// sentences a round asks. Kept free of the page so they are easy to check.

export const PASS = 85; // a sentence at or above this counts as 过关
export const RETRY_COST = 10; // saying it a second time costs this much
// Seconds from the Chinese showing up to pressing 🎤: up to FREE costs
// nothing, up to SLOW costs SLOW_COST, longer costs LATE_COST.
export const REACT = { FREE: 8, SLOW: 15, SLOW_COST: 5, LATE_COST: 10 };
// Self-rated answers when the device cannot recognize speech.
export const SELF = { good: 100, close: 60, miss: 0 };

export function reactCost(seconds) {
  if (seconds == null) return 0; // not measured (the app was in the background)
  if (seconds <= REACT.FREE) return 0;
  if (seconds <= REACT.SLOW) return REACT.SLOW_COST;
  return REACT.LATE_COST;
}

// One sentence. tries: accuracy (0–100) of each attempt, at most two.
// Returns { value, acc, react, retry, used } where used is the attempt that counted.
export function sentenceScore({ tries = [], seconds = null, skipped = false, self = null }) {
  if (skipped) return { value: 0, acc: 0, react: 0, retry: 0, used: -1 };
  if (self != null) return { value: SELF[self] ?? 0, acc: SELF[self] ?? 0, react: 0, retry: 0, used: -1 };
  const react = reactCost(seconds);
  let best = { value: 0, acc: 0, retry: 0, used: -1 };
  tries.forEach((acc, i) => {
    const retry = i > 0 ? RETRY_COST : 0;
    const value = Math.max(0, acc - retry - react);
    if (best.used < 0 || value > best.value) best = { value, acc, retry, used: i };
  });
  return { ...best, react: best.used < 0 ? 0 : react };
}

export function gradeOf(avg) {
  if (avg >= 90) return 'S';
  if (avg >= 80) return 'A';
  if (avg >= 70) return 'B';
  if (avg >= 60) return 'C';
  return 'D';
}

export const GRADE_WORDS = { S: '张口就来', A: '很稳', B: '基本能说', C: '还要多练', D: '再跟读几遍' };

// Up to `size` sentences from the batch, in a random order. First the ones
// not tested yet today (a sentence set to 熟练 after its last test counts as
// not tested), among those the ones set to 熟练 today, then the lowest last
// scores. markedAt(id): when it was set to 熟练 today, or ''.
export function pickRound(batch, { size, today, getTest, markedAt = () => '', random = Math.random }) {
  const tested = (s, t) => !!t && t.day === today && !(markedAt(s.id) > t.at);
  const ranked = batch
    .map((s) => {
      const t = getTest(s.id);
      return { s, t, done: tested(s, t) ? 1 : 0, pin: markedAt(s.id) ? 0 : 1, r: random() };
    })
    .sort((a, b) => {
      if (a.done !== b.done) return a.done - b.done;
      if (a.pin !== b.pin) return a.pin - b.pin;
      const la = a.t ? a.t.last : -1;
      const lb = b.t ? b.t.last : -1;
      if (la !== lb) return la - lb;
      return a.r - b.r;
    })
    .slice(0, size);
  for (let i = ranked.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [ranked[i], ranked[j]] = [ranked[j], ranked[i]];
  }
  return ranked.map((x) => x.s.id);
}

export function roundSummary(results) {
  const n = results.length;
  const avg = n ? Math.round(results.reduce((a, r) => a + r.value, 0) / n) : 0;
  return { n, avg, pass: results.filter((r) => r.value >= PASS).length, grade: gradeOf(avg) };
}
