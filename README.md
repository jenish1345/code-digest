# Codegeist 2026 — three Forge apps

| App | Category | Bonus target | Folder |
|---|---|---|---|
| Already Done | Apps for Business Teams | Teamwork Graph | `apps/already-done` |
| Earned Autonomy | Apps for Software Teams | Best Rovo Agent | `apps/earned-autonomy` |
| PII Shield | Apps for Specialized Industries | Best MCP App | `apps/pii-shield` |

Design and platform constraints: [`docs/PROPOSAL.md`](docs/PROPOSAL.md) · Privacy: [`PRIVACY.md`](PRIVACY.md) · **Install links: [`docs/INSTALL-LINKS.md`](docs/INSTALL-LINKS.md)**

## Where to find Already Done after installing (tested on a brand-new site)
- **Jira issue:** in the issue's **Apps** section, open **Already done? · Check prior work** (chevron on the right).
  On some layouts it is a panel you add from the issue's apps (hexagon) button.
- **Confluence page:** the **Already done?** item in the byline under the page title.
- **Rovo chat** (sites with Rovo): pick the **Already Done** agent → "Has anyone done this before?"
- A brand-new site has no Atlassian Teams, so cards say "by <person>" without a team until you create one.

## Submission material
- Devpost text, test steps and 3-minute video scripts: [`docs/devpost/`](docs/devpost/)
  ([Already Done](docs/devpost/already-done.md) · [PII Shield](docs/devpost/pii-shield.md) · [Earned Autonomy](docs/devpost/earned-autonomy.md))
- Final checklist: [`docs/devpost/CHECKLIST.md`](docs/devpost/CHECKLIST.md)
- Deploy everything from your own Terminal: `bash deploy.sh` (add `--fresh` to also install on the fresh test site)

## Layout

```
packages/shared/src   graph.js (Teamwork Graph client) · llm.js (Forge LLM, forced tool-call JSON)
                      db.js (Forge SQL migrations + audit log) · schema.js (JSON-schema checks)
apps/<app>/           manifest.yml · src/index.js · src/frontend/index.jsx · src/db/migrations.js
                      prompts/agent.md · seed/seed.mjs · assets/icon.svg
scripts/              sync-shared.mjs · validate-manifests.mjs · lib/atlassian.mjs (seed REST client)
```

`npm run deploy` inside an app copies `packages/shared/src` → `apps/<app>/src/shared` first.
Edit only the `packages/shared` original; the copies are git-ignored.

## Checks that need no Atlassian login

```bash
npm install                              # repo root
npm test                                 # shared helpers + seed scripts against a fake Atlassian API
node scripts/validate-manifests.mjs      # same validators as `forge lint`
```

## Day 1 — set up and prove the Teamwork Graph works

**1. Tools and login** (Node 22+)
```bash
npm install -g @forge/cli@latest
forge login                              # email + API token
```

**2. Demo site with Rovo** (free dev sites have no Rovo)
```bash
forge site provision
```
If it prints `Status: FAILED`, run it again: the site is often created anyway and the second run prints its URL.
You get one site per developer for 90 days. Note the URL for `.env`.

**3. Register and deploy App 1**
```bash
npm install                              # repo root
cd apps/already-done
npm install
forge register                           # name it "Already Done"; writes the real app id into manifest.yml
npm run deploy                           # syncs shared/, then deploys to development
forge install --demo-site --product jira
forge install --demo-site --product confluence
```
Install asks you to approve the Teamwork Graph scopes. That approval needs an org admin, which you are on your demo site.

**4. Seed demo data** (from the repo root)
```bash
cp .env.example .env                     # fill in SITE, ATLASSIAN_EMAIL, ATLASSIAN_API_TOKEN
npm run seed:already-done
npm run seed:earned-autonomy
npm run seed:pii-shield
```
Every seed can be re-run safely; existing items are skipped. If the JSM project can't be created
through the API on your site, create a service project with key `CLIN` (and `FINS`) in the UI and re-run.

**5. Run the Teamwork Graph check**
Open any `ADW` issue → **Already done?** panel → **Run Teamwork Graph check**.

You should see:
- a green box: *Graph says: Already Done is connected*
- *Forge SQL schema ready.*
- *Curated query fields found: N* followed by a list such as `atlassianTeamMembers(...)`

Send me that list. Day 2's queries are written against the exact curated fields your site exposes.

If something fails:
```bash
forge logs -e development --since 15m    # from apps/already-done
```
- Red `echo:` error mentioning scopes → run `forge install --upgrade --demo-site --product jira`, then approve the new scopes
- `introspection:` error only → fine for now; send me the message
- Panel missing → check that the issue is in a project on the demo site and that you installed for Jira

Apps 2 and 3 deploy the same way (register → deploy → install). Their panels show *Forge SQL schema ready.* for now.
