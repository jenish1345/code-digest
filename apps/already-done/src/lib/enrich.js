// Teamwork Graph enrichment for the top matches, run AS THE USER.
// Shapes verified on 8 Dec 2026 by introspection (see docs/teamwork-graph-curated-queries.md):
//   confluencePageCreator / confluencePageOwners(id: page ARI) → AtlassianUser { accountId name }
//   atlassianUserInTeams(userId: user ARI)                     → AtlassianTeam { id displayName profileUrl }
//   jiraWorkItemLinkedExternalPullRequests(id: issue ARI)      → ExternalPullRequest { title url status }

export const pageAri = (cloudId, pageId) => `ari:cloud:confluence:${cloudId}:page/${pageId}`;
export const issueAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;
export const userAri = (accountId) => `ari:cloud:identity::user/${accountId}`;

const nodes = (conn) => (conn?.edges ?? []).map((e) => e?.node).filter(Boolean);

// Creator and owners are separate operations: on 8 Dec 2026 a combined query failed as a whole
// ("Permission checks are temporarily unavailable" + null cypherQueryV2), losing both fields.
export const Q_PAGE_CREATOR = `query alreadydone_pageCreator($id: ID!) {
  confluencePageCreator(id: $id, first: 1) { edges { node { ... on AtlassianUser { id accountId name } } } }
}`;
export const Q_PAGE_OWNERS = `query alreadydone_pageOwners($id: ID!) {
  confluencePageOwners(id: $id, first: 1) { edges { node { ... on AtlassianUser { id accountId name } } } }
}`;

export const Q_USER_TEAMS = `query alreadydone_userTeams($userId: ID!) {
  atlassianUserInTeams(userId: $userId, first: 5) {
    edges { node { ... on AtlassianTeam { id displayName profileUrl } } }
  }
}`;

export const Q_ISSUE_PRS = `query alreadydone_issuePrs($id: ID!) {
  jiraWorkItemLinkedExternalPullRequests(id: $id, first: 5) {
    edges { node { ... on ExternalPullRequest { title url status displayId } } }
  }
}`;

/**
 * Adds author (name, accountId), team (name, url) and linked PRs to each match.
 * Every graph failure becomes a note; REST data already on the match stays as the fallback.
 * `lookupName(accountId)` resolves names the graph didn't return (REST user lookup).
 */
/** The viewer's own team ids (Teamwork Graph), to tell "your team did this" from "another team did this". */
export async function viewerTeamIds({ graph, accountId }) {
  if (!graph || !accountId) return null;
  try {
    const { data } = await graph.query(Q_USER_TEAMS, { userId: userAri(accountId) }, 'alreadydone_userTeams');
    return nodes(data.atlassianUserInTeams).map((t) => t.id).filter(Boolean);
  } catch {
    return null;
  }
}

/** 'other' = done by a team you're not in (the waste this app exists to stop), 'yours', or null if unknown. */
export function teamRelation(authorTeamIds, viewerTeams) {
  if (!viewerTeams?.length || !authorTeamIds?.length) return null;
  return authorTeamIds.some((id) => viewerTeams.includes(id)) ? 'yours' : 'other';
}

export async function enrichMatches({ graph, cloudId, matches, lookupName }) {
  const notes = [];
  const teamCache = new Map();

  async function teamsOf(accountId) {
    if (!teamCache.has(accountId)) {
      teamCache.set(
        accountId,
        graph
          .query(Q_USER_TEAMS, { userId: userAri(accountId) }, 'alreadydone_userTeams')
          .then(({ data }) => nodes(data.atlassianUserInTeams))
          .catch((e) => {
            notes.push(`Teams lookup failed: ${e.message.slice(0, 160)}`);
            return [];
          }),
      );
    }
    return teamCache.get(accountId);
  }

  const out = await Promise.all(
    matches.map(async (m) => {
      const extra = { ...(m.extra ?? {}) };
      let { authorAccountId, authorName } = m;

      if (m.type === 'page') {
        const id = pageAri(cloudId, m.id);
        const [ownerRes, creatorRes] = await Promise.allSettled([
          graph.query(Q_PAGE_OWNERS, { id }, 'alreadydone_pageOwners'),
          graph.query(Q_PAGE_CREATOR, { id }, 'alreadydone_pageCreator'),
        ]);
        const owner = ownerRes.status === 'fulfilled' ? nodes(ownerRes.value.data.confluencePageOwners)[0] : null;
        const creator = creatorRes.status === 'fulfilled' ? nodes(creatorRes.value.data.confluencePageCreator)[0] : null;
        if (ownerRes.status === 'rejected') notes.push(`Page owner lookup failed for "${m.title}": ${ownerRes.reason.message.slice(0, 160)}`);
        if (creatorRes.status === 'rejected') notes.push(`Page creator lookup failed for "${m.title}": ${creatorRes.reason.message.slice(0, 160)}`);
        const who = owner ?? creator;
        if (who?.accountId) {
          authorAccountId = who.accountId;
          authorName = who.name ?? authorName;
          extra.authorSource = 'teamwork-graph';
        }
        if (creator?.accountId && owner?.accountId && creator.accountId !== owner.accountId) extra.creatorName = creator.name;
      }

      if (m.type === 'issue') {
        try {
          const { data } = await graph.query(Q_ISSUE_PRS, { id: issueAri(cloudId, m.id) }, 'alreadydone_issuePrs');
          const prs = nodes(data.jiraWorkItemLinkedExternalPullRequests);
          extra.prs = prs.slice(0, 3).map((p) => ({ title: p.title ?? p.displayId, url: p.url, status: p.status }));
          extra.prCount = prs.length;
        } catch (e) {
          notes.push(`Linked PR lookup failed for ${m.key}: ${e.message.slice(0, 160)}`);
        }
      }

      if (authorAccountId && !authorName && lookupName) {
        authorName = await lookupName(authorAccountId).catch(() => null);
      }

      let teamName = null;
      let teamUrl = null;
      if (authorAccountId) {
        const teams = await teamsOf(authorAccountId);
        if (teams.length) {
          teamName = teams[0].displayName ?? null;
          teamUrl = teams[0].profileUrl ?? null;
          extra.teamIds = teams.map((t) => t.id).filter(Boolean);
          extra.otherTeams = teams.slice(1, 3).map((t) => t.displayName).filter(Boolean);
        }
      }
      return { ...m, authorAccountId, authorName, teamName, teamUrl, extra };
    }),
  );
  return { matches: out, notes: [...new Set(notes)] };
}
