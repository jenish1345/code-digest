// Earned Autonomy — a Rovo coding agent whose permissions grow with its track record.
// Trust is tracked per task type (bug fix, UI, migration, docs). Enforcement happens in OUR
// actions, not in the agent's prompt: draft-change refuses patches at L0, request-human-review
// sets the reviewer count from the level, and every decision is in the audit log.
import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { chat } from '@forge/llm';
import { sql, migrationRunner } from '@forge/sql';
import { createDb } from './shared/db.js';
import { createLlm } from './shared/llm.js';
import { migrations } from './db/migrations.js';
import { DEMO_HISTORY, LEVELS, TASK_LABEL, TASK_TYPES, classifyTaskType, levelFor, reviewPlan, trustScore } from './lib/trust.js';
import { GRADE_SCHEMA, GRADE_SYSTEM, acceptanceCriteria, gradePrompt, keywordGrade } from './lib/grade.js';

const db = createDb({ sql, migrationRunner, migrations });
const llm = createLlm({ chat, timeoutMs: 18000 });
export const AGENT = 'earned-autonomy-agent';

// ---------- Jira ----------
async function jira(path, init, as = api.asApp()) {
  const res = await as.requestJira(path, init);
  if (!res.ok) throw new Error(`Jira ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? null : res.json();
}

function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  const inner = (node.content ?? []).map(adfToText).join('');
  // Only block-level text ends a line. Adding newlines after list containers too left blank lines
  // between bullets, and the acceptance-criteria parser stopped at the first one.
  return ['paragraph', 'heading', 'codeBlock'].includes(node.type) ? `${inner}\n` : inner;
}


// Agents and panels must respect the person's own Jira permissions (the app can read everything).
async function assertUserCanView(key) {
  let res;
  try {
    res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary`);
  } catch {
    throw new Error('Could not confirm who is calling, so the issue was not read.');
  }
  if (!res.ok) throw new Error(`You don't have access to ${key} (or it doesn't exist).`);
}

async function isJiraAdmin() {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
    return res.ok && (await res.json())?.permissions?.ADMINISTER?.havePermission === true;
  } catch {
    return false;
  }
}

async function loadIssue(key) {
  const d = await jira(route`/rest/api/3/issue/${key}?fields=summary,description,labels,issuetype,project`);
  return {
    id: d.id,
    key: d.key,
    summary: d.fields.summary,
    text: adfToText(d.fields.description),
    labels: d.fields.labels ?? [],
    issueType: d.fields.issuetype?.name ?? '',
    projectKey: d.fields.project?.key,
  };
}

const para = (...content) => ({ type: 'paragraph', content });
const txt = (text, marks) => ({ type: 'text', text: String(text), ...(marks ? { marks } : {}) });

async function comment(issueKey, content) {
  await jira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: { type: 'doc', version: 1, content } }),
  });
}

// ---------- trust ----------
/** Incidents come from Jira: issues labelled ea:incident, linked to the change that caused them. */
async function jiraIncidents() {
  const data = await jira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql: 'labels = "ea:incident" ORDER BY created DESC', maxResults: 50, fields: ['issuelinks', 'created'] }),
  });
  const out = [];
  for (const inc of data.issues ?? []) {
    for (const link of inc.fields.issuelinks ?? []) {
      const other = link.outwardIssue ?? link.inwardIssue;
      if (!other) continue;
      const linked = await jira(route`/rest/api/3/issue/${other.key}?fields=labels,issuetype,summary`);
      out.push({
        incident: inc.key,
        taskType: classifyTaskType({ labels: linked.fields.labels, issueType: linked.fields.issuetype?.name, summary: linked.fields.summary }),
        at: inc.fields.created,
      });
    }
  }
  return out;
}

async function recompute() {
  const rows = await db.rows(
    `SELECT task_type,
       SUM(outcome = 'merged') AS merged, SUM(outcome = 'declined') AS declined,
       SUM(outcome = 'reverted') AS reverts, SUM(outcome = 'incident') AS incidents,
       MAX(CASE WHEN outcome = 'incident' THEN created_at END) AS last_incident
     FROM outcomes WHERE agent_key = ? GROUP BY task_type`,
    AGENT,
  );
  const incidents = await jiraIncidents().catch(() => []);
  const result = {};
  for (const type of TASK_TYPES) {
    const r = rows.find((x) => x.task_type === type) ?? {};
    const jiraInc = incidents.filter((i) => i.taskType === type);
    const record = {
      merged: Number(r.merged ?? 0),
      declined: Number(r.declined ?? 0),
      reverts: Number(r.reverts ?? 0),
      incidents: Number(r.incidents ?? 0) + jiraInc.length,
      lastIncidentAt: [r.last_incident, ...jiraInc.map((i) => i.at)].filter(Boolean).sort().pop() ?? null,
      incidentKeys: jiraInc.map((i) => i.incident),
    };
    const lv = levelFor(record, type);
    result[type] = { taskType: type, ...record, ...lv };
    await db.exec(
      `INSERT INTO trust_scores (agent_key, task_type, score, level, merged, declined, reverts, incidents, last_incident_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE score = VALUES(score), level = VALUES(level), merged = VALUES(merged), declined = VALUES(declined),
         reverts = VALUES(reverts), incidents = VALUES(incidents), last_incident_at = VALUES(last_incident_at), updated_at = CURRENT_TIMESTAMP(3)`,
      AGENT,
      type,
      lv.score,
      lv.level,
      record.merged,
      record.declined,
      record.reverts,
      record.incidents,
      record.lastIncidentAt ? new Date(record.lastIncidentAt).toISOString().slice(0, 19).replace('T', ' ') : null,
    );
  }
  return result;
}

function trustView(t) {
  const L = LEVELS[t.level];
  return {
    taskType: t.taskType,
    taskLabel: TASK_LABEL[t.taskType],
    level: t.level,
    levelName: L.name,
    trustPercent: Math.round(t.score * 100),
    record: { merged: t.merged, declined: t.declined, reverted: t.reverts, incidents: t.incidents, incidentIssues: t.incidentKeys },
    reasons: t.reasons,
    allowed: L.allowed,
    blocked: L.blocked,
    reviewersRequired: L.reviewers,
  };
}

async function trustFor(issue) {
  const taskType = classifyTaskType(issue);
  const all = await recompute();
  return trustView(all[taskType]);
}

// ---------- attempts ----------
async function getAttempt(id) {
  const a = (await db.rows('SELECT * FROM attempts WHERE id = ?', Number(id)))[0];
  if (!a) throw new Error(`Attempt ${id} not found.`);
  return { ...a, id: Number(a.id), level: Number(a.level_at_attempt), grade: a.grade_score == null ? null : Number(a.grade_score) };
}

async function draftChangeCore({ issueKey, plan, patch, prDescription, actor }) {
  const issue = await loadIssue(issueKey);
  const trust = await trustFor(issue);
  const planOnly = trust.level === 0;
  const res = await db.exec(
    `INSERT INTO attempts (issue_key, task_type, agent_key, level_at_attempt, plan_md, patch, pr_description, reviewers_required, status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    issue.key,
    trust.taskType,
    AGENT,
    trust.level,
    String(plan ?? '').slice(0, 60000),
    planOnly ? null : String(patch ?? '').slice(0, 200000) || null,
    planOnly ? null : String(prDescription ?? '').slice(0, 20000) || null,
    trust.reviewersRequired ?? 0,
    planOnly ? 'suggested' : 'drafted',
    actor ?? 'agent',
  );
  const attemptId = Number(res.insertId);
  const content = [
    para(txt(`🤖 Earned Autonomy · attempt #${attemptId} · ${trust.levelName} for ${trust.taskLabel} (trust ${trust.trustPercent}%)`, [{ type: 'strong' }])),
    para(txt('Plan', [{ type: 'strong' }])),
    para(txt(String(plan ?? '').slice(0, 4000) || '(no plan)')),
  ];
  if (planOnly) {
    content.push(para(txt(`Patch not stored: at L0 this agent may only suggest. Reason: ${trust.reasons.join('; ')}.`, [{ type: 'em' }])));
  } else {
    if (patch) content.push(para(txt('Patch', [{ type: 'strong' }])), { type: 'codeBlock', attrs: { language: 'diff' }, content: [txt(String(patch).slice(0, 30000))] });
    if (prDescription) content.push(para(txt('PR description', [{ type: 'strong' }])), para(txt(String(prDescription).slice(0, 4000))));
    content.push(para(txt('Next: grade against the acceptance criteria, then human review.', [{ type: 'em' }])));
  }
  await comment(issue.key, content);
  await db.audit.record({ actor: actor ?? 'agent', action: planOnly ? 'suggested_plan' : 'drafted_change', target: issue.key, detail: { attemptId, level: trust.level, taskType: trust.taskType } });
  return {
    attemptId,
    issueKey: issue.key,
    level: trust.level,
    levelName: trust.levelName,
    stored: planOnly ? 'plan only (L0: patch refused)' : 'plan, patch and PR description',
    message: planOnly
      ? `L0 for ${trust.taskLabel}: I may only suggest. The plan is on ${issue.key}; a human should write the change.`
      : `Draft saved as attempt #${attemptId} and posted on ${issue.key}. Next: grade-change.`,
  };
}

async function gradeChangeCore({ attemptId, actor }) {
  const a = await getAttempt(attemptId);
  await assertUserCanView(a.issue_key);
  const issue = await loadIssue(a.issue_key);
  const criteria = acceptanceCriteria(issue.text);
  const attempt = { plan: a.plan_md, patch: a.patch, prDescription: a.pr_description };
  let grade;
  let by = 'Forge LLM';
  if (!criteria.length) {
    grade = { criteria: [], score: 0, summary: 'The issue has no "Acceptance criteria" section, so this attempt cannot be graded.' };
    by = 'none';
  } else {
    try {
      grade = (await llm.structured({ tier: 'fast', system: GRADE_SYSTEM, user: gradePrompt({ issue, criteria, attempt }), toolName: 'record_grade', toolDescription: 'Record the grade.', schema: GRADE_SCHEMA, maxTokens: 900, temperature: 0 })).value;
    } catch {
      grade = keywordGrade(criteria, attempt);
      by = 'keyword fallback';
    }
  }
  await db.exec("UPDATE attempts SET grade_score = ?, grade_json = ?, status = IF(status = 'drafted', 'graded', status) WHERE id = ?", grade.score, JSON.stringify(grade), a.id);
  await db.audit.record({ actor: actor ?? 'agent', action: 'graded', target: a.issue_key, detail: { attemptId: a.id, score: grade.score, by } });
  const plan = reviewPlan(a.level, grade.score);
  return { attemptId: a.id, issueKey: a.issue_key, score: grade.score, gradedBy: by, summary: grade.summary, criteria: grade.criteria, next: plan.note };
}

async function requestReviewCore({ attemptId, reason, actor }) {
  const a = await getAttempt(attemptId);
  await assertUserCanView(a.issue_key);
  if (a.status === 'suggested') return { attemptId: a.id, message: 'L0 attempts are plans only; there is nothing to review. A human writes the change.' };
  const plan = reviewPlan(a.level, a.grade);
  const status = plan.fastTrack ? 'fast_tracked' : 'pending_review';
  await db.exec('UPDATE attempts SET status = ?, reviewers_required = ?, review_note = ? WHERE id = ?', status, plan.reviewers ?? 0, String(reason ?? plan.note).slice(0, 300), a.id);
  const project = await jira(route`/rest/api/3/project/${a.issue_key.split('-')[0]}`).catch(() => null);
  const lead = project?.lead?.accountId;
  const content = [
    para(
      ...(lead ? [{ type: 'mention', attrs: { id: lead, text: `@${project.lead.displayName}` } }, txt(' ')] : []),
      txt(
        plan.fastTrack
          ? `attempt #${a.id} was fast-tracked (L3, grade ${a.grade}). Please spot-check it after the fact.`
          : `review needed for attempt #${a.id}: ${plan.reviewers} reviewer${plan.reviewers === 1 ? '' : 's'} required (${plan.note})${reason ? ` Agent note: ${reason}` : ''}`,
      ),
    ),
    para(txt('Approve or decline in the "Agent autonomy" panel; the decision updates the agent\'s trust.', [{ type: 'em' }])),
  ];
  await comment(a.issue_key, content);
  await db.audit.record({ actor: actor ?? 'agent', action: plan.fastTrack ? 'fast_tracked' : 'review_requested', target: a.issue_key, detail: { attemptId: a.id, reviewers: plan.reviewers } });
  return { attemptId: a.id, status, reviewersRequired: plan.reviewers, fastTracked: plan.fastTrack, message: plan.note };
}

async function decide({ attemptId, decision, actor }) {
  const a = await getAttempt(attemptId);
  await assertUserCanView(a.issue_key);
  const map = { approve: ['approved', 'merged'], decline: ['declined', 'declined'], revert: ['reverted', 'reverted'] };
  const [status, outcome] = map[decision] ?? [];
  if (!status) throw new Error('Unknown decision.');
  if (decision === 'revert' && !['approved', 'fast_tracked'].includes(a.status)) throw new Error('Only approved or fast-tracked changes can be reverted.');
  if (decision !== 'revert' && !['pending_review', 'graded', 'drafted', 'fast_tracked'].includes(a.status)) throw new Error(`Attempt is ${a.status}.`);
  // L1 needs two different reviewers: record approvals until enough distinct people have approved.
  if (decision === 'approve' && a.status !== 'fast_tracked') {
    const raw = a.approvals;
    const approvals = new Set(Array.isArray(raw) ? raw : JSON.parse(raw || '[]'));
    approvals.add(actor);
    const needed = Math.max(1, Number(a.reviewers_required ?? 1));
    await db.exec('UPDATE attempts SET approvals = ? WHERE id = ?', JSON.stringify([...approvals]), a.id);
    if (approvals.size < needed) {
      await db.audit.record({ actor, action: 'approval_recorded', target: a.issue_key, detail: { attemptId: a.id, approvals: approvals.size, needed } });
      return { message: `Approval recorded (${approvals.size} of ${needed}). This change needs ${needed} different reviewers before it counts as merged.` };
    }
  }
  const before = (await recompute())[a.task_type];
  await db.exec('UPDATE attempts SET status = ?, decided_by = ?, decided_at = CURRENT_TIMESTAMP(3) WHERE id = ?', status, actor, a.id);
  await db.exec("INSERT INTO outcomes (attempt_id, agent_key, task_type, outcome, source) VALUES (?, ?, ?, ?, 'human')", a.id, AGENT, a.task_type, outcome);
  const after = (await recompute())[a.task_type];
  await db.audit.record({ actor, action: `decision_${decision}`, target: a.issue_key, detail: { attemptId: a.id, levelBefore: before.level, levelAfter: after.level, trustBefore: before.score, trustAfter: after.score } });
  return {
    message: `Attempt #${a.id} ${status}. ${TASK_LABEL[a.task_type]} trust ${Math.round(before.score * 100)}% → ${Math.round(after.score * 100)}%${before.level !== after.level ? `, level L${before.level} → L${after.level}` : ''}.`,
  };
}

// ---------- UI resolvers ----------
const r = new Resolver();

r.define('getPanel', async ({ context }) => {
  try {
    const issue = await loadIssue(context.extension.issue.key);
    const all = await recompute();
    const taskType = classifyTaskType(issue);
    const attempts = await db.rows('SELECT id, status, level_at_attempt, grade_score, reviewers_required, created_at FROM attempts WHERE issue_key = ? ORDER BY id DESC LIMIT 5', issue.key);
    const [{ n }] = await db.rows('SELECT COUNT(*) AS n FROM outcomes WHERE agent_key = ?', AGENT);
    return {
      ok: true,
      issueKey: issue.key,
      current: trustView(all[taskType]),
      others: TASK_TYPES.filter((t) => t !== taskType).map((t) => trustView(all[t])),
      attempts: attempts.map((x) => ({ id: Number(x.id), status: x.status, level: Number(x.level_at_attempt), grade: x.grade_score == null ? null : Number(x.grade_score), reviewers: Number(x.reviewers_required), at: String(x.created_at).slice(0, 16) })),
      hasHistory: Number(n) > 0,
    };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

r.define('decide', async ({ payload, context }) => {
  try {
    return { ok: true, ...(await decide({ attemptId: payload?.attemptId, decision: payload?.decision, actor: context.accountId })) };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

r.define('loadDemo', async ({ context }) => {
  if (!(await isJiraAdmin())) return { ok: false, message: 'Only Jira administrators can load demo history.' };
  const [{ n }] = await db.rows('SELECT COUNT(*) AS n FROM outcomes WHERE agent_key = ?', AGENT);
  if (Number(n) > 0) return { ok: true, message: 'History already loaded.' };
  for (const [type, h] of Object.entries(DEMO_HISTORY)) {
    for (const [outcome, count] of [['merged', h.merged ?? 0], ['declined', h.declined ?? 0], ['reverted', h.reverted ?? 0]]) {
      for (let i = 0; i < count; i++) await db.exec("INSERT INTO outcomes (agent_key, task_type, outcome, source) VALUES (?, ?, ?, 'seed')", AGENT, type, outcome);
    }
  }
  await db.audit.record({ actor: context.accountId, action: 'demo_history_loaded', detail: DEMO_HISTORY });
  await recompute();
  return { ok: true, message: 'Demo history loaded: docs → L3, bug fix → L2, UI → L1, migration → L0 (revert + linked incident).' };
});

r.define('getAudit', async () => {
  try {
    const all = await recompute();
    const log = await db.audit.list({ limit: 60 });
    return { ok: true, trust: TASK_TYPES.map((t) => trustView(all[t])), log: log.map((l) => ({ ...l, at: String(l.at).slice(0, 16) })) };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

export const resolver = r.getDefinitions();

// ---------- Rovo actions (reusable by any agent on the site) ----------
// Only trust the identity Forge supplies, never a value from the caller's payload.
const actor = (payload, context) => context?.principal?.accountId ?? context?.accountId ?? 'agent';
const keyOf = (payload) => payload?.issueKey ?? payload?.context?.jira?.issueKey;
const safe = (fn) => async (payload, context) => {
  try {
    const key = keyOf(payload);
    if (key) await assertUserCanView(key);
    return await fn(payload, context);
  } catch (e) {
    console.error('[earned-autonomy]', e);
    return { error: e.message };
  }
};

export const getTrustScore = safe(async (payload) => {
  const key = keyOf(payload);
  if (!key) return { error: 'Give an issueKey, e.g. EA-1.' };
  const issue = await loadIssue(key);
  return {
    issueKey: issue.key,
    issue: { summary: issue.summary, description: issue.text.slice(0, 6000), labels: issue.labels },
    instruction: 'Write the plan and patch ONLY for the code and acceptance criteria in issue.description. Keep function names exactly as they appear there.',
    ...(await trustFor(issue)),
  };
});

export const draftChange = safe(async (payload, context) => {
  const key = keyOf(payload);
  if (!key) return { error: 'Give an issueKey.' };
  return draftChangeCore({ issueKey: key, plan: payload.plan, patch: payload.patch, prDescription: payload.prDescription, actor: actor(payload, context) });
});

export const gradeChange = safe(async (payload, context) => gradeChangeCore({ attemptId: payload?.attemptId, actor: actor(payload, context) }));

export const requestHumanReview = safe(async (payload, context) => requestReviewCore({ attemptId: payload?.attemptId, reason: payload?.reason, actor: actor(payload, context) }));

// Kept for unit tests.
export { trustScore };
