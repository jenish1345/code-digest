import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keywords, lexicalScore, lastReviewed, isStale, adfToText, htmlToText, stem } from '../src/lib/text.js';
import { searchJira, searchConfluence, findCandidates } from '../src/lib/candidates.js';
import { scoreCandidates, pickTop, fallbackScores, buildPrompt } from '../src/lib/scoring.js';
import { enrichMatches, pageAri, userAri } from '../src/lib/enrich.js';
import { createService, askAuthorAdf, askAuthorStorage, remoteLinkBody, reuseStorage } from '../src/lib/service.js';
import { createGraphClient } from '../src/shared/graph.js';

const res = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

// ---------- text ----------
test('keywords favour title words and drop filler', () => {
  const k = keywords('Onboard a new analytics vendor', 'We need to onboard the vendor with security review and SSO');
  assert.ok(k.slice(0, 2).includes('vendor'), k.join());
  assert.ok(k.includes('onboard'));
  assert.ok(k.includes('analytics'));
  assert.ok(!k.includes('new') && !k.includes('need'));
});

test('stemming lets onboarding meet onboard', () => {
  assert.equal(stem('onboarding'), stem('onboard'));
  assert.equal(stem('vendors'), stem('vendor'));
});

test('lexicalScore ranks the right page first', () => {
  const goalT = 'Onboard a new analytics vendor';
  const goalB = 'security review, data processing agreement, SSO access';
  const vendor = lexicalScore(goalT, goalB, 'Vendor onboarding checklist security questionnaire data processing agreement SSO');
  const rota = lexicalScore(goalT, goalB, 'Holiday support rota template two agents per shift');
  assert.ok(vendor > 0.5, `vendor ${vendor}`);
  assert.equal(rota, 0);
});

test('lastReviewed + isStale', () => {
  assert.equal(lastReviewed('Owner team: X. Last reviewed: 2024-02-12.'), '2024-02-12');
  const now = new Date('2026-12-08');
  assert.equal(isStale({ reviewedAt: '2024-02-12', updatedAt: '2026-12-07' }, 180, now), true); // review date wins
  assert.equal(isStale({ reviewedAt: null, updatedAt: '2026-11-01' }, 180, now), false);
  assert.equal(isStale({}, 180, now), false);
});

test('adfToText and htmlToText', () => {
  assert.match(adfToText({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }] }), /Hello/);
  assert.equal(htmlToText('<p>A &amp; B</p><ul><li>x</li></ul>'), 'A & B\nx');
});

// ---------- candidates ----------
test('searchJira runs a title query and a focused text query, excluding the source', async () => {
  const sentAll = [];
  let sent;
  const jira = async (path, init) => {
    sent = { path, body: JSON.parse(init.body) };
    sentAll.push(sent.body.jql);
    return res({
      issues: [
        {
          id: '10001',
          key: 'ADW-1',
          fields: {
            summary: 'Create vendor onboarding checklist',
            description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Security review. Last reviewed: 2024-01-01' }] }] },
            status: { statusCategory: { key: 'done' } },
            assignee: null,
            reporter: { accountId: 'acc-1', displayName: 'Ana' },
            updated: '2025-01-01T00:00:00.000+0000',
          },
        },
      ],
    });
  };
  const out = await searchJira(jira, ['vendor', 'onboard'], { excludeKey: 'ADW-9' });
  assert.equal(sent.path, '/rest/api/3/search/jql');
  assert.deepEqual(sentAll.sort(), [
    '(summary ~ "vendor" OR summary ~ "onboard") AND issuekey != ADW-9 ORDER BY updated DESC',
    '(text ~ "vendor onboard") AND issuekey != ADW-9 ORDER BY updated DESC',
  ]);
  assert.equal(out.length, 1, 'same issue from both queries is deduplicated');
  assert.deepEqual(
    { key: out[0].key, author: out[0].authorName, done: out[0].done, reviewed: out[0].reviewedAt, url: out[0].url },
    { key: 'ADW-1', author: 'Ana', done: true, reviewed: '2024-01-01', url: '/browse/ADW-1' },
  );
});

test('searchConfluence encodes CQL and builds wiki URLs', async () => {
  const paths = [];
  const confluence = async (p) => {
    paths.push(decodeURIComponent(p));
    return res({ results: [{ content: { id: '42', title: 'Vendor onboarding checklist', _links: { webui: '/spaces/ADKB/pages/42/X' } }, excerpt: 'security <b>review</b>' }] });
  };
  const out = await searchConfluence(confluence, ['vendor'], { excludeId: '7' });
  assert.ok(paths.some((p) => /type = page AND \(title ~ "vendor"\) AND id != 7/.test(p)));
  assert.ok(paths.some((p) => /type = page AND \(siteSearch ~ "vendor"\) AND id != 7/.test(p)));
  assert.equal(out[0].url, '/wiki/spaces/ADKB/pages/42/X');
  assert.equal(out[0].text, 'security review');
});

test('findCandidates survives a failing product and loads page bodies', async () => {
  const jira = async () => res({ errorMessages: ['nope'] }, 500);
  const confluence = async (p) =>
    p.startsWith('/wiki/rest/api/search')
      ? res({ results: [{ content: { id: '42', title: 'Vendor onboarding checklist', _links: { webui: '/x' } }, excerpt: 'vendor' }] })
      : res({ id: '42', authorId: 'acc-2', version: { createdAt: '2026-01-01' }, body: { storage: { value: '<p>Vendor onboarding. Last reviewed: 2024-02-12.</p>' } } });
  const out = await findCandidates({ jira, confluence, source: { type: 'jira_issue', key: 'ADW-9', title: 'Onboard a new analytics vendor', text: '' } });
  assert.equal(out.candidates.length, 1);
  assert.equal(out.candidates[0].reviewedAt, '2024-02-12');
  assert.equal(out.candidates[0].authorAccountId, 'acc-2');
  assert.match(out.notes[0], /Jira search failed/);
});

// ---------- scoring ----------
const cands = [
  { type: 'page', id: '42', title: 'Vendor onboarding checklist', text: 'vendor onboarding security', excerpt: 'vendor onboarding', lexical: 0.8 },
  { type: 'page', id: '43', title: 'Holiday rota', text: 'rota', excerpt: 'rota', lexical: 0.1 },
  { type: 'issue', id: '10001', key: 'ADW-1', title: 'Vendor checklist issue', text: 'vendor', excerpt: 'vendor', lexical: 0.5, done: true },
];
const source = { type: 'jira_issue', id: '99', key: 'ADW-9', title: 'Onboard a new analytics vendor', text: '' };

test('LLM path: forced tool output mapped back by ref, unknown refs ignored', async () => {
  let req;
  const llm = {
    structured: async (r) => {
      req = r;
      return {
        value: {
          matches: [
            { id: 'c1', verdict: 'same_goal', score: 92, reason: 'Checklist covers security review and SSO.' },
            { id: 'c2', verdict: 'unrelated', score: 3, reason: 'Different topic.' },
            { id: 'c3', verdict: 'partial', score: 60, reason: 'Earlier vendor work.' },
            { id: 'c9', verdict: 'same_goal', score: 99, reason: 'hallucinated' },
          ],
        },
      };
    },
  };
  const out = await scoreCandidates({ llm, source, candidates: cands });
  assert.equal(out.usedLlm, true);
  assert.equal(req.toolName, 'record_matches');
  assert.match(req.user, /id: c1[\s\S]*id: c3/);
  const top = pickTop(out.scored);
  assert.deepEqual(top.map((t) => [t.id, t.score]), [['42', 92], ['10001', 60]]);
});

test('LLM failure falls back to keyword scores with a note', async () => {
  const llm = { structured: async () => { throw new Error('model unavailable'); } };
  const out = await scoreCandidates({ llm, source, candidates: cands });
  assert.equal(out.usedLlm, false);
  assert.match(out.notes[0], /AI scoring unavailable/);
  assert.equal(out.scored[0].score, 80);
  assert.equal(fallbackScores(source, cands)[1].verdict, 'unrelated');
});

test('pickTop respects threshold, max 3 and rejected targets', () => {
  const scored = [90, 85, 70, 65, 40].map((s, i) => ({ type: 'page', id: String(i), verdict: 'partial', score: s }));
  assert.equal(pickTop(scored).length, 3);
  assert.deepEqual(pickTop(scored, { rejected: new Set(['page:0']) }).map((m) => m.id), ['1', '2', '3']);
});

test('prompt contains every candidate and the source', () => {
  const p = buildPrompt(source, cands.map((c, i) => ({ ...c, ref: `c${i + 1}` })));
  assert.match(p, /NEW WORK\ntitle: Onboard a new analytics vendor/);
  assert.equal((p.match(/^id: c\d$/gm) ?? []).length, 3);
});

// ---------- enrichment ----------
test('enrichMatches uses graph people, teams and PRs with ARIs', async () => {
  const calls = [];
  const graph = createGraphClient({
    sleep: async () => {},
    request: async (q, vars, op) => {
      calls.push([op, vars]);
      if (op === 'alreadydone_pageCreator') return res({ data: { confluencePageCreator: { edges: [{ node: { id: 'u1', accountId: 'acc-2', name: 'Ana Ruiz' } }] } } });
      if (op === 'alreadydone_pageOwners') return res({ errors: [{ message: 'Permission checks are temporarily unavailable.' }] });
      if (op === 'alreadydone_userTeams')
        return res({ data: { atlassianUserInTeams: { edges: [{ node: { id: 't1', displayName: 'Procurement Ops', profileUrl: 'https://x/t1' } }] } } });
      if (op === 'alreadydone_issuePrs')
        return res({ data: { jiraWorkItemLinkedExternalPullRequests: { edges: [{ node: { title: 'Add checklist', url: 'https://bb/pr/1', status: 'MERGED' } }] } } });
      return res({ errors: [{ message: 'unexpected' }] });
    },
  });
  const out = await enrichMatches({
    graph,
    cloudId: 'cloud-1',
    matches: [
      { type: 'page', id: '42', title: 'Vendor onboarding checklist' },
      { type: 'issue', id: '10001', key: 'ADW-1', title: 'x', authorAccountId: 'acc-2', authorName: 'Ana' },
    ],
  });
  assert.ok(calls.some(([op, v]) => op === 'alreadydone_pageCreator' && v.id === pageAri('cloud-1', '42')));
  assert.ok(calls.some(([op, v]) => op === 'alreadydone_userTeams' && v.userId === userAri('acc-2')));
  assert.equal(calls.filter(([op]) => op === 'alreadydone_userTeams').length, 1, 'team lookup cached per user');
  assert.equal(out.matches[0].authorName, 'Ana Ruiz');
  assert.equal(out.matches[0].teamName, 'Procurement Ops');
  assert.equal(out.matches[1].extra.prCount, 1);
  assert.ok(out.notes.every((n) => /owner lookup failed/.test(n)), 'owner failure noted, creator still used');
});

test('enrichMatches turns graph errors into notes and keeps REST data', async () => {
  const graph = createGraphClient({ sleep: async () => {}, maxRetries: 0, request: async () => res({ errors: [{ message: 'Missing scope' }] }) });
  const out = await enrichMatches({
    graph,
    cloudId: 'c',
    matches: [{ type: 'issue', id: '1', key: 'A-1', title: 't', authorAccountId: 'acc', authorName: 'Bo' }],
  });
  assert.equal(out.matches[0].authorName, 'Bo');
  assert.equal(out.matches[0].teamName, null);
  assert.ok(out.notes.some((n) => /Missing scope/.test(n)));
});

// ---------- full flow with an in-memory repo ----------
function memoryRepo() {
  const runs = [];
  const matches = [];
  const feedback = [];
  return {
    runs,
    matches,
    feedback,
    async createRun(r) {
      runs.push({ id: runs.length + 1, ...r, requested_by: r.requestedBy, created_at: new Date().toISOString().slice(0, 19).replace('T', ' '), enriched: false, notes: r.notes });
      return runs.length;
    },
    async saveMatches(runId, ms) {
      ms.forEach((m, i) => matches.push({ ...m, matchId: matches.length + 1, runId, rank: i + 1, extra: m.extra ?? {} }));
    },
    async latestRun(type, id) {
      return [...runs].reverse().find((r) => r.sourceType === type && r.sourceId === id) ?? null;
    },
    async matchesForRun(runId) {
      return matches.filter((m) => m.runId === runId);
    },
    async saveEnrichment(m) {
      Object.assign(matches.find((x) => x.matchId === m.matchId), m);
    },
    async markEnriched(runId, notes) {
      Object.assign(runs[runId - 1], { enriched: true, notes });
    },
    async rejectedTargets(type, id) {
      const runIds = runs.filter((r) => r.sourceType === type && r.sourceId === id).map((r) => r.id);
      return new Set(
        feedback.filter((f) => f.action === 'not_same').map((f) => matches.find((m) => m.matchId === f.matchId)).filter((m) => runIds.includes(m.runId)).map((m) => `${m.type}:${m.id}`),
      );
    },
    async actionsForSource() {
      return new Map();
    },
  };
}

test('getView: computes once as the user, enriches once, caches, and honours Not the same', async () => {
  const repo = memoryRepo();
  let llmCalls = 0;
  const llm = {
    structured: async (r) => {
      if (r.toolName === 'search_terms') return { value: { terms: ['vendor', 'onboarding'] } };
      llmCalls++;
      const refs = [...r.user.matchAll(/^id: (c\d+)$/gm)].map((m) => m[1]);
      return { value: { matches: refs.map((id, i) => ({ id, verdict: i === 0 ? 'same_goal' : 'related', score: i === 0 ? 92 : 55, reason: `reason ${id}` })) } };
    },
  };
  const jira = async () => res({ issues: [] });
  const confluence = async (p) =>
    p.startsWith('/wiki/rest/api/search')
      ? res({
          results: [
            { content: { id: '42', title: 'Vendor onboarding checklist', _links: { webui: '/a' } }, excerpt: 'vendor onboarding' },
            { content: { id: '43', title: 'Vendor payment terms', _links: { webui: '/b' } }, excerpt: 'vendor finance' },
          ],
        })
      : res({ id: p.match(/pages\/(\d+)/)[1], authorId: 'acc-2', version: { createdAt: '2026-11-01' }, body: { storage: { value: '<p>vendor onboarding. Last reviewed: 2023-01-01</p>' } } });
  let graphCalls = 0;
  const graph = createGraphClient({
    sleep: async () => {},
    request: async (q, v, op) => {
      graphCalls++;
      if (op === 'alreadydone_pageCreator') return res({ data: { confluencePageCreator: { edges: [{ node: { accountId: 'acc-2', name: 'Ana' } }] } } });
      if (op === 'alreadydone_pageOwners') return res({ data: { confluencePageOwners: { edges: [] } } });
      return res({ data: { atlassianUserInTeams: { edges: [] } } });
    },
  });
  const svc = createService({ repo, llm, now: () => new Date('2026-12-08T10:00:00Z') });
  const src = { type: 'jira_issue', id: '99', key: 'ADW-9', title: 'Onboard a new analytics vendor', text: '' };

  const v1 = await svc.getView({ source: src, jira, confluence, graph, cloudId: 'c', accountId: 'acc-me' });
  assert.equal(v1.matches.length, 2);
  assert.equal(v1.matches[0].verdict, 'same_goal');
  assert.equal(v1.matches[0].authorName, 'Ana');
  assert.equal(v1.matches[0].stale, true);
  assert.equal(v1.usedLlm, true);

  const graphAfterFirst = graphCalls;
  const v2 = await svc.getView({ source: src, jira, confluence, graph, cloudId: 'c', accountId: 'acc-me' });
  assert.equal(llmCalls, 1, 'cached run reused');
  // Only the viewer's own team lookup runs again (one call); match enrichment is cached.
  assert.equal(graphCalls, graphAfterFirst + 1, 'enrichment not repeated');
  assert.equal(v2.matches.length, 2);

  repo.feedback.push({ matchId: v1.matches[0].matchId, action: 'not_same' });
  const v3 = await svc.getView({ source: src, jira, confluence, graph, cloudId: 'c', accountId: 'acc-me' });
  assert.deepEqual(v3.matches.map((m) => m.title), ['Vendor payment terms']);
  const v4 = await svc.getView({ source: src, jira, confluence, graph, cloudId: 'c', accountId: 'acc-me', refresh: true });
  assert.ok(!v4.matches.some((m) => m.title === 'Vendor onboarding checklist'), 'rejected target excluded on refresh');
  assert.equal(svc.hoursFor('same_goal'), 4);
  assert.equal(svc.hoursFor('partial'), 2);
});

test('getView hides trigger-made matches the user cannot open', async () => {
  const repo = memoryRepo();
  const runId = await repo.createRun({ sourceType: 'jira_issue', sourceId: '99', sourceTitle: 't', requestedBy: null, notes: {} });
  await repo.saveMatches(runId, [
    { type: 'issue', id: '1', title: 'visible', verdict: 'partial', score: 70, reason: 'r' },
    { type: 'issue', id: '2', title: 'secret', verdict: 'partial', score: 80, reason: 'r' },
  ]);
  const jira = async (p) => res({}, p.includes('/issue/2') ? 404 : 200);
  const svc = createService({ repo, llm: null });
  const v = await svc.getView({ source: { type: 'jira_issue', id: '99', title: 't' }, jira, confluence: jira, graph: null, accountId: 'me' });
  assert.deepEqual(v.matches.map((m) => m.title), ['visible']);
});

// ---------- button payloads ----------
const match = { type: 'page', id: '42', title: 'Vendor onboarding checklist', url: '/wiki/x', score: 92, reason: 'Covers <SSO> & review', authorAccountId: 'acc-2', authorName: 'Ana', teamName: 'Procurement' };

test('askAuthorAdf mentions the author and links absolutely', () => {
  const doc = askAuthorAdf({ match, sourceTitle: 'Onboard vendor', baseUrl: 'https://s.atlassian.net' });
  const p = doc.content[0].content;
  assert.deepEqual(p[0], { type: 'mention', attrs: { id: 'acc-2', text: '@Ana' } });
  assert.equal(p.find((n) => n.marks)?.marks[0].attrs.href, 'https://s.atlassian.net/wiki/x');
});

test('storage builders escape HTML and mention by account id', () => {
  const s = askAuthorStorage({ match, sourceTitle: 'A "quoted" <title>', baseUrl: 'https://s' });
  assert.match(s, /<ri:user ri:account-id="acc-2" \/>/);
  assert.match(s, /Covers &lt;SSO&gt; &amp; review/);
  assert.match(s, /&quot;quoted&quot; &lt;title&gt;/);
  assert.match(reuseStorage({ match, baseUrl: 'https://s' }), /by Ana \(Procurement\)/);
  assert.equal(remoteLinkBody({ match, baseUrl: 'https://s' }).globalId, 'already-done:page:42');
});

// ---------- Confluence fallback ----------
import { createConfluenceAccess } from '../src/lib/confluence-access.js';

test('confluence access: user search wins when it has results', async () => {
  let appCalled = false;
  const c = createConfluenceAccess({
    accountId: 'me',
    asUser: async () => res({ results: [{ content: { id: '1' } }] }),
    asApp: async () => ((appCalled = true), res({ results: [] })),
  });
  const body = await (await c('/wiki/rest/api/search?cql=x')).json();
  assert.equal(body.results.length, 1);
  assert.equal(appCalled, false);
});

test('confluence access: empty user search falls back to app search filtered by permission check', async () => {
  const checks = [];
  const c = createConfluenceAccess({
    accountId: 'me',
    asUser: async () => res({ results: [] }),
    asApp: async (path, init) => {
      if (path.includes('/permission/check')) {
        const id = path.match(/content\/(\d+)/)[1];
        checks.push([id, JSON.parse(init.body)]);
        return res({ hasPermission: id !== '2' });
      }
      return res({ results: [{ content: { id: '1' } }, { content: { id: '2' } }, { content: { id: '3' } }] });
    },
  });
  const body = await (await c('/wiki/rest/api/search?cql=x')).json();
  assert.deepEqual(body.results.map((r) => r.content.id), ['1', '3']);
  assert.deepEqual(checks[0][1], { subject: { type: 'user', identifier: 'me' }, operation: 'read' });
  // page body: user call fails → app call only if permitted
  const c2 = createConfluenceAccess({
    accountId: 'me',
    asUser: async () => res({}, 403),
    asApp: async (path) => (path.includes('/permission/check') ? res({ hasPermission: path.includes('/7/') }) : res({ id: 'ok' })),
  });
  assert.equal((await c2('/wiki/api/v2/pages/7?body-format=storage')).ok, true);
  assert.equal((await c2('/wiki/api/v2/pages/8?body-format=storage')).ok, false);
});

test('confluence access: no account id means no fallback results', async () => {
  const c = createConfluenceAccess({
    accountId: null,
    asUser: async () => res({ results: [] }),
    asApp: async () => res({ results: [{ content: { id: '1' } }] }),
  });
  assert.equal((await (await c('/wiki/rest/api/search?cql=x')).json()).results.length, 0);
});

// ---------- query expansion ----------
import { searchTerms } from '../src/lib/terms.js';
import { termScore } from '../src/lib/text.js';

test('searchTerms uses LLM terms (acronyms) and falls back to keywords', async () => {
  const src = { title: 'Plan: single sign-on for the Marketing team', text: 'Move Marketing to SSO with SAML' };
  const llm = { structured: async (r) => (assert.equal(r.temperature, 0), { value: { terms: ['SSO', 'SAML', 'single sign-on', '"SSO"'] } }) };
  assert.deepEqual((await searchTerms({ llm, source: src })).terms, ['SSO', 'SAML', 'single sign-on']);
  const broken = { structured: async () => { throw new Error('down'); } };
  const fb = await searchTerms({ llm: broken, source: src });
  assert.equal(fb.usedLlm, false);
  assert.ok(!fb.terms.includes('plan'), 'generic word dropped');
  assert.match(fb.note, /unavailable/);
});

test('termScore counts multi-word terms only when all words appear', () => {
  assert.equal(termScore(['SSO', 'single sign-on'], 'SSO rollout runbook: single sign-on with SAML'), 1);
  assert.equal(termScore(['SSO', 'single sign-on'], 'SSO rollout: sign in'), 0.5);
});

test('optional graph failures go to diagnostics, not the warning box', async () => {
  const repo = memoryRepo();
  const runId = await repo.createRun({ sourceType: 'jira_issue', sourceId: '1', sourceTitle: 't', requestedBy: 'me', notes: {} });
  await repo.saveMatches(runId, [{ type: 'issue', id: '5', key: 'A-5', title: 'x', verdict: 'partial', score: 70, reason: 'r', authorAccountId: 'acc', authorName: 'Bo' }]);
  const graph = createGraphClient({ sleep: async () => {}, maxRetries: 0, request: async () => res({ errors: [{ message: 'Permission checks are temporarily unavailable.' }] }) });
  const svc = createService({ repo, llm: null });
  const v = await svc.getView({ source: { type: 'jira_issue', id: '1', title: 't' }, jira: async () => res({}), confluence: null, graph, cloudId: 'c', accountId: 'me' });
  assert.deepEqual(v.notes, []);
  assert.ok(v.diagnostics.length >= 1);
  assert.equal(repo.runs[0].enriched, true, 'author known → no endless re-enrichment');
});

import { goalId } from '../src/lib/text.js';
test('goalId is short, stable and whitespace/case-insensitive', () => {
  const long = 'Has anyone already set up single sign-on for a department? We want to do it for Sales.';
  assert.ok(goalId(long).length <= 64);
  assert.equal(goalId(long), goalId(`  ${long.toUpperCase()}  `));
  assert.notEqual(goalId(long), goalId('Something else'));
});

// ---------- Refresh, don't redo ----------
import { buildRefreshPrompt, refreshStorage, creditCommentStorage, refreshPreview, refreshTitle, REFRESH_SCHEMA } from '../src/lib/refresh.js';
import { checkShape } from '../src/shared/schema.js';

const draft = {
  summary: 'The SSO runbook applies; Marketing needs its own app list.',
  stillValid: ['Pilot for a week', 'Keep a break-glass admin'],
  changes: [{ heading: 'Marketing apps', points: ['Confirm which tools Marketing uses <CMS & ads>'] }],
};

test('refresh draft schema accepts a good draft and rejects an empty one', () => {
  assert.deepEqual(checkShape(draft, REFRESH_SCHEMA), []);
  assert.ok(checkShape({ summary: 'x', stillValid: [], changes: [] }, REFRESH_SCHEMA).length > 0);
});

test('refresh prompt carries original, new work, change and stale date', () => {
  const p = buildRefreshPrompt({ original: { title: 'SSO rollout runbook', text: 'Pilot then disable passwords' }, source: { title: 'SSO for Marketing', text: '' }, whatChanged: 'Marketing uses HubSpot', staleSince: '2023-11-20' });
  assert.match(p, /ORIGINAL PAGE: SSO rollout runbook \(last reviewed 2023-11-20\)/);
  assert.match(p, /NEW WORK: SSO for Marketing/);
  assert.match(p, /Marketing uses HubSpot/);
});

test('refresh page links + credits the original and escapes text', () => {
  const html = refreshStorage({ draft, original: { title: 'SSO rollout runbook', url: 'https://s/wiki/x' }, author: 'Ana', team: 'Identity', refreshedBy: 'Bo', sourceTitle: 'SSO for Marketing', sourceUrl: 'https://s/browse/ADW-9', date: '2026-12-12' });
  assert.match(html, /refreshes <a href="https:\/\/s\/wiki\/x">SSO rollout runbook<\/a> by <strong>Ana<\/strong> \(Identity\)/);
  assert.match(html, /<h2>Still valid, reuse as-is<\/h2>/);
  assert.match(html, /&lt;CMS &amp; ads&gt;/);
  assert.match(creditCommentStorage({ authorAccountId: 'acc-1', newPageUrl: 'https://n', newPageTitle: 'T', sourceTitle: 'S' }), /ri:account-id="acc-1"/);
  assert.match(refreshPreview(draft), /Still valid:\n• Pilot for a week/);
  assert.equal(refreshTitle('SSO rollout runbook', '2026-12-12'), 'SSO rollout runbook (refresh 2026-12-12)');
});
