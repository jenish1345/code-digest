# Codegeist 2026 — architecture proposal (for approval)

Status: **proposal, nothing built yet.** Docs checked 7 Dec 2026. Every item marked
⚠ changes the original plan.

## 0. Platform facts that shape all three apps

| Topic | What the docs say now | Consequence |
|---|---|---|
| Rovo on judges' sites | Rovo is paid-plan only. Free developer sites show no Rovo chat. `forge site provision` demo sites include Enterprise Jira, Confluence, JSM **and Rovo** (one per developer, 90 days). | ⚠ Every app must work **without** Rovo (panels/pages do the core job). README tells judges: use a Rovo-enabled site or a demo site for the agent part. |
| Install link | Developer console → Distribution → "Sharing" (anyone with the link). Production environment. | Deploy each app to `production` and share. Re-test the link on a second site. |
| Teamwork Graph (Preview) | `api.asUser().requestTeamworkGraph()` only — **no asApp**. Per-object scopes `read:graph:<object>:<product>`. Raw Cypher removed: use **curated queries** (≤25 rows/page) or **persisted Cypher** (registered ahead of time; reported to work only from a logged-in browser). Installing needs **org admin**. Errors can come back as HTTP 200; rate-limit/missing-scope can return **empty lists**. Operation names must look like `company_operation`. | ⚠ Product-event triggers have no user, so they **cannot** query the graph. ⚠ Use curated queries only (persisted queries would need a manual step on each judge's site). Shared client: named operations, success = `data && !errors`, retry with backoff on empty+rate-limit, page until `hasNextPage=false`, return `notes[]`. |
| TWG is not a search engine | Curated queries traverse relationships (user→work items, team→members, issue→PRs…). No "find similar text" query. | ⚠ App 1 finds candidates with JQL/CQL text search, then uses the graph for author → team → related PRs/pages. |
| Rovo actions | Module key is `action` (docs call it "Rovo action"). Practical limits reported: keep responses < ~1 MB and finish in ~20 s in chat; GET actions most reliable. | Actions must be fast; LLM work in actions uses Haiku and short prompts. |
| `rovo:skill` | **Preview**, deployable to dev/staging/**production**. `source.dir` with `SKILL.md`; `dependencies.tools` = action keys. Agent lists it under `skills`. | OK for App 2. From 5 Jan 2027 `app.rovo` metadata becomes mandatory — after the deadline, but I'll add it if the CLI already accepts it. |
| `rovo:mcp` | **Preview**, max one per app, `tools:` = action keys (≤50). External clients connect to `https://mcp.atlassian.com/forge/<appId>` via OAuth 2.1. **Off by default**: a site/org admin must enable the tools under Admin → Apps → Sites → Connected apps. Atlassian staff: external clients **don't need Rovo** on the site. | App 3's MCP demo works even on a non-Rovo site. README must include the admin toggle step. |
| Forge LLM | `llm` module + `@forge/llm` `chat()`. Text in/out only (no structured output/tool use) → parse JSON defensively. Billed to **you** (developer). Adding the module = major version. Models include `claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`. | Haiku for scoring/detection, Sonnet for drafting. Cap tokens per call. |
| Forge SQL | `sql` module, MySQL-compatible (TiDB). No foreign keys; one statement per query; 128 MiB per dev install, 1 GiB per prod install. | Fine for ledgers/dashboards. Never store PII values in SQL. |
| KVS secrets | `kvs.setSecret/getSecret` = encrypted, not queryable. | App 3 vault. |
| Bitbucket | Bitbucket (workspace) scopes **cannot** be combined with Jira/Confluence (site) scopes in one app (deploy error "Workspace scopes can not be used with site scopes"). Multi-app compatibility covers Jira + Confluence only. | ⚠ App 2 can't create a branch/PR from a Jira-installed Rovo agent. See §2. |
| Scope cap | 50 scopes per app. | Fine. |

## 1. App 1 — Already Done (Business Teams + Teamwork Graph bonus)

Flow:
1. `avi:jira:created:issue` / `avi:confluence:created:page` → as app: JQL `text ~` + CQL `siteSearch ~` on the title/summary → store ≤15 candidates, status `pending_enrich`.
2. User opens the issue panel / byline item → resolver runs **as that user**: Teamwork Graph curated queries for each candidate's author → team, related PRs (`ExternalPullRequest`) and the author's other pages/issues → Forge LLM (Haiku) labels each `same_goal | partial | related` with a 0–100 score and a one-line reason → keep top 3, cache.
3. Card: "Already done: <title> by <person> (<team>), 92% match" + Reuse / Ask author / Not the same.
   - Reuse → link issue to the match (Jira remote link or Confluence link), log hours saved.
   - Ask author → comment that @mentions the author (that is the notification).
   - Not the same → negative feedback; excluded next time.
4. Rovo agent "Has anyone done this before?" calls `find-prior-work` (runs as the chatting user, so the graph works).
5. Refresh, don't redo: if the match's last update > `staleAfterDays` (default 180), `draft-refresh` (Sonnet) writes only the delta; the user approves; `publish-refresh` appends a section **"Refresh <date>"** to a new child page that links the original, credits the author and @mentions them. Two-step (draft → publish) so the agent never writes without approval.
6. Dashboard (`jira:globalPage`): reuses, hours saved, most-reused authors.

SQL:
```sql
match_runs(id PK, source_type ENUM('jira_issue','confluence_page','agent'), source_id, source_title,
           requested_by, status ENUM('pending_enrich','scored','failed'), notes JSON, created_at)
matches(id PK, run_id, target_type ENUM('page','issue','pull_request'), target_id, target_url, title,
        author_account_id, author_name, team_id, team_name, verdict ENUM('same_goal','partial','related'),
        score TINYINT, reason VARCHAR(280), target_updated_at, is_stale BOOL, rank TINYINT)
feedback(id PK, match_id, account_id, action ENUM('reuse','ask_author','not_same','refresh'),
         hours_saved DECIMAL(5,1), created_at)
refreshes(id PK, match_id, draft_md MEDIUMTEXT, status ENUM('draft','published','discarded'),
          new_page_id, author_notified BOOL, created_by, created_at)
audit_log(id PK, at, actor, action, target, detail JSON)
```
KVS: `settings` = `{ hoursPerReuse: 4, staleAfterDays: 180, minScore: 60 }`.

## 2. App 2 — Earned Autonomy (Software Teams + Best Rovo Agent)

**Answer to "PR or patch?" → patch + PR description.** A Jira-installed Rovo agent can't call
Bitbucket (scope conflict above). The alternative — a second, Bitbucket-installed companion app
that turns an approved attempt into a branch + PR — is possible but doubles installs for judges
and still can't talk to the Jira app directly. Recommendation: patch + PR description now; only
consider the companion app if Day 5 ends early.

Honest limitation for the demo: the agent can't read the repository, so it plans from the issue
text, acceptance criteria and any code the issue contains. Seed issues include the relevant
snippet.

- Trust per (agent, task type) from the ledger: `score = (merged+1)/(merged+declined+2) − 0.15·reverts − 0.25·incidents`, clamped 0–1.
  Laplace smoothing (the +1/+2) stops one lucky merge from earning L3.
- Ladder (per task type, editable in KVS):
  L3 fast-track ≥ 0.90 & n ≥ 10 & no incident in 30 d · L2 one reviewer ≥ 0.75 & n ≥ 5 · L1 two reviewers ≥ 0.50 · else L0 suggest only.
- Enforcement lives **in our actions**, not in Rovo: `draft-change` refuses executable output at L0; `request-human-review` sets reviewer count from the level; migrations never exceed L2 (policy cap).
- Task type: Jira label `ea:bug_fix|ui|migration|docs`, else issue type mapping, else LLM classification (stored).
- Grader: Sonnet scores the attempt against the "Acceptance criteria" section of the description → per-criterion pass/fail + reason → `grade_score`. Grade < 60 auto-escalates.
- Human approve/decline in the panel → outcome row → trust recomputed → audit row.
- Incidents: issues labelled `ea:incident` and linked to the attempt's issue (software projects have no Incident type), counted on recompute.
- Reusable pieces: actions `get-trust-score`, `grade-change`, `request-human-review` + skill `trust-gate` (any other Rovo agent on the site can attach the same actions).

SQL:
```sql
attempts(id PK, issue_key, task_type ENUM('bug_fix','ui','migration','docs'), agent_key,
         level_at_attempt TINYINT, plan_md MEDIUMTEXT, patch MEDIUMTEXT, pr_description MEDIUMTEXT,
         grade_score TINYINT, grade_json JSON, reviewers_required TINYINT,
         status ENUM('suggested','drafted','graded','pending_review','approved','declined'),
         created_by, created_at, decided_by, decided_at)
outcomes(id PK, attempt_id, agent_key, task_type, outcome ENUM('merged','declined','reverted','incident'),
         source ENUM('human','seed','jira_link'), created_at)
trust_scores(agent_key, task_type, score DECIMAL(4,3), level TINYINT, merged INT, declined INT,
             reverts INT, incidents INT, updated_at, PRIMARY KEY(agent_key, task_type))
audit_log(id PK, at, actor, action, target, detail JSON)
```
Seed: 4 task types with different histories (docs = L3, bug_fix = L2, ui = L1, migration = L0 after a revert + incident) so the demo shows all four levels.

## 3. App 3 — PII Shield (Specialized Industries + Best MCP App)

⚠ **"Before any AI reads it" can't be guaranteed on Forge.** `avi:jira:created:issue` fires
*after* Jira has saved the request. By then:
- the original text is in the issue history (Forge can't delete it)
- notification emails may have gone out
- Atlassian's own AI and search may already have it indexed.

JSM UI modifications (Preview) can change the portal create form before submit, but the docs
say users need Jira + JSM product access for it to load, so it likely won't run for portal
customers. I'll test it on Day 5 and use it only as a bonus if it works.

Defensible claim for Devpost: **"Every AI that reads tickets through PII Shield — Rovo agents
and external MCP clients — only ever sees tokens. The ticket text is tokenized within seconds of
create/update."** History and emails are listed as a known limitation. Rules say don't
misrepresent, and judges will test.

Second point: detecting names and addresses with Forge LLM means the LLM sees raw text. Forge
LLM is Atlassian-hosted and data stays in the platform, so the precise claim is "no external or
agent AI sees raw values". Pipeline: regex + checksums first (Luhn for cards, IBAN mod-97, email,
phone, DOB, MRN patterns) → those are tokenized **before** the LLM pass → Haiku finds only the
remaining names and addresses.

- Tokens are stable per ticket: the same value gets the same token, via HMAC(normalized value, per-install salt).
- Vault (KVS secrets): `vault:<issueId>:<TOKEN>` → `{value, type}`; `rev:<issueId>:<hmac>` → token; `idx:<issueId>` → token list (names only).
- Unmask = the user is in the permitted group (Jira REST group lookup, asApp) **and** gives a reason → audited. Others get tokens.
- MCP: `mask-text`, `unmask-text`, `scan-ticket` are `action`s, exposed through one `rovo:mcp` module and a Rovo agent.
- Compliance panel: counts by type, last scan, unmask history; export audit as a Confluence page (optional Confluence app).
- Presets: Healthcare (`[PATIENT_n]`, `[MRN_n]`, `[DOB_n]`, `[PHONE_n]`, `[EMAIL_n]`, `[ADDRESS_n]`, `[INSURANCE_ID_n]`), Finance (`[CUSTOMER_n]`, `[CARD_n]`, `[IBAN_n]`, `[ACCOUNT_n]`, `[SSN_n]`, …).

SQL (never values):
```sql
scans(id PK, issue_key, fields VARCHAR(100), preset ENUM('healthcare','finance'), counts JSON,
      llm_used BOOL, trigger_source ENUM('event','mcp','action','panel'), at)
unmask_events(id PK, issue_key, tokens JSON, account_id, reason VARCHAR(500),
              channel ENUM('panel','mcp','rovo'), allowed BOOL, at)
audit_log(id PK, at, actor, action, target, detail JSON)
```
KVS: `settings:<projectKey>` = `{ preset, permittedGroup, maskComments: true }`, `salt` (secret).

## 4. Monorepo

```
/package.json                 npm workspaces: packages/*, apps/*
/packages/shared/src
  graph.js      requestTeamworkGraph wrapper: named ops, 200+errors=fail, backoff, paging, notes[]
  llm.js        chat() wrapper: model tiers, timeout, JSON extraction + schema check, token cap
  audit.js      audit_log insert/list (+ table DDL)
  sql.js        migration runner helper
  ui/           shared UI Kit components (MatchCard, LevelBadge, StatTile, AuditTable)
/apps/<app>/
  manifest.yml  src/index.js  src/frontend/index.jsx  src/db/migrations.js
  prompts/agent.md   seed/seed.mjs   test/*.test.js   README.md
/docs           PROPOSAL.md, DEVPOST-*.md (Day 7)
```
How `shared` reaches each app (decided Day 1): `npm run deploy` in an app first runs
`scripts/sync-shared.mjs`, which copies `packages/shared/src` into `apps/<app>/src/shared`
(git-ignored). Plain local files mean the Forge bundler never has to resolve workspace
symlinks. Edit only `packages/shared/src`.

Seed scripts run from your laptop against the site's REST APIs with your API token
(`ATLASSIAN_EMAIL`, `ATLASSIAN_API_TOKEN`, `SITE`). They create the projects, issues, pages and
JSM requests, all synthetic. Trust history and dashboard history come from an app-side `seed`
resolver behind an admin-only button, because SQL is only reachable from inside the app.

## 5. Schedule risk and cut list (decide now, not on Day 6)

Three apps in 7 days is tight. Cut in this order if needed:
1. App 3 portal-UIM experiment (bonus only).
2. App 2 companion Bitbucket app (not planned anyway).
3. App 1 "Refresh, don't redo" publish step → draft-only.
4. App 3 Confluence export → CSV download.
5. App 2 LLM grader → rule-based checklist grader.

Buffer: your build plan ends 14 Dec; the deadline is 22 Dec. Keep 15–21 Dec for video retakes
and fixes from fresh-site installs.
