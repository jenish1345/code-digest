// Pure text helpers: keyword extraction, a cheap lexical similarity used to pre-filter
// candidates before the LLM sees them, "Last reviewed" detection, and ADF/HTML → text.
// No Forge imports, so this is unit-tested directly.

const STOP = new Set(
  `a an the and or but if then else for to of in on at by with from into onto over under about as is are was were be been being
  this that these those it its we our you your they their them he she his her i me my mine
  do does did done doing have has had having can could should would will shall may might must
  new create make add build set get use using via per each every all any some more most less least
  not no yes than too very just also only so such what which who whom whose when where why how
  need needs want wants please task tasks issue issues page pages work item items project team teams
  see link links etc eg ie one two three first second next last up down out off again
  plan plans planning question questions open still short then switch start started want wants going team's`.split(/\s+/),
);

/** Very light stemmer: enough that onboarding/onboard/onboards and analyse/analysis meet. */
export function stem(word) {
  let w = word;
  // Plurals first: policies→policy, processes→process, statuses→status (but keep "process", "status").
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (/(?:s|x|z|ch|sh)es$/.test(w) && w.length > 5) w = w.slice(0, -2);
  else if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w) && w.length > 4) w = w.slice(0, -1);
  for (const suffix of ['ations', 'ation', 'ings', 'ing', 'ers', 'er', 'ied', 'ed', 'is', 'e']) {
    if (w.length - suffix.length >= 4 && w.endsWith(suffix)) {
      w = w.slice(0, -suffix.length);
      break;
    }
  }
  return w;
}

export function tokenize(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
}

/**
 * The most distinctive words of a title + body. Title words count triple, because a
 * summary like "Onboard a new analytics vendor" carries the goal.
 * Returns the original (unstemmed) words so they work in JQL/CQL text search.
 */
export function keywords(title, body = '', max = 6) {
  const score = new Map();
  const surface = new Map();
  const add = (w, weight) => {
    const s = stem(w);
    score.set(s, (score.get(s) ?? 0) + weight);
    if (!surface.has(s) || w.length < surface.get(s).length) surface.set(s, w);
  };
  tokenize(title).forEach((w) => add(w, 3));
  tokenize(body).slice(0, 200).forEach((w) => add(w, 1));
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, max)
    .map(([s]) => surface.get(s));
}

/** Share of the goal's distinctive stems that also appear in the candidate (0..1). */
export function lexicalScore(goalTitle, goalBody, candidateText) {
  return termScore(keywords(goalTitle, goalBody, 10), candidateText);
}

/**
 * Share of search terms found in the candidate (0..1). A multi-word term ("single sign-on")
 * counts when all its words are present.
 */
export function termScore(terms, candidateText) {
  const groups = terms.map((t) => tokenize(t).map(stem)).filter((g) => g.length);
  if (!groups.length) return 0;
  const cand = new Set(tokenize(candidateText).map(stem));
  return groups.filter((g) => g.every((w) => cand.has(w))).length / groups.length;
}

export function sharedKeywords(goalTitle, goalBody, candidateText, max = 4) {
  const cand = new Set(tokenize(candidateText).map(stem));
  return keywords(goalTitle, goalBody, 10)
    .filter((w) => cand.has(stem(w)))
    .slice(0, max);
}

/** Finds "Last reviewed: 2024-02-12" (common in KB pages) → ISO date string or null. */
export function lastReviewed(text) {
  const m = String(text ?? '').match(/last\s+reviewed:?\s*(\d{4}-\d{2}-\d{2})/i);
  return m ? m[1] : null;
}

/** True if the work's freshest known date is older than staleAfterDays. */
export function isStale({ reviewedAt, updatedAt }, staleAfterDays, now = new Date()) {
  const dates = [reviewedAt, updatedAt].filter(Boolean).map((d) => new Date(d).getTime()).filter(Number.isFinite);
  if (!dates.length) return false;
  // A "Last reviewed" line is more honest than the edit timestamp (a typo fix bumps the timestamp).
  const freshest = reviewedAt ? new Date(reviewedAt).getTime() : Math.max(...dates);
  return now.getTime() - freshest > staleAfterDays * 86400000;
}

export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'mention') return node.attrs?.text ?? '';
  const inner = (node.content ?? []).map(adfToText).join(node.type === 'doc' ? '\n' : ' ');
  return ['paragraph', 'heading', 'listItem', 'codeBlock'].includes(node.type) ? `${inner}\n` : inner;
}

export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(br|\/p|\/h\d|\/li|\/pre)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n+/g, '\n')
    .trim();
}

export const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Stable short id for a typed goal (FNV-1a over the normalised text). */
export function goalId(goal) {
  let h = 0x811c9dc5;
  for (const ch of goal.toLowerCase().replace(/\s+/g, ' ').trim()) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `goal:${h.toString(16).padStart(8, '0')}`;
}

