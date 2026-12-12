// PII Shield — Forge entry point.
// Every AI that reads JSM tickets through PII Shield (Rovo agents, external MCP clients) only
// sees tokens like [PATIENT_1]. Tickets are tokenized within seconds of create/update/comment.
// Real values live only in Forge's encrypted secret store; people in a permitted group can
// reveal them with a stated reason, and every reveal is audited.
import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { chat } from '@forge/llm';
import { kvs } from '@forge/kvs';
import { sql, migrationRunner } from '@forge/sql';
import { Queue } from '@forge/events';
import { createHmac, randomBytes } from 'node:crypto';
import { createDb } from './shared/db.js';
import { createLlm } from './shared/llm.js';
import { migrations } from './db/migrations.js';
import { PRESETS } from './lib/detect.js';
import { createVault, localTokens, restore } from './lib/vault.js';
import { adfText, maskAdf, maskText, mergeCounts } from './lib/masker.js';

const db = createDb({ sql, migrationRunner, migrations });
const llm = createLlm({ chat, timeoutMs: 20000 });
const scanQueue = new Queue({ key: 'pii-scan' });

// ---------- settings, salt, vault ----------
export const DEFAULT_SETTINGS = { permittedGroup: 'pii-shield-unmask', projects: {}, defaultPreset: 'healthcare', aiPass: true };

async function settings() {
  try {
    return { ...DEFAULT_SETTINGS, ...((await kvs.get('settings')) ?? {}) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function presetFor(cfg, project) {
  if (cfg.projects?.[project.key]) return cfg.projects[project.key];
  if (/fin|bank|pay|loan|card/i.test(`${project.key} ${project.name}`)) return 'finance';
  return cfg.defaultPreset;
}

let saltPromise;
function salt() {
  saltPromise ??= (async () => {
    let s = await kvs.getSecret('salt');
    if (!s) {
      s = randomBytes(32).toString('hex');
      await kvs.setSecret('salt', s);
    }
    return s;
  })();
  return saltPromise;
}

async function vault() {
  const key = await salt();
  return createVault({ kvs, hmac: (s) => createHmac('sha256', key).update(s).digest('hex') });
}

// ---------- Jira helpers (as the app: masking must work for every ticket) ----------
async function jiraJson(path, init) {
  const res = await api.asApp().requestJira(path, init);
  if (!res.ok) {
    const err = new Error(`Jira ${res.status}: ${(await res.text()).slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

async function loadIssue(idOrKey) {
  return jiraJson(route`/rest/api/3/issue/${idOrKey}?fields=summary,description,comment,project`);
}

async function putIssue(id, fields) {
  for (const notify of [false, true]) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${id}?notifyUsers=${String(notify)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    });
    if (res.ok) return;
    if (!notify && (res.status === 400 || res.status === 403)) continue; // notifyUsers=false needs admin rights on some sites
    throw new Error(`Updating the ticket failed (HTTP ${res.status})`);
  }
}

async function putComment(issueId, commentId, body) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueId}/comment/${commentId}?notifyUsers=false`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) throw new Error(`Updating a comment failed (HTTP ${res.status})`);
}

async function inGroup(accountId, group) {
  if (!accountId) return false;
  const res = await api.asApp().requestJira(route`/rest/api/3/user/groups?accountId=${accountId}`);
  if (!res.ok) return false;
  return (await res.json()).some((g) => g.name === group);
}

async function displayName(accountId) {
  const res = await api.asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`);
  return res.ok ? (await res.json()).displayName : accountId;
}

// ---------- the core: mask one ticket ----------
/**
 * @param write  true → rewrite the ticket (trigger, Scan now, bulk). false → only return a
 *               tokenized view (AI tools): the ticket itself is left untouched.
 */
async function processIssue(idOrKey, { source, write, onlyServiceDesk = false }) {
  const cfg = await settings();
  const issue = await loadIssue(idOrKey);
  const project = issue.fields.project;
  if (onlyServiceDesk && project.projectTypeKey !== 'service_desk' && !cfg.projects?.[project.key]) {
    return { skipped: true, reason: 'not a service project' };
  }
  const preset = presetFor(cfg, project);
  const v = await vault();
  const tokenFor = (type, value) => v.tokenFor(issue.id, type, value);
  const ai = cfg.aiPass ? llm : null;

  const summary = await maskText({ text: issue.fields.summary, preset, tokenFor, llm: ai });
  const desc =
    typeof issue.fields.description === 'string'
      ? await maskText({ text: issue.fields.description, preset, tokenFor, llm: ai })
      : await maskAdf({ doc: issue.fields.description, preset, tokenFor, llm: ai });
  const comments = [];
  for (const c of (issue.fields.comment?.comments ?? []).slice(-20)) {
    comments.push({ id: c.id, author: c.author?.displayName, ...(await maskAdf({ doc: c.body, preset, tokenFor, llm: ai })) });
  }

  const summaryChanged = summary.text !== issue.fields.summary;
  const descChanged = typeof issue.fields.description === 'string' ? desc.text !== issue.fields.description : desc.changed;
  const changed = summaryChanged || descChanged || comments.some((c) => c.changed);

  if (write && changed) {
    const fields = {};
    if (summaryChanged) fields.summary = summary.text.slice(0, 255);
    if (descChanged) fields.description = desc.doc ?? desc.text;
    if (Object.keys(fields).length) await putIssue(issue.id, fields);
    for (const c of comments.filter((x) => x.changed)) await putComment(issue.id, c.id, c.doc);
  }

  const counts = mergeCounts(summary.counts, desc.counts, ...comments.map((c) => c.counts));
  const llmUsed = summary.llmUsed || desc.llmUsed || comments.some((c) => c.llmUsed);
  await db.exec(
    'INSERT INTO scans (issue_key, fields, preset, counts, llm_used, trigger_source, changed) VALUES (?, ?, ?, ?, ?, ?, ?)',
    issue.key,
    `summary,description,comments:${comments.length}`,
    preset,
    JSON.stringify(counts),
    llmUsed ? 1 : 0,
    source,
    write && changed ? 1 : 0,
  );
  await db.audit.record({ actor: 'app', action: write && changed ? 'masked_ticket' : 'scanned_ticket', target: issue.key, detail: { counts, source } });

  return {
    issueKey: issue.key,
    issueId: issue.id,
    preset,
    counts,
    changed,
    written: write && changed,
    llmUsed,
    notes: [...new Set([...summary.notes, ...desc.notes, ...comments.flatMap((c) => c.notes)])],
    view: {
      summary: summary.text,
      description: desc.doc ? adfText(desc.doc) : desc.text,
      comments: comments.map((c) => ({ author: c.author, text: adfText(c.doc) })),
    },
  };
}

// ---------- reveal (unmask) with permission check + audit ----------
async function unmask({ issueKey, tokens, reason, accountId, channel }) {
  const why = String(reason ?? '').trim();
  if (why.length < 5) throw new Error('Give a reason (at least 5 characters). It is recorded in the audit log.');
  const cfg = await settings();
  const issue = await jiraJson(route`/rest/api/3/issue/${issueKey}?fields=summary`);
  const v = await vault();
  const wanted = tokens?.length ? tokens : (await v.index(issue.id)).map((t) => t.token);
  const allowed = await inGroup(accountId, cfg.permittedGroup);
  await db.exec(
    'INSERT INTO unmask_events (issue_key, tokens, account_id, reason, channel, allowed) VALUES (?, ?, ?, ?, ?, ?)',
    issue.key,
    JSON.stringify(wanted.slice(0, 100)),
    accountId ?? 'unknown',
    why.slice(0, 500),
    channel,
    allowed ? 1 : 0,
  );
  await db.audit.record({ actor: accountId ?? 'unknown', action: allowed ? 'unmask' : 'unmask_denied', target: issue.key, detail: { tokens: wanted.length, channel } });
  if (!allowed) return { allowed: false, group: cfg.permittedGroup, values: {} };
  return { allowed: true, values: await v.reveal(issue.id, wanted) };
}

// ---------- triggers + background scan ----------
export async function onRequestChanged(event) {
  const id = event?.issue?.id ?? event?.issue?.key;
  if (!id) return;
  try {
    const r = await processIssue(id, { source: 'event', write: true, onlyServiceDesk: true });
    if (!r.skipped) console.log(`[pii-shield] ${r.issueKey}: ${JSON.stringify(r.counts)} masked=${r.written} llm=${r.llmUsed}`);
  } catch (e) {
    console.error('[pii-shield] masking failed', e.message);
  }
}

export async function scanWorker(event) {
  const id = event?.body?.issueId ?? event?.payload?.body?.issueId;
  try {
    const r = await processIssue(id, { source: 'bulk', write: true });
    console.log(`[pii-shield] bulk ${r.issueKey}: ${JSON.stringify(r.counts)} masked=${r.written}`);
  } catch (e) {
    console.error('[pii-shield] bulk scan failed', id, e.message);
  }
}

// ---------- UI resolvers ----------
const r = new Resolver();

async function ticketStatus(issueId, issueKey, accountId) {
  const cfg = await settings();
  const v = await vault();
  const [last] = await db.rows('SELECT * FROM scans WHERE issue_key = ? ORDER BY at DESC, id DESC LIMIT 1', issueKey);
  const reveals = await db.rows(
    'SELECT account_id, reason, channel, allowed, at FROM unmask_events WHERE issue_key = ? ORDER BY at DESC, id DESC LIMIT 5',
    issueKey,
  );
  const names = {};
  for (const e of reveals) names[e.account_id] ??= await displayName(e.account_id).catch(() => e.account_id);
  return {
    issueKey,
    tokens: await v.index(issueId),
    lastScan: last ? { at: String(last.at).slice(0, 16), preset: last.preset, counts: typeof last.counts === 'string' ? JSON.parse(last.counts) : last.counts, llmUsed: Boolean(Number(last.llm_used)), source: last.trigger_source } : null,
    presetLabel: last ? PRESETS[last.preset]?.label : null,
    canUnmask: await inGroup(accountId, cfg.permittedGroup),
    group: cfg.permittedGroup,
    reveals: reveals.map((e) => ({ who: names[e.account_id], reason: e.reason, channel: e.channel, allowed: Boolean(Number(e.allowed)), at: String(e.at).slice(0, 16) })),
  };
}

r.define('getStatus', async ({ context }) => {
  try {
    const { id, key } = context.extension.issue;
    return { ok: true, ...(await ticketStatus(id, key, context.accountId)) };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

r.define('scanNow', async ({ context }) => {
  try {
    const res = await processIssue(context.extension.issue.id, { source: 'panel', write: true });
    return { ok: true, counts: res.counts, written: res.written, notes: res.notes };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

r.define('reveal', async ({ payload, context }) => {
  try {
    const res = await unmask({ issueKey: context.extension.issue.key, tokens: payload?.tokens, reason: payload?.reason, accountId: context.accountId, channel: 'panel' });
    return { ok: true, ...res };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

r.define('getAdmin', async () => {
  try {
    const cfg = await settings();
    const projects = (await jiraJson(route`/rest/api/3/project/search?typeKey=service_desk&maxResults=50`)).values ?? [];
    const stats = await db.rows(
      `SELECT issue_key, MAX(at) AS last_at, SUM(changed) AS masked_runs FROM scans GROUP BY issue_key ORDER BY last_at DESC LIMIT 200`,
    );
    const totals = await db.rows('SELECT counts FROM scans WHERE changed = TRUE');
    const unmasks = await db.rows('SELECT issue_key, account_id, reason, channel, allowed, at FROM unmask_events ORDER BY at DESC, id DESC LIMIT 30');
    const names = {};
    for (const e of unmasks) names[e.account_id] ??= await displayName(e.account_id).catch(() => e.account_id);
    return {
      ok: true,
      settings: cfg,
      projects: projects.map((p) => ({ key: p.key, name: p.name, preset: presetFor(cfg, p) })),
      ticketsProtected: stats.filter((s) => Number(s.masked_runs) > 0).length,
      ticketsScanned: stats.length,
      itemsMasked: mergeCounts(...totals.map((t) => (typeof t.counts === 'string' ? JSON.parse(t.counts) : t.counts))),
      unmasks: unmasks.map((e) => ({ ...e, who: names[e.account_id], allowed: Boolean(Number(e.allowed)), at: String(e.at).slice(0, 16) })),
    };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

r.define('saveSettings', async ({ payload, context }) => {
  const cur = await settings();
  const next = {
    ...cur,
    permittedGroup: String(payload?.permittedGroup ?? cur.permittedGroup).trim() || cur.permittedGroup,
    aiPass: payload?.aiPass ?? cur.aiPass,
    projects: { ...cur.projects, ...(payload?.projects ?? {}) },
  };
  for (const [k, v] of Object.entries(next.projects)) if (!PRESETS[v]) delete next.projects[k];
  await kvs.set('settings', next);
  await db.audit.record({ actor: context.accountId, action: 'settings_changed', detail: { permittedGroup: next.permittedGroup, aiPass: next.aiPass, projects: next.projects } });
  return { ok: true, settings: next };
});

r.define('scanProject', async ({ payload, context }) => {
  try {
    const key = String(payload?.projectKey ?? '').replace(/[^A-Z0-9_]/gi, '');
    const data = await jiraJson(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql: `project = ${key} ORDER BY created DESC`, maxResults: 100, fields: ['summary'] }),
    });
    const ids = (data.issues ?? []).map((i) => i.id);
    for (let i = 0; i < ids.length; i += 50) await scanQueue.push(ids.slice(i, i + 50).map((issueId) => ({ body: { issueId } })));
    await db.audit.record({ actor: context.accountId, action: 'bulk_scan_started', target: key, detail: { tickets: ids.length } });
    return { ok: true, queued: ids.length };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

r.define('exportAudit', async ({ payload, context }) => {
  try {
    const spaceKey = String(payload?.spaceKey ?? '').trim();
    const sres = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?keys=${spaceKey}`);
    const space = sres.ok ? (await sres.json()).results?.[0] : null;
    if (!space) throw new Error(`Space "${spaceKey}" not found, or Confluence isn't installed for PII Shield.`);
    const events = await db.rows('SELECT issue_key, tokens, account_id, reason, channel, allowed, at FROM unmask_events ORDER BY at DESC, id DESC LIMIT 500');
    const scans = await db.rows('SELECT issue_key, preset, counts, trigger_source, changed, at FROM scans ORDER BY at DESC, id DESC LIMIT 500');
    const names = {};
    for (const e of events) names[e.account_id] ??= await displayName(e.account_id).catch(() => e.account_id);
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const rows = events
      .map((e) => {
        const t = typeof e.tokens === 'string' ? JSON.parse(e.tokens) : e.tokens;
        return `<tr><td>${esc(String(e.at).slice(0, 16))}</td><td>${esc(names[e.account_id])}</td><td>${esc(e.issue_key)}</td><td>${t.length}</td><td>${esc(e.channel)}</td><td>${Number(e.allowed) ? 'allowed' : '<strong>denied</strong>'}</td><td>${esc(e.reason)}</td></tr>`;
      })
      .join('');
    const scanRows = scans
      .map((s) => `<tr><td>${esc(String(s.at).slice(0, 16))}</td><td>${esc(s.issue_key)}</td><td>${esc(s.preset)}</td><td>${esc(typeof s.counts === 'string' ? s.counts : JSON.stringify(s.counts))}</td><td>${esc(s.trigger_source)}</td><td>${Number(s.changed) ? 'yes' : 'no'}</td></tr>`)
      .join('');
    const body =
      `<p>Exported ${esc(now)} UTC by PII Shield. Contains token names and counts only, never personal data values.</p>` +
      `<h2>Unmask events</h2><table><tbody><tr><th>When (UTC)</th><th>Who</th><th>Ticket</th><th>Tokens</th><th>Channel</th><th>Result</th><th>Reason</th></tr>${rows || '<tr><td colspan="7">None</td></tr>'}</tbody></table>` +
      `<h2>Scans</h2><table><tbody><tr><th>When (UTC)</th><th>Ticket</th><th>Preset</th><th>Found</th><th>Source</th><th>Ticket rewritten</th></tr>${scanRows || '<tr><td colspan="6">None</td></tr>'}</tbody></table>`;
    const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spaceId: space.id, status: 'current', title: `PII Shield audit export ${now}`, body: { representation: 'storage', value: body } }),
    });
    if (!res.ok) throw new Error(`Creating the page failed (HTTP ${res.status}): ${(await res.text()).slice(0, 160)}`);
    const page = await res.json();
    const base = (await jiraJson(route`/rest/api/3/serverInfo`)).baseUrl;
    await db.audit.record({ actor: context.accountId, action: 'audit_exported', target: spaceKey, detail: { pageId: page.id } });
    return { ok: true, url: `${base}/wiki${page._links?.webui ?? ''}` };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

export const resolver = r.getDefinitions();

// ---------- Rovo actions + MCP tools (same functions) ----------
const accountOf = (payload, context) => context?.principal?.accountId ?? context?.accountId ?? payload?.context?.accountId ?? null;
const channelOf = (payload) => (payload?.context?.agentId ? 'rovo' : 'mcp');

export async function maskTextAction(payload) {
  try {
    const cfg = await settings();
    const preset = PRESETS[payload?.preset] ? payload.preset : cfg.defaultPreset;
    let tokenFor = localTokens();
    let restorable = false;
    if (payload?.issueKey) {
      const issue = await jiraJson(route`/rest/api/3/issue/${payload.issueKey}?fields=summary`);
      const v = await vault();
      tokenFor = (type, value) => v.tokenFor(issue.id, type, value);
      restorable = true;
    }
    const res = await maskText({ text: String(payload?.text ?? ''), preset, tokenFor, llm: cfg.aiPass ? llm : null });
    await db.audit.record({ actor: 'app', action: 'mask_text', target: payload?.issueKey ?? null, detail: { counts: res.counts, channel: channelOf(payload) } });
    return { maskedText: res.text, found: res.counts, preset, restorable, notes: res.notes };
  } catch (e) {
    return { error: e.message };
  }
}

export async function scanTicketAction(payload) {
  try {
    const key = payload?.issueKey ?? payload?.context?.jira?.issueKey;
    if (!key) return { error: 'Give an issueKey, e.g. CLIN-1.' };
    const res = await processIssue(key, { source: channelOf(payload) === 'rovo' ? 'rovo' : 'mcp', write: false });
    return {
      issueKey: res.issueKey,
      preset: res.preset,
      summary: res.view.summary,
      description: res.view.description,
      comments: res.view.comments,
      personalDataFound: res.counts,
      note: 'All personal data is replaced with tokens. Only people in the permitted group can reveal values, in the PII Shield panel.',
    };
  } catch (e) {
    return { error: e.message };
  }
}

export async function unmaskTextAction(payload, context) {
  try {
    const text = String(payload?.text ?? '');
    const tokens = [...new Set(text.match(/\[[A-Z_]+_\d+\]/g) ?? [])];
    const res = await unmask({ issueKey: payload?.issueKey, tokens, reason: payload?.reason, accountId: accountOf(payload, context), channel: channelOf(payload) });
    if (!res.allowed) return { allowed: false, text, message: `Not revealed: only members of "${res.group}" can unmask. This request was logged.` };
    return { allowed: true, text: restore(text, res.values), message: 'Revealed for you only. This was logged with your reason.' };
  } catch (e) {
    return { error: e.message };
  }
}
