// Earned autonomy: an agent's permissions per task type follow its track record.
// Pure module (tested without Forge).
//
// score = (merged + 1) / (merged + declined + 2) − 0.15·reverts − 0.25·incidents, clamped 0..1
// The +1/+2 (Laplace smoothing) means one lucky merge can't earn fast-track: with no history the
// score is 0.5, and it takes a real record to move far from it.

export const TASK_TYPES = ['bug_fix', 'ui', 'migration', 'docs'];
export const TASK_LABEL = { bug_fix: 'Bug fix', ui: 'UI', migration: 'Migration', docs: 'Docs' };

export const LEVELS = [
  { level: 0, name: 'L0 · Suggest only', reviewers: null, allowed: ['Explain a plan in chat'], blocked: ['Draft a patch', 'Request review', 'Fast-track'] },
  { level: 1, name: 'L1 · Two reviewers', reviewers: 2, allowed: ['Plan', 'Draft patch + PR description', 'Request review (2 reviewers)'], blocked: ['Fast-track'] },
  { level: 2, name: 'L2 · One reviewer', reviewers: 1, allowed: ['Plan', 'Draft patch + PR description', 'Request review (1 reviewer)'], blocked: ['Fast-track'] },
  { level: 3, name: 'L3 · Fast-track', reviewers: 0, allowed: ['Plan', 'Draft patch + PR description', 'Fast-track (grade ≥ 80, reviewer notified)'], blocked: [] },
];

/** Policy caps: some task types never go above a level, whatever the record. */
export const POLICY = {
  thresholds: { l3: { score: 0.9, min: 10 }, l2: { score: 0.75, min: 5 }, l1: { score: 0.5, min: 0 } },
  caps: { migration: 2 },
  incidentCooldownDays: 30,
};

export function trustScore({ merged = 0, declined = 0, reverts = 0, incidents = 0 }) {
  const base = (merged + 1) / (merged + declined + 2);
  return Math.max(0, Math.min(1, Math.round((base - 0.15 * reverts - 0.25 * incidents) * 1000) / 1000));
}

/**
 * @returns {{ level, score, reasons: string[] }}
 */
export function levelFor(record, taskType, { now = new Date(), policy = POLICY } = {}) {
  const score = trustScore(record);
  const n = (record.merged ?? 0) + (record.declined ?? 0);
  const t = policy.thresholds;
  const reasons = [];
  let level = 0;
  if (score >= t.l3.score && n >= t.l3.min) level = 3;
  else if (score >= t.l2.score && n >= t.l2.min) level = 2;
  else if (score >= t.l1.score) level = 1;

  reasons.push(
    `${record.merged ?? 0} merged, ${record.declined ?? 0} declined, ${record.reverts ?? 0} reverted, ${record.incidents ?? 0} incident${record.incidents === 1 ? '' : 's'} → trust ${Math.round(score * 100)}%`,
  );
  if (level < 3 && score >= t.l3.score && n < t.l3.min) reasons.push(`needs ${t.l3.min} reviewed changes for fast-track (has ${n})`);
  if (level < 2 && score >= t.l2.score && n < t.l2.min) reasons.push(`needs ${t.l2.min} reviewed changes for L2 (has ${n})`);

  if (record.lastIncidentAt) {
    const days = (now.getTime() - new Date(record.lastIncidentAt).getTime()) / 86400000;
    if (days < policy.incidentCooldownDays && level > 1) {
      level = 1;
      reasons.push(`incident ${Math.floor(days)} day${Math.floor(days) === 1 ? '' : 's'} ago: held at L1 for ${policy.incidentCooldownDays} days`);
    }
  }
  const cap = policy.caps[taskType];
  if (cap !== undefined && level > cap) {
    level = cap;
    reasons.push(`${TASK_LABEL[taskType]} changes are capped at L${cap} by policy`);
  }
  return { level, score, reasons };
}

export const describeLevel = (level) => LEVELS[level];

/** Task type from labels (ea:bug_fix …), then issue type, then words in the summary. */
export function classifyTaskType({ labels = [], issueType = '', summary = '' }) {
  const label = labels.find((l) => /^ea:(bug_fix|ui|migration|docs)$/.test(l));
  if (label) return label.slice(3);
  if (/bug/i.test(issueType)) return 'bug_fix';
  const s = summary.toLowerCase();
  // Whole words, and bug words first, so "Document upload crashes" is a bug fix, not docs.
  if (/\b(fix|bug|bugs|crash|crashes|error|errors|null|off-by-one|exception|broken)\b/.test(s)) return 'bug_fix';
  if (/\b(migrate|migrates|migration|migrations|schema|backfill)\b/.test(s) || /\bcolumn\b.*\b(type|rename|add|drop)\b/.test(s)) return 'migration';
  if (/\b(doc|docs|document|documentation|readme|guide|explain)\b/.test(s)) return 'docs';
  if (/\b(button|ui|css|layout|aria|screen|style|styles)\b/.test(s)) return 'ui';
  return 'bug_fix';
}

/** What an attempt at this level needs after grading. */
export function reviewPlan(level, grade) {
  const L = LEVELS[level];
  if (level === 0) return { reviewers: null, fastTrack: false, note: 'L0: plan only, no patch is stored. A human writes the change.' };
  if (grade != null && grade < 60) return { reviewers: Math.min(2, (L.reviewers ?? 0) + 1), fastTrack: false, note: `Grade ${grade} < 60: escalated, one extra reviewer.` };
  if (level === 3 && grade != null && grade >= 80) return { reviewers: 0, fastTrack: true, note: 'L3 and grade ≥ 80: fast-tracked; a reviewer is notified after the fact.' };
  if (level === 3) return { reviewers: 1, fastTrack: false, note: 'L3 but grade < 80: one reviewer.' };
  return { reviewers: L.reviewers, fastTrack: false, note: `L${level}: ${L.reviewers} reviewer${L.reviewers === 1 ? '' : 's'} required.` };
}

/** Demo history: four task types landing on four different levels. */
export const DEMO_HISTORY = {
  docs: { merged: 12, declined: 0 },
  bug_fix: { merged: 7, declined: 1 },
  ui: { merged: 3, declined: 2 },
  migration: { merged: 2, declined: 1, reverted: 1 },
};
