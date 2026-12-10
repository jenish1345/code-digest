// Seeds App 2 (Earned Autonomy): a Jira project with issues of each task type, each with
// acceptance criteria and the code the agent needs (it can't read a repository), plus
// incident issues linked to a past migration so the trust engine has something to count.
// The PR history (merged / declined / reverted) is seeded INSIDE the app by the
// admin-only "Load demo history" button, because Forge SQL is only reachable from the app.
//
// Usage (from repo root):  npm run seed:earned-autonomy
import { runSeed } from '../../../scripts/lib/atlassian.mjs';

const PROJECT = { key: 'EA', name: 'Earned Autonomy Demo' };

const ISSUES = [
  {
    summary: 'Fix off-by-one in pagination helper',
    labels: ['ea:bug_fix'],
    issueType: ['Bug', 'Task'],
    description: `The last page of search results is never shown when the total is an exact multiple of the page size.

\`\`\`js
export function pageCount(total, size) {
  return Math.floor(total / size);
}
\`\`\`

## Acceptance criteria
- pageCount(50, 10) returns 5
- pageCount(51, 10) returns 6
- pageCount(0, 10) returns 0
- A unit test covers all three cases`,
  },
  {
    summary: 'Add aria-label to icon-only buttons in toolbar',
    labels: ['ea:ui'],
    issueType: ['Task', 'Story'],
    description: `Screen readers announce the toolbar buttons as "button" with no name.

\`\`\`jsx
<button onClick={onBold}><BoldIcon /></button>
<button onClick={onItalic}><ItalicIcon /></button>
\`\`\`

## Acceptance criteria
- Every icon-only button has an aria-label describing its action
- No visual change
- Existing snapshot tests updated`,
  },
  {
    summary: 'Migrate user_settings.theme from string to enum',
    labels: ['ea:migration'],
    issueType: ['Task', 'Story'],
    description: `The theme column accepts any string. Move it to an enum of light, dark and system.

\`\`\`sql
CREATE TABLE user_settings (user_id BIGINT PRIMARY KEY, theme VARCHAR(32));
\`\`\`

## Acceptance criteria
- Migration maps unknown values to system
- Migration is reversible
- Runs in under 1 minute for 1M rows (batched)`,
  },
  {
    summary: 'Document the retry policy for outbound webhooks',
    labels: ['ea:docs'],
    issueType: ['Task'],
    description: `Customers ask how often failed webhooks are retried. The code retries 5 times with exponential backoff starting at 30 seconds, then disables the endpoint after 24 hours of failures.

## Acceptance criteria
- New section in the developer docs explaining the schedule
- Includes a table of retry times
- Explains how to re-enable a disabled endpoint`,
  },
  {
    summary: 'Null pointer when invoice has no line items',
    labels: ['ea:bug_fix'],
    issueType: ['Bug', 'Task'],
    description: `Generating a PDF for an empty invoice crashes.

\`\`\`js
const subtotal = invoice.lines.reduce((s, l) => s + l.amount);
\`\`\`

## Acceptance criteria
- Empty invoices render with a subtotal of 0
- No crash when lines is undefined
- Regression test added`,
  },
];

// A past migration that went badly: gives the "migration" task type a revert + incident.
const PAST_MIGRATION = {
  summary: 'Migrate orders.status to new state machine (agent attempt)',
  labels: ['ea:migration', 'ea:history'],
  issueType: ['Task'],
  description: 'Historical attempt by the Earned Autonomy agent. Merged, then reverted after the incident below.',
};
const INCIDENTS = [
  {
    summary: 'INCIDENT: orders stuck in pending after status migration',
    labels: ['ea:incident'],
    issueType: ['Bug', 'Task'],
    description: 'Checkout created orders that never left pending for 40 minutes after the orders.status migration. Rolled back.',
  },
];

await runSeed('Earned Autonomy', async (c) => {
  const project = await c.ensureJiraProject(PROJECT);
  for (const issue of ISSUES) await c.ensureIssue(project, issue);
  const past = await c.ensureIssue(project, { ...PAST_MIGRATION, done: true });
  for (const inc of INCIDENTS) {
    const incident = await c.ensureIssue(project, { ...inc, done: true });
    await c.ensureLink(incident.key, past.key);
  }
  return [
    `Project ${PROJECT.key}: ${ISSUES.length} open issues (one per task type), 1 past migration, ${INCIDENTS.length} linked incident.`,
    'Next: open any EA issue → Agent autonomy panel → "Load demo history" (admin only).',
  ].join('\n');
});
