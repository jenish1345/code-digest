# Already Done — Devpost submission

**Category:** Apps for Business Teams · **Bonus:** Best app with Teamwork Graph integration
**Install:** see [`docs/INSTALL-LINKS.md`](../INSTALL-LINKS.md) · **Code:** https://github.com/jenish1345/code-digest

## Tagline
Stops your team redoing work that already exists, and refreshes stale work instead of starting over.

## Inspiration
In every company someone writes a vendor checklist, a churn analysis or an SSO runbook, and a year later another
team does it again from scratch because nobody knew it existed. Search doesn't fix this: you only search for
things you suspect exist, and keyword search can't tell "the same goal" from "the same words".

## What it does
- **The moment a Jira issue or Confluence page is created**, Already Done looks for work that already achieves the same goal.
- **Cards** on the issue (an "Already done?" panel and a sidebar entry on every issue) and on the page byline say
  *"Already done: Vendor onboarding checklist by Ana (Procurement Ops), 92% match"*, with a one-line reason.
- **Reuse** links the work (a remote link on the issue, or a comment on the page) and records hours saved.
  **Ask author** posts a comment that @mentions the author. **Not the same** hides the match for good.
- **Refresh, don't redo:** if the match is stale, Forge LLM drafts *only what changed* (what's still valid plus the
  changes) and publishes it as a child page that links the original, then credits and notifies its author.
- **Rovo agent** "Has anyone done this before?" runs the same search from chat, works from the issue or page you're
  on, and can draft and publish a refresh after you approve it.
- **Savings dashboard:** hours saved, reuses, refreshes, most-reused people, recent activity.

## How we built it (Forge, Teamwork Graph, Rovo)
| Need | Forge feature |
|---|---|
| React to new work | `trigger` on `avi:jira:created:issue` and `avi:confluence:created:page` |
| Find candidates | Jira JQL + Confluence CQL (two focused queries: titles, then full text) |
| Smart search terms | **Forge LLM** (Claude Haiku) expands "single sign-on" → SSO, SAML; keyword fallback |
| Judge "same goal" vs "same words" | **Forge LLM** with forced tool-call JSON: verdict, 0-100 score, one-line reason (temperature 0) |
| Who did it, which team | **Teamwork Graph** curated queries as the user: `confluencePageOwners`, `confluencePageCreator`, `atlassianUserInTeams`, `jiraWorkItemLinkedExternalPullRequests` |
| Draft a refresh | **Forge LLM** (Claude Sonnet) in a background **Forge queue** consumer (UI calls are capped at 25 s) |
| Data | **Forge SQL** (runs, matches, feedback, refreshes, audit) + **KVS** settings |
| UI | UI Kit: `jira:issuePanel`, `jira:issueContext`, `confluence:contentBylineItem`, `jira:globalPage` |
| Chat | `rovo:agent` + 4 `action`s (find, draft, get draft, publish) |

**Teamwork Graph details** (bonus): the graph has no text search, so retrieval is JQL/CQL and the graph supplies the
*relationships*: page owner/creator → their teams → profile links, and issue → linked pull requests. Calls run as the
user (`api.asUser().requestTeamworkGraph`), so nobody sees people or work they can't access. The shared client treats
HTTP 200 + `errors` as failure, retries "temporarily unavailable" errors with backoff, retries suspiciously empty
results once, and keeps optional lookups out of the user's way (they show under Diagnostics).

**How the graph changes the result:** the graph also looks up *your* teams and compares them with the author's. A match
done by a team you're not in is flagged **Done by another team**: that's the cross-team duplication nobody can see
from search alone, and the case where **Ask author** saves the most time. Without the graph, a card is just a
search hit; with it, you know who to ask, which team owns it, and whether code already shipped (linked PRs).

**Privacy and permissions:** the panel searches as the user. Trigger-made results are re-checked for the viewing
user's access, and Confluence pages found by the app are shown only after a per-user permission check. All data stays in Atlassian-hosted Forge storage (no external services).

## Challenges
- Confluence search as the user from a Jira context returned nothing on our site; we added an app-search fallback
  that only shows pages Confluence confirms the user can read.
- One broad OR query drowned the right page in sample content on a busy site; two focused queries fixed it.
- LLM drafting exceeded the 25 s UI limit; drafting moved to a Forge queue with polling.

## Accomplishments
Tested on a brand-new site from the production install: install, seed and matching worked first try (92% same-goal match).

## What's next
Per-team hours-saved settings, Slack/Teams digests of "you're about to redo X", and Teamwork Graph connectors to bring in
Google Drive and Figma work.

---

## Test steps for judges (about 5 minutes)
1. Install with the link in `docs/INSTALL-LINKS.md` on your site (Jira **and** Confluence).
2. Seed demo data from a terminal: `cp .env.example .env`, fill it in, then `npm run seed:already-done`.
   Get the seed scripts first: `git clone https://github.com/jenish1345/code-digest && cd code-digest` (needs Node 20+; no `npm install`).
   In `.env` set SITE to your site URL, your Atlassian email, and a classic API token ("Create API token", not "with scopes").
   This creates space ADKB (8 pages of past work) and project ADW (6 finished issues).
3. In **ADW** create an issue: *Onboard a new analytics vendor*, description *"Need security review, data processing agreement, finance setup and SSO access."*
4. Open the issue → **Apps → Already done?** (or the panel). Expect a **Same goal** match (~90%) for the **Vendor onboarding checklist** page, marked **Stale**. A related finished ADW issue may also appear.
5. Click **Reuse** → a "Reuses: …" link appears on the issue (or a "relates to" link for an issue match). Try **Ask author** and **Not the same**.
6. In ADKB create a page *Plan: single sign-on for the Marketing team* ("move Marketing to SSO with SAML, pilot, then switch off passwords").
   Open **Already done?** in the byline → *SSO rollout runbook* (stale). Click **Refresh, don't redo**, add "Marketing uses HubSpot",
   **Draft only what changed** (15-30 s) → **Publish as new page + credit author** → a child page appears under the runbook and the author is credited.
7. Jira → Apps → **Already Done — savings** shows hours saved and recent activity.
8. With Rovo: open Rovo chat → **Already Done** agent → "Has anyone done this before?"

Because you seeded the demo data yourself, cards say "by you"; on a real site they name the original author.
Teams appear on cards once your site has Atlassian Teams with members. Step 8 needs a site with Rovo.

## 3-minute video script
| Time | Show | Say |
|---|---|---|
| 0:00 | A new ADW issue "Onboard a new analytics vendor" | "Every company redoes work it already has. Watch what happens when I create this issue." |
| 0:15 | Panel: Same goal 92%, by Ana (Procurement Ops), Stale | "Already Done found the vendor checklist, who wrote it, their team from the Teamwork Graph, and why it matches." |
| 0:45 | Click Reuse; show the link | "One click reuses it and logs the hours saved." |
| 1:00 | Confluence SSO page → byline → runbook (stale) | "It works in Confluence too. This runbook is two years old." |
| 1:15 | Refresh, don't redo → draft → publish → child page + credit comment | "Instead of rewriting it, Forge LLM drafts only what changed, publishes it next to the original, and credits the author." |
| 2:00 | Rovo chat: "Has anyone set up SSO for a department?" | "The same search lives in Rovo." |
| 2:25 | Savings dashboard | "Every reuse and refresh is counted: hours saved and the people whose work gets reused." |
| 2:45 | Architecture slide (triggers → JQL/CQL → Forge LLM → Teamwork Graph → UI Kit) | "Built on Forge: Teamwork Graph, Forge LLM, SQL and Rovo, running on Atlassian." |
