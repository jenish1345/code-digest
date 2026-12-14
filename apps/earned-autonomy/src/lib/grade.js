// Grader: scores an attempt (plan + patch + PR description) against the issue's acceptance
// criteria. Forge LLM does the judging; a keyword check is the fallback. Pure helpers here.

export function acceptanceCriteria(text) {
  const src = String(text ?? '');
  const m = src.match(/acceptance criteria\s*:?\s*\n([\s\S]*)/i);
  if (!m) return [];
  const lines = [];
  for (const raw of m[1].split('\n')) {
    const line = raw.trim();
    if (!line) {
      if (lines.length) break;
      continue;
    }
    if (/^#+\s|^[A-Z][a-z ]+:$/.test(line) && lines.length) break;
    const item = line.replace(/^([-*•]|\d+[.)])\s*/, '').trim();
    if (item) lines.push(item);
  }
  return lines.slice(0, 12);
}

export const GRADE_SCHEMA = {
  type: 'object',
  required: ['criteria', 'score', 'summary'],
  properties: {
    criteria: {
      type: 'array',
      items: {
        type: 'object',
        required: ['criterion', 'pass', 'reason'],
        properties: {
          criterion: { type: 'string', maxLength: 300 },
          pass: { type: 'boolean' },
          reason: { type: 'string', maxLength: 240 },
        },
      },
    },
    score: { type: 'integer', minimum: 0, maximum: 100 },
    summary: { type: 'string', maxLength: 300 },
  },
};

export const GRADE_SYSTEM = `You are a strict code reviewer. Grade a proposed change against the issue's acceptance criteria.
For EACH criterion: pass = true only if the plan, patch or PR description clearly satisfies it (a test that is only promised does not pass).
score = 0-100: share of criteria passed, minus points for risky or unrelated changes.
summary = one sentence for the reviewer. Be concrete; do not invent code that isn't there.`;

export function gradePrompt({ issue, criteria, attempt }) {
  return [
    `ISSUE ${issue.key}: ${issue.summary}`,
    '',
    'ACCEPTANCE CRITERIA:',
    ...criteria.map((c, i) => `${i + 1}. ${c}`),
    '',
    'PLAN:',
    String(attempt.plan ?? '').slice(0, 3000),
    '',
    'PATCH:',
    String(attempt.patch ?? '(none)').slice(0, 6000),
    '',
    'PR DESCRIPTION:',
    String(attempt.prDescription ?? '(none)').slice(0, 2000),
  ].join('\n');
}

const STOP = new Set('the a an and or of to for in on with is are be when no not every all any existing'.split(' '));
/** Fallback: a criterion "passes" when most of its distinctive words appear in the attempt. */
export function keywordGrade(criteria, attempt) {
  const hay = `${attempt.plan} ${attempt.patch} ${attempt.prDescription}`.toLowerCase();
  const results = criteria.map((c) => {
    const words = c.toLowerCase().replace(/[^a-z0-9() ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
    const hit = words.filter((w) => hay.includes(w)).length;
    const pass = words.length > 0 && hit / words.length >= 0.6;
    return { criterion: c, pass, reason: pass ? 'Mentioned in the attempt.' : 'Not clearly addressed.' };
  });
  const score = criteria.length ? Math.round((100 * results.filter((r) => r.pass).length) / criteria.length) : 0;
  return { criteria: results, score, summary: 'Keyword check (AI grading unavailable).' };
}
