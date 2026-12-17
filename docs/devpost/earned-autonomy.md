# Earned Autonomy — Devpost submission

**Category:** Apps for Software Teams · **Bonus:** Best Agents – Rovo
**Install:** see [`docs/INSTALL-LINKS.md`](../INSTALL-LINKS.md) · **Code:** https://github.com/jenish1345/code-digest

## Tagline
A Rovo coding agent that earns its permissions: what it may do per task type follows its track record of merged,
declined and reverted changes, and the incidents they caused.

## Inspiration
Teams either don't let AI agents near code, or give them the same blanket access for a typo fix and a database
migration. Humans don't work that way: trust is earned per kind of work, and one incident costs a lot of it.

## What it does
- **Trust score per task type** (bug fix, UI, migration, docs):
  `(merged + 1) / (merged + declined + 2) − 0.15 × reverts − 0.25 × incidents`.
  The smoothing means one lucky merge can't earn fast-track.
- **Autonomy ladder:**
  - **L0** suggest only: patches are refused.
  - **L1** two reviewers.
  - **L2** one reviewer.
  - **L3** fast-track, when the grade is 80 or more.

  Policy caps apply (migrations never above L2), and an incident in the last 30 days holds a type at L1.
- **Incidents come from Jira:** issues labelled `ea:incident` that are linked to the change that caused them.
- **Autonomy panel** on every issue: the level, the reason (the record behind it), what's allowed and blocked,
  this issue's attempts, and **Approve / Decline / Mark reverted**. Each decision updates trust immediately
  ("Bug fix trust 80% → 82%").
- **Rovo agent** "Earned Autonomy Coder" plans the change, checks trust, drafts a patch + PR description at L1+ (posted
  on the issue), grades itself against the issue's acceptance criteria with Forge LLM, and routes it to the right
  number of reviewers, or refuses and explains at L0.
- **Full audit log** of every agent action and human decision (project page).

## How we built it (Rovo bonus)
- `rovo:agent` with a **reusable `rovo:skill`** (`trust-gate`: "check trust before acting, escalate when blocked").
- Four **reusable actions** any agent on the site can use: `get-trust-score`, `draft-change`, `grade-change`, `request-human-review`.
- **Enforcement lives in the actions, not the prompt:** `draft-change` stores no patch at L0 whatever the agent asks,
  and `request-human-review` sets the reviewer count from the level and grade.
- **Forge LLM** grades each criterion pass/fail with reasons (forced tool-call JSON, temperature 0); a keyword grader is the fallback.
- **Forge SQL:** attempts, outcomes, trust scores, audit. **UI Kit:** `jira:issuePanel`, `jira:issueContext`, `jira:projectPage`.

## Honest limits
A Forge app can't hold both Jira and Bitbucket permissions, so the agent drafts a **patch + PR description** on the issue
instead of opening a PR, and it plans from the issue text and code in it (it can't read the repository). Humans apply
the patch and record the outcome with Approve / Decline / Mark reverted.

## Test steps for judges (about 5 minutes)
1. Needs a site with **Rovo** enabled (steps 4 and 6). Install with the link in `docs/INSTALL-LINKS.md` (Jira).
2. Seed: `cp .env.example .env`, fill it in, then `npm run seed:earned-autonomy`.
   Get the seed scripts first: `git clone https://github.com/jenish1345/code-digest && cd code-digest` (needs Node 20+; no `npm install`).
   In `.env` set SITE to your site URL, your Atlassian email, and a classic API token ("Create API token", not "with scopes").
   This creates project **EA** with one issue per task type
   (each with acceptance criteria), a past migration, and an incident linked to it.
3. Open **EA-1** → **Agent autonomy** → **Load demo history**. Docs land on L3, bug fix on L2, UI on L1, and migration
   on L0 (a revert plus the linked incident).
4. EA-1 (bug fix, L2): Rovo chat → **Earned Autonomy Coder** → "Plan and draft a fix for this issue". It checks trust,
   drafts a patch (posted as a comment), grades it against the 4 acceptance criteria, and requests 1 reviewer.
5. Reload the issue; in the panel click **Approve (merged)** → trust rises, and the audit records the decision.
6. EA-3 (migration, L0): ask the agent the same. It refuses to draft a patch, explains why (revert + incident), and posts a plan only.
7. Project page **Agent audit log** shows every action and the level changes.

## 3-minute video script
| Time | Show | Say |
|---|---|---|
| 0:00 | Panel on EA-1: L2 · One reviewer, record | "This agent has to earn its permissions, per kind of task." |
| 0:20 | Other types: docs L3, UI L1, migration L0 (incident) | "It's trusted with docs, watched on UI, and blocked on migrations after an incident." |
| 0:40 | Rovo chat on EA-1: plan → trust check → patch → grade 100 → 1 reviewer | "It checks its own trust first, drafts, grades itself against the acceptance criteria, and asks for exactly one reviewer." |
| 1:30 | Approve → trust 80% → 82% | "A human approves; trust updates instantly." |
| 1:50 | EA-3 migration: refused, plan only | "On a migration it refuses to write code and explains why." |
| 2:20 | Mark a fast-tracked change reverted → level drops | "One revert costs it fast-track." |
| 2:40 | Audit log + architecture | "Every action is audited. The rules live in Forge actions, so no prompt can talk its way past them." |
