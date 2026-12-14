import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trustScore, levelFor, classifyTaskType, reviewPlan, DEMO_HISTORY } from '../src/lib/trust.js';
import { acceptanceCriteria, keywordGrade, gradePrompt } from '../src/lib/grade.js';

test('trust score: smoothing, reverts and incidents', () => {
  assert.equal(trustScore({}), 0.5);
  assert.equal(trustScore({ merged: 1 }), 0.667);
  assert.equal(trustScore({ merged: 12 }), 0.929);
  assert.equal(trustScore({ merged: 2, declined: 1, reverts: 1, incidents: 1 }), 0.2);
});

test('demo history lands each task type on a different level', () => {
  const lv = (type, extra = {}) => {
    const h = DEMO_HISTORY[type];
    return levelFor({ merged: h.merged, declined: h.declined, reverts: h.reverted ?? 0, incidents: 0, ...extra }, type).level;
  };
  assert.equal(lv('docs'), 3);
  assert.equal(lv('bug_fix'), 2);
  assert.equal(lv('ui'), 1);
  assert.equal(lv('migration', { incidents: 1 }), 0);
});

test('one lucky merge is not enough; L3 needs volume', () => {
  assert.equal(levelFor({ merged: 1 }, 'docs').level, 1);
  const r = levelFor({ merged: 9 }, 'docs');
  assert.equal(r.level, 2);
  assert.ok(r.reasons.some((x) => /needs 10 reviewed changes/.test(x)));
});

test('policy cap and incident cooldown', () => {
  const m = levelFor({ merged: 30 }, 'migration');
  assert.equal(m.level, 2);
  assert.ok(m.reasons.some((x) => /capped at L2/.test(x)));
  const recent = levelFor({ merged: 30, lastIncidentAt: '2026-12-01' }, 'docs', { now: new Date('2026-12-12') });
  assert.equal(recent.level, 1);
});

test('task type from label, issue type, then words', () => {
  assert.equal(classifyTaskType({ labels: ['ea:ui'] }), 'ui');
  assert.equal(classifyTaskType({ issueType: 'Bug' }), 'bug_fix');
  assert.equal(classifyTaskType({ summary: 'Migrate user_settings.theme column' }), 'migration');
  assert.equal(classifyTaskType({ summary: 'Document the retry policy' }), 'docs');
});

test('review plan: L0 plan-only, escalation on low grade, L3 fast-track', () => {
  assert.equal(reviewPlan(0, 90).reviewers, null);
  assert.equal(reviewPlan(2, 40).reviewers, 2);
  assert.deepEqual([reviewPlan(3, 85).fastTrack, reviewPlan(3, 85).reviewers], [true, 0]);
  assert.equal(reviewPlan(1, 90).reviewers, 2);
});

const desc = `The last page is never shown.

\`\`\`js
export function pageCount(total, size) { return Math.floor(total / size); }
\`\`\`
Acceptance criteria
- pageCount(50, 10) returns 5
- pageCount(51, 10) returns 6
- pageCount(0, 10) returns 0
- A unit test covers all three cases`;

test('acceptance criteria are extracted from the seeded description', () => {
  assert.deepEqual(acceptanceCriteria(desc), ['pageCount(50, 10) returns 5', 'pageCount(51, 10) returns 6', 'pageCount(0, 10) returns 0', 'A unit test covers all three cases']);
  assert.deepEqual(acceptanceCriteria('no criteria here'), []);
});

test('keyword fallback grade and prompt', () => {
  const crit = acceptanceCriteria(desc);
  const g = keywordGrade(crit, { plan: 'Use Math.ceil', patch: 'return Math.ceil(total / size); // unit test covers all three cases', prDescription: '' });
  assert.equal(g.criteria[3].pass, true);
  assert.ok(g.score >= 25);
  assert.match(gradePrompt({ issue: { key: 'EA-1', summary: 's' }, criteria: crit, attempt: { plan: 'p' } }), /1\. pageCount\(50, 10\) returns 5/);
});
