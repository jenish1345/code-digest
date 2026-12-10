// Finds candidate "prior work" with Jira JQL and Confluence CQL text search.
// The Teamwork Graph has no text search, so this is the retrieval step; the graph
// enriches the winners afterwards (author, team, linked PRs).
//
// `jira` and `confluence` are request functions: (path, init) => fetch-style Response,
// e.g. api.asUser().requestJira. Using asUser in the panel means people only ever see
// matches they are allowed to open.

import { adfToText, clip, htmlToText, keywords, lastReviewed, termScore } from './text.js';

const quote = (w) => `"${w.replace(/["\\]/g, '')}"`;

async function json(res, what) {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${what} → HTTP ${res.status} ${body.slice(0, 200)}`);
  }
  return res.json();
}

/**
 * Two complementary queries, merged:
 *  - titles containing any key term (titles carry the goal, and they're short, so few false hits)
 *  - full text containing the top 3 terms (Jira/Confluence rank by relevance)
 * One broad OR across 6 terms drowned the right page in sample content on busy sites.
 */
export function searchQueries(terms, field) {
  const titleField = field === 'jql' ? 'summary' : 'title';
  const textField = field === 'jql' ? 'text' : 'siteSearch';
  const queries = [terms.map((t) => `${titleField} ~ ${quote(t)}`).join(' OR ')];
  const top = terms.slice(0, 3);
  if (top.length) queries.push(`${textField} ~ ${quote(top.join(' '))}`);
  return queries;
}

const dedupe = (items) => [...new Map(items.map((i) => [`${i.type}:${i.id}`, i])).values()];

export async function searchJira(jira, terms, opts = {}) {
  if (!terms.length) return [];
  const results = await Promise.all(searchQueries(terms, 'jql').map((q) => searchJiraOnce(jira, q, opts)));
  return dedupe(results.flat());
}

async function searchJiraOnce(jira, query, { excludeKey, limit = 20 } = {}) {
  const jql = `(${query})${excludeKey ? ` AND issuekey != ${excludeKey}` : ''} ORDER BY updated DESC`;
  const data = await json(
    await jira('/rest/api/3/search/jql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        jql,
        maxResults: limit,
        fields: ['summary', 'description', 'status', 'reporter', 'assignee', 'updated', 'resolutiondate', 'project'],
      }),
    }),
    'Jira search',
  );
  return (data.issues ?? []).map((i) => {
    const f = i.fields ?? {};
    const person = f.assignee ?? f.reporter ?? null;
    const body = adfToText(f.description);
    return {
      type: 'issue',
      id: String(i.id),
      key: i.key,
      title: f.summary ?? i.key,
      text: body,
      excerpt: clip(body, 600),
      url: `/browse/${i.key}`,
      authorAccountId: person?.accountId ?? null,
      authorName: person?.displayName ?? null,
      updatedAt: f.resolutiondate ?? f.updated ?? null,
      reviewedAt: lastReviewed(body),
      done: f.status?.statusCategory?.key === 'done',
      container: f.project?.name ?? null,
    };
  });
}

export async function searchConfluence(confluence, terms, opts = {}) {
  if (!terms.length) return [];
  const results = await Promise.all(searchQueries(terms, 'cql').map((q) => searchConfluenceOnce(confluence, q, opts)));
  return dedupe(results.flat());
}

async function searchConfluenceOnce(confluence, query, { excludeId, limit = 20 } = {}) {
  const cql = `type = page AND (${query})${excludeId ? ` AND id != ${excludeId}` : ''}`;
  const data = await json(
    await confluence(`/wiki/rest/api/search?cql=${encodeURIComponent(cql)}&limit=${limit}`, {
      headers: { Accept: 'application/json' },
    }),
    'Confluence search',
  );
  return (data.results ?? [])
    .filter((r) => r.content?.id)
    .map((r) => ({
      type: 'page',
      id: String(r.content.id),
      title: r.content.title ?? r.title,
      text: htmlToText(r.excerpt),
      excerpt: clip(htmlToText(r.excerpt), 600),
      url: `/wiki${r.content._links?.webui ?? r.url ?? ''}`,
      authorAccountId: null,
      authorName: null,
      updatedAt: r.lastModified ?? null,
      reviewedAt: null,
      done: true,
      container: r.resultGlobalContainer?.title ?? null,
    }));
}

/** Loads a page body so the LLM and the staleness check see more than a search excerpt. */
export async function loadPageDetails(confluence, candidate) {
  const data = await json(
    await confluence(`/wiki/api/v2/pages/${candidate.id}?body-format=storage`, { headers: { Accept: 'application/json' } }),
    `Confluence page ${candidate.id}`,
  );
  const body = htmlToText(data.body?.storage?.value);
  return {
    ...candidate,
    text: body,
    excerpt: clip(body, 900),
    authorAccountId: data.ownerId ?? data.authorId ?? null,
    updatedAt: data.version?.createdAt ?? candidate.updatedAt,
    reviewedAt: lastReviewed(body),
  };
}

/**
 * Search both products, merge, rank lexically, keep the best `keep` for the LLM.
 * Search failures (e.g. Confluence not installed) become notes, not errors.
 */
export async function findCandidates({ jira, confluence, source, keep = 8, terms: givenTerms }) {
  const terms = givenTerms?.length ? givenTerms : keywords(source.title, source.text, 6);
  // Rank with the search terms plus the plain keywords, so wording and synonyms both count.
  const rankTerms = [...new Set([...terms, ...keywords(source.title, source.text, 6)])];
  const notes = [];
  const settled = await Promise.allSettled([
    jira ? searchJira(jira, terms, { excludeKey: source.type === 'jira_issue' ? source.key : undefined }) : [],
    confluence ? searchConfluence(confluence, terms, { excludeId: source.type === 'confluence_page' ? source.id : undefined }) : [],
  ]);
  const found = [];
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') found.push(...s.value);
    else notes.push(`${i === 0 ? 'Jira' : 'Confluence'} search failed: ${s.reason.message}`);
  });

  const ranked = found
    .map((c) => ({ ...c, lexical: termScore(rankTerms, `${c.title} ${c.title} ${c.text}`) }))
    .filter((c) => c.lexical > 0)
    .sort((a, b) => b.lexical - a.lexical)
    .slice(0, keep);

  if (confluence) {
    await Promise.all(
      ranked.map(async (c, i) => {
        if (c.type !== 'page') return;
        try {
          ranked[i] = { ...(await loadPageDetails(confluence, c)), lexical: c.lexical };
        } catch (e) {
          notes.push(`Could not load page "${c.title}": ${e.message}`);
        }
      }),
    );
  }
  return { terms, candidates: ranked, searched: found.length, notes };
}
