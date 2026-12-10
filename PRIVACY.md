# Privacy policy — Codegeist 2026 apps

Applies to the Forge apps **Already Done**, **Earned Autonomy** and **PII Shield**, built by
Antony Jenish Fernando for Atlassian Codegeist 2026. Last updated: 10 December 2026.

## Where data lives
All three apps are Atlassian Forge apps that qualify for **Runs on Atlassian**. They run on
Atlassian's infrastructure, store data only in Forge-hosted storage (Forge SQL and the Forge
key-value store) inside your Atlassian site's installation, and send no data to any server
run by the developer or any other third party. AI features use **Forge LLM**, which is hosted by
Atlassian.

## What each app stores

**Already Done**
- For each Jira issue or Confluence page it checks: the item's id and title, the ids, titles and
  links of up to three matching items, the match score and a one-line reason.
- The Atlassian account ID and display name of each match's author and their team name, so
  cards can say who did the work.
- Button feedback (Reuse, Ask author, Not the same): the Atlassian account ID of the person who
  clicked, the action and the estimated hours saved.
- An audit log of these actions (account ID, action, item id, time).

**Earned Autonomy:** agent attempts (plans, draft patches, grades), approve/decline decisions
with the reviewer's account ID, trust scores, and an audit log.

**PII Shield:** personal data found in service tickets is replaced with tokens. The original
values are kept only in Forge's encrypted secret storage, so the matching token can be restored
for people in a permitted group. Scan counts and an audit log of every unmask (who, when, why)
contain token names only, never the values.

## What the apps don't do
They don't sell data, track users across sites, use data for advertising, or copy content
outside your Atlassian site's Forge storage.

## Retention and deletion
Data stays in the app's Forge storage while the app is installed. Uninstalling an app removes
its Forge storage, following Atlassian's Forge data deletion process.

## Contact
Questions or deletion requests: jenfdo134@gmail.com
