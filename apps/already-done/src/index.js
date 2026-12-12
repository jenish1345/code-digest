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
import { goalId } from './lib/text.js';
import { REFRESH_SCHEMA, REFRESH_SYSTEM, buildRefreshPrompt, creditCommentStorage, refreshPreview, refreshStorage, refreshTitle } from './lib/refresh.js';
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


// ---------- Refresh, don't redo (shared by the panel and the Rovo agent) ----------
const today = () => new Date().toISOString().slice(0, 10);

async function draftRefreshCore({ matchId, whatChanged = '', accountId }) {
  const match = await repo.getMatch(Number(matchId));
  if (!match) throw new Error('That match no longer exists. Refresh the panel.');
  if (match.type !== 'page') throw new Error('Refresh works on Confluence pages. For a Jira issue, use Reuse or Ask author.');
  const req = asUser(accountId);
  const original = await loadPageSource(req.confluence, match.id);
  let source = { title: match.source.title, text: '' };
  try {
    if (match.source.type === 'jira_issue') source = await loadJiraSource(req.jira, match.source.id);
    else if (match.source.type === 'confluence_page') source = await loadPageSource(req.confluence, match.source.id);
  } catch {
    // agent goals have no stored text; the title is enough
  }
  const staleSince = match.updatedAt ? String(match.updatedAt).slice(0, 10) : null;
  const { value } = await llm.structured({
    tier: 'fast',
    system: REFRESH_SYSTEM,
    user: buildRefreshPrompt({ original: { ...original, title: match.title }, source, whatChanged, staleSince }),
    toolName: 'record_refresh',
    toolDescription: 'Record the refresh: summary, what is still valid, and what changed.',
    schema: REFRESH_SCHEMA,
    maxTokens: 1000,
    temperature: 0,
  });
  const draftId = await repo.createRefresh({ matchId: match.matchId, draft: value, createdBy: accountId });
  await db.audit.record({ actor: accountId, action: 'refresh_draft', target: `page:${match.id}`, detail: { draftId } });
  return { draftId, title: refreshTitle(match.title, today()), preview: refreshPreview(value), original: match.title };
}

async function publishRefreshCore({ draftId, accountId }) {
  const draft = await repo.getRefresh(Number(draftId));
  if (!draft) throw new Error('That draft no longer exists. Draft it again.');
  const match = await repo.getMatch(draft.matchId);
  const base = await baseUrl();
  if (draft.status === 'published') {
    return { url: `${base}/wiki/pages/viewpage.action?pageId=${draft.newPageId}`, title: refreshTitle(match.title, today()), alreadyPublished: true };
  }
  const user = api.asUser();
  const pageRes = await user.requestConfluence(route`/wiki/api/v2/pages/${match.id}`);
  if (!pageRes.ok) throw new Error(`Can't open the original page (HTTP ${pageRes.status}).`);
  const page = await pageRes.json();

  let sourceUrl = null;
  let sourceKey = null;
  if (match.source.type === 'jira_issue') {
    const res = await user.requestJira(route`/rest/api/3/issue/${match.source.id}?fields=summary`);
    if (res.ok) {
      sourceKey = (await res.json()).key;
      sourceUrl = `${base}/browse/${sourceKey}`;
    }
  } else if (match.source.type === 'confluence_page') {
    sourceUrl = `${base}/wiki/pages/viewpage.action?pageId=${match.source.id}`;
  }

  const me = accountId ? await lookupName(accountId).catch(() => null) : null;
  const value = refreshStorage({
    draft: draft.draft,
    original: { title: match.title, url: `${base}${match.url}` },
    author: match.authorName,
    team: match.teamName,
    refreshedBy: me,
    sourceTitle: match.source.title,
    sourceUrl,
    date: today(),
  });
  let title = refreshTitle(match.title, today());
  let created;
  for (let attempt = 0; attempt < 2 && !created; attempt++) {
    const res = await user.requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spaceId: page.spaceId, parentId: match.id, status: 'current', title, body: { representation: 'storage', value } }),
    });
    if (res.ok) created = await res.json();
    else if (res.status === 400 && attempt === 0) title = `${title} ${new Date().toISOString().slice(11, 16)}`; // title already used today
    else throw new Error(`Creating the refresh page failed (HTTP ${res.status}): ${(await res.text()).slice(0, 160)}`);
  }
  const newUrl = `${base}/wiki${created._links?.webui ?? `/pages/viewpage.action?pageId=${created.id}`}`;

  // Credit + notify the original author with an @mention on their page.
  let authorNotified = false;
  try {
    const res = await user.requestConfluence(route`/wiki/api/v2/footer-comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pageId: match.id,
        body: { representation: 'storage', value: creditCommentStorage({ authorAccountId: match.authorAccountId, newPageUrl: newUrl, newPageTitle: title, sourceTitle: match.source.title }) },
      }),
    });
    authorNotified = res.ok && Boolean(match.authorAccountId);
  } catch (e) {
    console.warn('[already-done] credit comment failed', e.message);
  }
  if (sourceKey) {
    await user
      .requestJira(route`/rest/api/3/issue/${sourceKey}/remotelink`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ globalId: `already-done:refresh:${created.id}`, application: { name: 'Already Done', type: 'already-done' }, relationship: 'refreshes', object: { url: newUrl, title: `Refresh: ${title}` } }),
      })
      .catch(() => null);
  }
  const svc = await service();
  await repo.addFeedback({ matchId: match.matchId, accountId, action: 'refresh', hoursSaved: svc.hoursFor(match.verdict) });
  await repo.markRefreshPublished(draft.id, created.id, authorNotified);
  await db.audit.record({ actor: accountId, action: 'refresh_publish', target: `page:${match.id}`, detail: { newPageId: created.id, authorNotified } });
  return { url: newUrl, title, authorNotified, author: match.authorName };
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

r.define('draftRefresh', async ({ payload, context }) => {
  try {
    return { ok: true, ...(await draftRefreshCore({ matchId: payload?.matchId, whatChanged: payload?.whatChanged, accountId: context.accountId })) };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

r.define('publishRefresh', async ({ payload, context }) => {
  try {
    const res = await publishRefreshCore({ draftId: payload?.draftId, accountId: context.accountId });
    return { ok: true, ...res, message: `Published "${res.title}"${res.authorNotified ? ` and credited ${res.author ?? 'the author'} on the original page` : ''}.` };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

r.define('getDashboard', async () => {
  try {
    const svc = await service();
    return { ok: true, ...(await repo.dashboard()), hoursPerReuse: svc.settings.hoursPerReuse };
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

/** Rovo puts cloudId in payload.context; fall back to the install context ARI. */
function cloudIdFrom(payload, context) {
  return (
    payload?.context?.cloudId ??
    context?.cloudId ??
    String(context?.installContext ?? '').match(/site\/([0-9a-f-]{36})/)?.[1] ??
    null
  );
}

export async function findPriorWork(payload, context) {
  // Logged once per call (ids only) so the exact shapes are visible in `forge logs`.
  console.log('[already-done] rovo action', JSON.stringify({ payloadKeys: Object.keys(payload ?? {}), ctx: payload?.context, contextKeys: Object.keys(context ?? {}) }));
  try {
    const accountId = context?.principal?.accountId ?? context?.accountId ?? payload?.context?.accountId ?? null;
    const cloudId = cloudIdFrom(payload, context);
    const req = asUser(accountId);
    const goal = String(payload?.goal ?? '').trim();
    const jiraCtx = payload?.context?.jira;
    const confCtx = payload?.context?.confluence;

    // A typed goal wins; otherwise use the issue or page the chat was opened from.
    let source;
    // source_id is VARCHAR(64): a long question must become a short, stable id.
    if (goal) source = { type: 'agent', id: goalId(goal), title: goal, text: '' };
    else if (jiraCtx?.issueKey || jiraCtx?.issueId) source = await loadJiraSource(req.jira, jiraCtx.issueId ?? jiraCtx.issueKey);
    else if (confCtx?.contentId) source = await loadPageSource(req.confluence, confCtx.contentId);
    else return { matches: [], message: 'Tell me what you are about to do, or open this from a Jira issue or Confluence page.' };

    const svc = await service();
    const view = await svc.getView({ source, ...req, graph: graphAsUser(), cloudId, accountId, refresh: source.type === 'agent', lookupName });
    const base = await baseUrl();
    const abs = (u) => (/^https?:/.test(u ?? '') ? u : `${base}${u ?? ''}`);
    return {
      checkedFor: source.title,
      searched: view.searched,
      matches: view.matches.map((m) => ({
        matchId: m.matchId,
        type: m.type,
        title: m.title,
        url: abs(m.url),
        by: m.isMe ? `${m.authorName ?? 'you'} (you)` : m.authorName,
        team: m.teamName,
        matchPercent: m.score,
        verdict: m.verdict,
        reason: m.reason,
        stale: m.stale,
        lastReviewedOrUpdated: m.lastDate,
      })),
      notes: view.notes,
    };
  } catch (e) {
    console.error('[already-done] findPriorWork failed', e);
    return { matches: [], error: `Search failed: ${e.message}` };
  }
}

const rovoAccount = (payload, context) => context?.principal?.accountId ?? context?.accountId ?? payload?.context?.accountId ?? null;

export async function draftRefresh(payload, context) {
  try {
    return await draftRefreshCore({ matchId: payload?.matchId, whatChanged: payload?.whatChanged, accountId: rovoAccount(payload, context) });
  } catch (e) {
    return { error: e.message };
  }
}

export async function publishRefresh(payload, context) {
  try {
    return await publishRefreshCore({ draftId: payload?.draftId, accountId: rovoAccount(payload, context) });
  } catch (e) {
    return { error: e.message };
  }
}
