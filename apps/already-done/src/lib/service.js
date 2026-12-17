// Orchestration: source → candidates → LLM scores → top 3 → Teamwork Graph enrichment → view.
// Everything external is injected, so tests can run the whole flow with fakes.

import { findCandidates } from './candidates.js';
import { searchTerms } from './terms.js';
import { pickTop, scoreCandidates } from './scoring.js';
import { enrichMatches, teamRelation, viewerTeamIds } from './enrich.js';
import { adfToText, clip, htmlToText, isStale } from './text.js';

export const DEFAULT_SETTINGS = { hoursPerReuse: 4, staleAfterDays: 180, minScore: 50, cacheHours: 24 };
const HOURS_FACTOR = { same_goal: 1, partial: 0.5, related: 0.25 };

async function ok(res, what) {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`${what} → HTTP ${res.status} ${body.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json().catch(() => null);
}

export async function loadJiraSource(jira, issueKeyOrId) {
  const d = await ok(await jira(`/rest/api/3/issue/${issueKeyOrId}?fields=summary,description`), 'Load issue');
  return { type: 'jira_issue', id: String(d.id), key: d.key, title: d.fields.summary, text: adfToText(d.fields.description) };
}

export async function loadPageSource(confluence, pageId) {
  const d = await ok(await confluence(`/wiki/api/v2/pages/${pageId}?body-format=storage`), 'Load page');
  return { type: 'confluence_page', id: String(d.id), title: d.title, text: htmlToText(d.body?.storage?.value) };
}

export function createService({ repo, llm, settings = DEFAULT_SETTINGS, now = () => new Date(), log = () => {} }) {
  const cfg = { ...DEFAULT_SETTINGS, ...settings };

  /** Search + score + store. Used by triggers (asApp) and the panel/agent (asUser). */
  async function computeRun({ source, jira, confluence, requestedBy = null }) {
    const rejected = await repo.rejectedTargets(source.type, source.id);
    const expanded = await searchTerms({ llm, source });
    const found = await findCandidates({ jira, confluence, source, terms: expanded.terms });
    if (expanded.note) found.notes.push(expanded.note);
    const { scored, notes, usedLlm } = await scoreCandidates({ llm, source, candidates: found.candidates });
    const top = pickTop(scored, { minScore: cfg.minScore, rejected }).map((m) => ({
      ...m,
      stale: isStale(m, cfg.staleAfterDays, now()),
    }));
    const runNotes = { terms: found.terms, searched: found.searched, considered: found.candidates.length, usedLlm, notes: [...found.notes, ...notes] };
    const runId = await repo.createRun({
      sourceType: source.type,
      sourceId: source.id,
      sourceTitle: source.title,
      requestedBy,
      candidates: scored.map((s) => ({ type: s.type, id: s.id, title: s.title, verdict: s.verdict, score: s.score })),
      notes: runNotes,
    });
    await repo.saveMatches(runId, top);
    log(`[already-done] run ${runId} for ${source.type}:${source.id} → ${top.length} matches (llm=${usedLlm})`);
    return runId;
  }

  /** Drop matches the current user can't open (runs made by triggers used app permissions). */
  async function visibleTo(matches, { jira, confluence }) {
    const checks = await Promise.all(
      matches.map(async (m) => {
        try {
          const path = m.type === 'issue' ? `/rest/api/3/issue/${m.id}?fields=summary` : `/wiki/api/v2/pages/${m.id}`;
          const res = await (m.type === 'issue' ? jira : confluence)(path);
          return res.ok;
        } catch {
          return false;
        }
      }),
    );
    return matches.filter((_, i) => checks[i]);
  }

  /**
   * The panel/byline view. Reuses a fresh run (e.g. one the create-trigger already made),
   * otherwise computes a new one as the user; then enriches via the graph once.
   */
  async function getView({ source, jira, confluence, graph, cloudId, accountId, refresh = false, lookupName }) {
    let run = await repo.latestRun(source.type, source.id);
    const ageHours = run ? (now().getTime() - new Date(`${String(run.created_at).replace(' ', 'T')}Z`).getTime()) / 3600000 : Infinity;
    if (!run || refresh || !(ageHours < cfg.cacheHours)) {
      await computeRun({ source, jira, confluence, requestedBy: accountId });
      run = await repo.latestRun(source.type, source.id);
    }
    let matches = await repo.matchesForRun(run.id);
    // A cached run made by someone else (or by a trigger, as the app) must be re-checked for this viewer.
    const otherViewer = !run.requested_by || run.requested_by !== accountId;
    if (otherViewer) matches = await visibleTo(matches, { jira, confluence });

    let notes = run.notes?.notes ?? [];
    let diagnostics = run.notes?.diagnostics ?? [];
    if (!run.enriched && matches.length && graph) {
      const res = await enrichMatches({ graph, cloudId, matches, lookupName });
      for (const m of res.matches) await repo.saveEnrichment(m);
      matches = res.matches;
      // Optional lookups (linked PRs, page creator when the owner is known) failing is not worth
      // a warning: keep those for Diagnostics. Warn only when a card has no author at all.
      diagnostics = res.notes;
      const missingAuthor = matches.filter((m) => !m.authorName);
      if (missingAuthor.length) {
        notes = [...notes, `Couldn't find who did ${missingAuthor.length === 1 ? `"${missingAuthor[0].title}"` : `${missingAuthor.length} of these`}.`];
      } else {
        await repo.markEnriched(run.id, { ...run.notes, diagnostics });
      }
    }

    const viewerTeams = await viewerTeamIds({ graph, accountId });
    const rejected = await repo.rejectedTargets(source.type, source.id);
    const actions = await repo.actionsForSource(source.type, source.id);
    const considered = (typeof run.candidates === 'string' ? JSON.parse(run.candidates) : run.candidates) ?? [];
    return {
      source: { type: source.type, title: source.title },
      runId: run.id,
      terms: run.notes?.terms ?? [],
      // Candidate titles are only shown to the person whose own search produced them.
      candidates: (otherViewer ? [] : considered.slice(0, 10)).map((c) => ({ type: c.type, title: c.title, verdict: c.verdict, score: c.score })),
      generatedAt: run.created_at,
      searched: run.notes?.searched ?? 0,
      considered: run.notes?.considered ?? 0,
      usedLlm: Boolean(run.notes?.usedLlm),
      notes,
      diagnostics,
      matches: matches
        .filter((m) => !rejected.has(`${m.type}:${m.id}`))
        .map((m) => ({
          matchId: m.matchId,
          type: m.type,
          key: m.key,
          title: m.title,
          url: m.url,
          authorName: m.authorName,
          authorAccountId: m.authorAccountId,
          isMe: Boolean(accountId && m.authorAccountId === accountId),
          teamName: m.teamName,
          teamUrl: m.teamUrl,
          teamRelation: teamRelation(m.extra?.teamIds, viewerTeams),
          verdict: m.verdict,
          score: m.score,
          reason: m.reason,
          stale: m.stale,
          lastDate: m.updatedAt ? String(m.updatedAt).slice(0, 10) : null,
          prs: m.extra?.prs ?? [],
          prCount: m.extra?.prCount ?? 0,
          done: [...(actions.get(`${m.type}:${m.id}`) ?? [])],
        })),
    };
  }

  function hoursFor(verdict) {
    return Math.round(cfg.hoursPerReuse * (HOURS_FACTOR[verdict] ?? 0) * 10) / 10;
  }

  return { computeRun, getView, hoursFor, settings: cfg };
}

// ---------- Message builders for the buttons (pure, tested) ----------

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const absolute = (baseUrl, url) => (/^https?:/i.test(url ?? '') ? url : `${baseUrl.replace(/\/$/, '')}${url ?? ''}`);

export function askAuthorAdf({ match, sourceTitle, baseUrl }) {
  const content = [];
  if (match.authorAccountId) {
    content.push({ type: 'mention', attrs: { id: match.authorAccountId, text: `@${match.authorName ?? 'author'}` } });
    content.push({ type: 'text', text: ' ' });
  }
  content.push(
    { type: 'text', text: 'it looks like you already did this: ' },
    { type: 'text', text: match.title, marks: [{ type: 'link', attrs: { href: absolute(baseUrl, match.url) } }] },
    { type: 'text', text: ` (${match.score}% match: ${clip(match.reason, 160)}). Could it be reused for "${clip(sourceTitle, 120)}"?` },
  );
  return {
    type: 'doc',
    version: 1,
    content: [
      { type: 'paragraph', content },
      { type: 'paragraph', content: [{ type: 'text', text: 'Sent with Already Done.', marks: [{ type: 'em' }] }] },
    ],
  };
}

export function askAuthorStorage({ match, sourceTitle, baseUrl }) {
  const mention = match.authorAccountId ? `<ac:link><ri:user ri:account-id="${esc(match.authorAccountId)}" /></ac:link> ` : '';
  return (
    `<p>${mention}it looks like you already did this: <a href="${esc(absolute(baseUrl, match.url))}">${esc(match.title)}</a> ` +
    `(${match.score}% match: ${esc(clip(match.reason, 160))}). Could it be reused for "${esc(clip(sourceTitle, 120))}"?</p>` +
    '<p><em>Sent with Already Done.</em></p>'
  );
}

export function reuseStorage({ match, baseUrl }) {
  const by = match.authorName ? ` by ${esc(match.authorName)}${match.teamName ? ` (${esc(match.teamName)})` : ''}` : '';
  return `<p>♻️ Reusing existing work: <a href="${esc(absolute(baseUrl, match.url))}">${esc(match.title)}</a>${by}. <em>Recorded with Already Done.</em></p>`;
}

export function remoteLinkBody({ match, baseUrl }) {
  return {
    globalId: `already-done:${match.type}:${match.id}`,
    application: { name: 'Already Done', type: 'already-done' },
    relationship: 'reuses',
    object: {
      url: absolute(baseUrl, match.url),
      title: `Reuses: ${clip(match.title, 200)}`,
      summary: clip(match.reason, 250),
    },
  };
}
