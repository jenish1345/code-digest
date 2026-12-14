# Submission checklist (deadline: Dec 22, 12:00 PM PT = Dec 23, 1:30 AM IST)

## For each of the three Devpost submissions
- [ ] App deployed to **production** (`bash deploy.sh`)
- [ ] **Sharing with anyone** turned on in the developer console (Distribution): company *Antony Jenish Fernando*,
      support *jenfdo134@gmail.com*, privacy https://github.com/jenish1345/code-digest/blob/main/PRIVACY.md, personal data: No
- [ ] Installation link generated **after the last production deploy**, and pasted into `docs/INSTALL-LINKS.md` and Devpost
- [ ] Fresh-site test: install from the link on `jenish-cg-fresh.atlassian.net`, seed, follow the test steps
- [ ] Demo video **under 5 minutes** (script in each `docs/devpost/*.md`), public on YouTube, **no copyrighted music**
- [ ] Devpost text: paste from `docs/devpost/<app>.md` (What it does / How we built it / Challenges / What's next)
- [ ] "How it uses Forge / Teamwork Graph / Rovo / MCP" section filled from the same file
- [ ] Code repo link: https://github.com/jenish1345/code-digest
- [ ] Category chosen correctly:
  - Already Done → Business Teams
  - Earned Autonomy → Software Teams
  - PII Shield → Specialized Industries
- [ ] Bonus prize ticked:
  - Already Done → Teamwork Graph
  - Earned Autonomy → Rovo Agent
  - PII Shield → MCP

## Marketplace (optional bonus, likely not reachable by Dec 22)
- Needs a Marketplace partner account (approval takes days), a listing (icon, screenshots, highlights, docs URL) and a
  security self-assessment. A licensed or listed app **can't** be shared via installation link, so only do this with a
  copy of the app *after* judging links are set.

## After the hackathon
- Revoke the Atlassian API token in `.env` (id.atlassian.com → Security → API tokens).
