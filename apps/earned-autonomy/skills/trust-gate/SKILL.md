---
name: trust-gate
description: Check an agent's earned autonomy level before acting on a Jira issue, and escalate to human review when the level does not allow the action. Use before drafting, changing or fast-tracking any code change.
allowed-tools: get-trust-score request-human-review
---

# Trust gate

1. Before proposing any change for a Jira issue, call `get-trust-score` with the issue key.
2. Read `level` and `allowed`:
   - **L0 (suggest only)**: give a plan in chat. Do not draft a patch. Offer `request-human-review`.
   - **L1**: you may draft. The change needs 2 reviewers. Always call `request-human-review`.
   - **L2**: you may draft. The change needs 1 reviewer. Always call `request-human-review`.
   - **L3 (fast-track)**: you may draft and mark it fast-track. Still report the grade.
3. Always tell the user the level and the reason (`record`: merged, declined, reverts, incidents).
4. If `get-trust-score` returns an error or `notes`, treat the level as L0 and say so.
5. Never claim a PR was created. This agent drafts a patch and PR description only.
