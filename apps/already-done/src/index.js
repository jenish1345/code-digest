// Already Done — Forge entry point. Wires Forge APIs into the pure modules in ./lib.
// Every function key in manifest.yml must be exported here.
import api, { assumeTrustedRoute, route } from '@forge/api';
import Resolver from '@forge/resolver';
import { chat } from '@forge/llm';
import { kvs } from '@forge/kvs';
import { sql, migrationRunner } from '@forge/sql';
import { createGraphClient } from './shared/graph.js';
import { createLlm } from './shared/llm.js';
import { createDb } from './shared/db.js';
import { migrations } from './db/migrations.js';
import { createRepo } from './lib/repo.js';
import { Q_ISSUE_PRS, Q_PAGE_CREATOR, Q_PAGE_OWNERS, Q_USER_TEAMS, issueAri, pageAri, userAri } from './lib/enrich.js';
import { createConfluenceAccess } from './lib/confluence-access.js';
import {
  askAuthorAdf,
  askAuthorStorage,
  createService,
  DEFAULT_SETTINGS,
  loadJiraSource,
  loadPageSource,
  remoteLinkBody,
  reuseStorage,
} from './lib/service.js';

const db = createDb({ sql, migrationRunner, migrations });
const repo = createRepo(db);
const llm = createLlm({ chat, timeoutMs: 14000 });

// Paths in ./lib are built only from ids returned by Atlassian APIs, and the CQL search
// text is URL-encoded there, so they are safe to pass as trusted routes.
const asRoute = (path) => assumeTrustedRoute(path);
const requester = (as) => ({
  jira: (path, init) => as.requestJira(asRoute(path), init),
  confluence: (path, init) => as.requestConfluence(asRoute(path), init),
});
/**
 * User-scoped requesters. Confluence goes through createConfluenceAccess, which falls back to
 * app search + a per-page permission check for this user when user-level search comes back empty.
 */
const asUser = (accountId) => {
  const user = requester(api.asUser());
  const app = requester(api.asApp());
  return {
    jira: user.jira,
    confluence: createConfluenceAccess({ asUser: user.confluence, asApp: app.confluence, accountId, log: console.log }),
  };
};
const asApp = () => requester(api.asApp());

const graphAsUser = () =>
  createGraphClient({ request: (q, v, op) => api.asUser().requestTeamworkGraph(q, v, op), log: console.log });

async function settings() {
  try {
    return { ...DEFAULT_SETTINGS, ...((await kvs.get('settings')) ?? {}) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}
const service = async () => createService({ repo, llm, settings: await settings(), log: console.log });

let baseUrlCache;
async function baseUrl() {
  if (!baseUrlCache) {
    const res = await api.asApp().requestJira(route`/rest/api/3/serverInfo`);
    baseUrlCache = (await res.json()).baseUrl;
  }
  return baseUrlCache;
}

async function lookupName(accountId) {
  const res = await api.asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`);
  return res.ok ? (await res.json()).displayName : null;
}

/** Works out which issue or page the UI module is showing. */
async function sourceFromContext(context, req) {
  const ext = context.extension ?? {};
  if (ext.issue?.key || ext.issue?.id) return loadJiraSource(req.jira, ext.issue.key ?? ext.issue.id);
  if (ext.content?.id) return loadPageSource(req.confluence, ext.content.id);
  throw new Error('Open this from a Jira issue or a Confluence page.');
}

const r = new Resolver();

r.define('getMatches', async ({ payload, context }) => {
  const req = asUser(context.accountId);
  try {
    const source = await sourceFromContext(context, req);
    const svc = await service();
    return await svc.getView({
      source,
      ...req,
      graph: graphAsUser(),
      cloudId: context.cloudId,
      accountId: context.accountId,
      refresh: Boolean(payload?.refresh),
      lookupName,
    });
  } catch (e) {
    console.error('[already-done] getMatches failed', e);
    return { error: e.message, matches: [], notes: [] };
  }
});

async function loadMatchForAction(payload) {
  const match = await repo.getMatch(Number(payload?.matchId));
  if (!match) throw new Error('That match no longer exists. Refresh the panel.');
  return match;
}

r.define('reuse', async ({ payload, context }) => {
  try {
    const match = await loadMatchForAction(payload);
    const base = await baseUrl();
    const user = api.asUser();
    if (match.source.type === 'jira_issue') {
      if (match.type === 'issue') {
        const res = await user.requestJira(route`/rest/api/3/issueLink`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: { name: 'Relates' }, inwardIssue: { id: match.source.id }, outwardIssue: { id: match.id } }),
        });
        if (!res.ok) throw new Error(`Linking issues failed (HTTP ${res.status})`);
      } else {
        const res = await user.requestJira(route`/rest/api/3/issue/${match.source.id}/remotelink`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(remoteLinkBody({ match, baseUrl: base })),
        });
        if (!res.ok) throw new Error(`Adding the page link failed (HTTP ${res.status})`);
      }
    } else {
      const res = await user.requestConfluence(route`/wiki/api/v2/footer-comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pageId: match.source.id, body: { representation: 'storage', value: reuseStorage({ match, baseUrl: base }) } }),
      });
      if (!res.ok) throw new Error(`Adding the reuse comment failed (HTTP ${res.status})`);
    }
    const svc = await service();
    const hours = svc.hoursFor(match.verdict);
    await repo.addFeedback({ matchId: match.matchId, accountId: context.accountId, action: 'reuse', hoursSaved: hours });
    await db.audit.record({ actor: context.accountId, action: 'reuse', target: `${match.type}:${match.id}`, detail: { source: match.source, hours } });
    const how = match.source.type === 'jira_issue' ? 'Linked to this issue' : 'Reuse noted in a page comment';
    return { ok: true, message: `${how}. About ${hours} h saved by reusing "${match.title}".` };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

r.define('askAuthor', async ({ payload, context }) => {
  try {
    const match = await loadMatchForAction(payload);
    if (!match.authorAccountId) throw new Error('No author is known for this item.');
    const base = await baseUrl();
    const user = api.asUser();
    if (match.source.type === 'jira_issue') {
      const res = await user.requestJira(route`/rest/api/3/issue/${match.source.id}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: askAuthorAdf({ match, sourceTitle: match.source.title, baseUrl: base }) }),
      });
      if (!res.ok) throw new Error(`Posting the comment failed (HTTP ${res.status})`);
    } else {
      const res = await user.requestConfluence(route`/wiki/api/v2/footer-comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pageId: match.source.id,
          body: { representation: 'storage', value: askAuthorStorage({ match, sourceTitle: match.source.title, baseUrl: base }) },
        }),
      });
      if (!res.ok) throw new Error(`Posting the comment failed (HTTP ${res.status})`);
    }
    await repo.addFeedback({ matchId: match.matchId, accountId: context.accountId, action: 'ask_author' });
    await db.audit.record({ actor: context.accountId, action: 'ask_author', target: `${match.type}:${match.id}`, detail: { author: match.authorAccountId } });
    const self = match.authorAccountId === context.accountId;
    return {
      ok: true,
      message: self
        ? 'Comment posted. You are the author, so Atlassian will not notify you.'
        : `Comment posted. ${match.authorName ?? 'The author'} gets a mention notification.`,
    };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

r.define('notSame', async ({ payload, context }) => {
  try {
    const match = await loadMatchForAction(payload);
    await repo.addFeedback({ matchId: match.matchId, accountId: context.accountId, action: 'not_same' });
    await db.audit.record({ actor: context.accountId, action: 'not_same', target: `${match.type}:${match.id}`, detail: { source: match.source } });
    return { ok: true, message: `Hidden. "${match.title}" won't be suggested for this again.` };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

// Connection check (kept for judges: shows graph + SQL health on a fresh site).
r.define('graphCheck', async ({ context }) => {
  const out = { echo: null, errors: [], notes: [] };
  try {
    const { data } = await graphAsUser().query(
      'query alreadydone_echo { echo(myString: "Already Done is connected") }',
      {},
      'alreadydone_echo',
    );
    out.echo = data.echo;
  } catch (e) {
    out.errors.push(`Teamwork Graph: ${e.message}`);
  }
  try {
    await db.ensureSchema();
    out.notes.push('Forge SQL schema ready.');
  } catch (e) {
    out.errors.push(`Forge SQL: ${e.message}`);
  }
  // Probe the exact enrichment queries for whatever this module is showing.
  const ext = context.extension ?? {};
  const probes = [['teams of current user', Q_USER_TEAMS, { userId: userAri(context.accountId) }, 'alreadydone_userTeams']];
  if (ext.issue?.id) probes.push(['linked PRs of this issue', Q_ISSUE_PRS, { id: issueAri(context.cloudId, ext.issue.id) }, 'alreadydone_issuePrs']);
  if (ext.content?.id) {
    probes.push(['owners of this page', Q_PAGE_OWNERS, { id: pageAri(context.cloudId, ext.content.id) }, 'alreadydone_pageOwners']);
    probes.push(['creator of this page', Q_PAGE_CREATOR, { id: pageAri(context.cloudId, ext.content.id) }, 'alreadydone_pageCreator']);
  }
  for (const [label, q, vars, op] of probes) {
    try {
      const { data } = await createGraphClient({
        request: (qq, v, o) => api.asUser().requestTeamworkGraph(qq, v, o),
        maxRetries: 2,
      }).query(q, vars, op);
      const counts = Object.entries(data).map(([k, conn]) => `${k}: ${(conn?.edges ?? []).length}`).join(', ');
      out.notes.push(`Graph ${label}: ${counts}`);
    } catch (e) {
      out.errors.push(`Graph ${label}: ${e.message.slice(0, 300)}`);
    }
  }
  // Confluence search probe, as the user and as the app (both are used: panel vs trigger).
  for (const [who, as] of [['you', api.asUser()], ['app', api.asApp()]]) {
    try {
      const resp = await as.requestConfluence(route`/wiki/rest/api/search?cql=${'type = page AND siteSearch ~ "vendor"'}&limit=3`);
      const body = await resp.json().catch(() => ({}));
      out.notes.push(
        `Confluence search as ${who}: HTTP ${resp.status}, ${body.totalSize ?? body.size ?? '?'} results` +
          (body.results?.[0] ? ` (first keys: ${Object.keys(body.results[0]).join(',')})` : '') +
          (body.message ? ` — ${body.message}` : ''),
      );
    } catch (e) {
      out.errors.push(`Confluence search as ${who}: ${e.message}`);
    }
  }
  try {
    await llm.text({ tier: 'fast', system: 'Reply with OK.', user: 'ping', maxTokens: 5 });
    out.notes.push('Forge LLM reachable.');
  } catch (e) {
    out.errors.push(`Forge LLM: ${e.message}`);
  }
  return out;
});

export const resolver = r.getDefinitions();

// ---------- Triggers: pre-compute matches the moment work is created (as the app) ----------

export async function onIssueCreated(event) {
  try {
    const req = asApp();
    const source = await loadJiraSource(req.jira, event.issue.id);
    await (await service()).computeRun({ source, ...req });
  } catch (e) {
    console.error('[already-done] onIssueCreated failed', e.message);
  }
}

export async function onPageCreated(event) {
  try {
    const req = asApp();
    const source = await loadPageSource(req.confluence, event.content.id);
    await (await service()).computeRun({ source, ...req });
  } catch (e) {
    console.error('[already-done] onPageCreated failed', e.message);
  }
}

// ---------- Rovo action: "Has anyone done this before?" ----------

export async function findPriorWork(payload, context) {
  const goal = String(payload?.goal ?? '').trim();
  if (!goal) return { matches: [], notes: ['Tell me what you are about to do.'] };
  const accountId = context?.principal?.accountId ?? context?.accountId;
  const req = asUser(accountId);
  const svc = await service();
  const source = { type: 'agent', id: `goal:${goal.toLowerCase().slice(0, 50)}`, title: goal, text: '' };
  const view = await svc.getView({
    source,
    ...req,
    graph: graphAsUser(),
    cloudId: context?.cloudId,
    accountId,
    refresh: true,
    lookupName,
  });
  return {
    matches: view.matches.map((m) => ({
      matchId: m.matchId,
      title: m.title,
      url: m.url,
      by: m.authorName,
      team: m.teamName,
      matchPercent: m.score,
      verdict: m.verdict,
      reason: m.reason,
      stale: m.stale,
      lastReviewedOrUpdated: m.lastDate,
    })),
    searched: view.searched,
    notes: view.notes,
  };
}

const notYet = (name) => async () => ({ status: 'not_implemented', message: `${name} arrives on Day 3.` });
export const draftRefresh = notYet('draft-refresh');
export const publishRefresh = notYet('publish-refresh');
