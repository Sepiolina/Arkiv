/**
 * What the search box understands. The desktop app searches with the same rules
 * in Rust (`crates/arkiv-core/src/find.rs`); this is for the browser preview and
 * for marking what matched.
 */

const SPECIAL: Record<string, string> = { ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ı: "i" };

/** Lowercase, without accents. */
export const fold = (s: string): string =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\u0307/g, "")
    .replace(/[ßæœøłđı]/g, (c) => SPECIAL[c]);

type Term = { text: string } | { pattern: RegExp };
export interface Query {
  want: Term[];
  without: Term[];
  whole: string;
}

const asPattern = (w: string): Term => ({
  pattern: new RegExp(
    `^${w.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, ".*").replace(/\?/g, ".")}$`,
    "su",
  ),
});

export const parseQuery = (text: string): Query => {
  const t = fold(text).replace(/\\/g, "/").trim();
  const q: Query = { want: [], without: [], whole: t.replace(/\s+/g, " ") };
  for (const m of t.matchAll(/(-?)["“”„]([^"“”„]*)["“”„]?|(-?)(\S+)/g)) {
    const quoted = m[4] === undefined;
    let word = (quoted ? m[2] : m[4]).trim();
    if (!word || (!quoted && word === "-" && !m[3])) continue;
    // "what's up?" is a question, not a pattern.
    if (!quoted && word.length > 1 && /^[^*?]+\?$/.test(word)) word = word.slice(0, -1);
    const term = !quoted && /[*?]/.test(word) ? asPattern(word) : { text: word };
    (m[1] || m[3] ? q.without : q.want).push(term);
  }
  return q;
};

export const isEmptyQuery = (q: Query) => !q.want.length && !q.without.length;

const has = (t: Term, name: string, rel: string) =>
  "text" in t ? name.includes(t.text) || rel.includes(t.text) : t.pattern.test(name);

export const matchesQuery = (q: Query, fileName: string, relPath: string): boolean => {
  const name = fold(fileName);
  const rel = fold(relPath);
  return q.want.every((t) => has(t, name, rel)) && !q.without.some((t) => has(t, name, rel));
};

const startsAWord = (hay: string, needle: string) => {
  const digit = /^\p{N}/u.test(needle);
  if (!/^[\p{L}\p{N}]/u.test(needle)) return true;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    if (i === 0 || !/[\p{L}\p{N}]/u.test(hay[i - 1]) || digit !== /\p{N}/u.test(hay[i - 1])) return true;
  }
  return false;
};

/** How well a matching file fits; smaller is better. */
export const rankMatch = (q: Query, fileName: string): number => {
  const name = fold(fileName);
  const dot = name.lastIndexOf(".");
  if (q.whole && (name === q.whole || (dot > 0 && name.slice(0, dot) === q.whole))) return 0;
  const inside = q.want.filter((t) => "pattern" in t || name.includes(t.text));
  if (!inside.length) return 5;
  if (inside.length < q.want.length) return 4;
  if (!inside.every((t) => "pattern" in t || startsAWord(name, t.text))) return 3;
  return inside.some((t) => "text" in t && name.startsWith(t.text)) ? 1 : 2;
};

/** The parts of `text` to mark, as [from, to) pairs. */
export const matchedParts = (q: Query, text: string): [number, number][] => {
  const words = q.want.flatMap((t) => ("text" in t ? [t.text] : []));
  if (!words.length || !text) return [];
  // Folding can change lengths ("ß" is two letters), so remember where each came from.
  let folded = "";
  const from: number[] = [];
  let at = 0;
  for (const c of text) {
    const f = fold(c);
    for (let i = 0; i < f.length; i++) from.push(at);
    folded += f;
    at += c.length;
  }
  from.push(at);
  const hits: [number, number][] = [];
  for (const w of words) {
    for (let i = folded.indexOf(w); i >= 0; i = folded.indexOf(w, i + w.length)) {
      const last = from[i + w.length - 1];
      hits.push([from[i], Math.max(from[i + w.length], last + 1)]);
    }
  }
  hits.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const h of hits) {
    const prev = out[out.length - 1];
    if (prev && h[0] <= prev[1]) prev[1] = Math.max(prev[1], h[1]);
    else out.push([h[0], h[1]]);
  }
  return out;
};

const mistakesAllowed = (w: string) => {
  const n = [...w].length;
  if (n < 4 || n > 32 || /\p{N}/u.test(w)) return 0;
  return n < 8 ? 1 : 2;
};

/** Fewest typing mistakes that make `word` appear somewhere in `hay`. */
const mistakes = (hay: string, word: string): number => {
  const n = word.length;
  let before: number[] = [];
  let last = Array.from({ length: n + 1 }, (_, i) => i);
  let best = n;
  for (let h = 0; h < hay.length; h++) {
    const row = [0];
    for (let i = 1; i <= n; i++) {
      let v = Math.min(last[i - 1] + (word[i - 1] === hay[h] ? 0 : 1), last[i] + 1, row[i - 1] + 1);
      if (i > 1 && h > 0 && word[i - 1] === hay[h - 1] && word[i - 2] === hay[h]) v = Math.min(v, before[i - 2] + 1);
      row.push(v);
    }
    best = Math.min(best, row[n]);
    before = last;
    last = row;
  }
  return best;
};

/** Mistakes to accept for this file, or null when it doesn't fit even then. */
export const nearMatch = (q: Query, fileName: string, relPath: string): number | null => {
  const name = fold(fileName);
  const rel = fold(relPath);
  if (q.without.some((t) => has(t, name, rel))) return null;
  let sum = 0;
  for (const t of q.want) {
    if ("pattern" in t) {
      if (!t.pattern.test(name)) return null;
    } else if (!name.includes(t.text)) {
      if (rel.includes(t.text)) {
        sum += 1;
        continue;
      }
      const allowed = mistakesAllowed(t.text);
      if (!allowed) return null;
      const inName = mistakes(name, t.text);
      const inPath = inName <= allowed ? inName : mistakes(rel, t.text);
      if (inPath > allowed) return null;
      sum += 2 * inPath + (inName <= allowed ? 0 : 1);
    }
  }
  return sum;
};
