// Seeds App 1 (Already Done): a Confluence knowledge base of "past work" and a Jira project
// with finished issues, so new pages/issues have something to match against.
// All content is synthetic. "Last reviewed" lines let the app detect stale work, because
// the API can't backdate real page timestamps.
//
// Usage (from repo root):  npm run seed:already-done
import { runSeed } from '../../../scripts/lib/atlassian.mjs';

const SPACE = { key: 'ADKB', name: 'Already Done — Knowledge Base' };
const PROJECT = { key: 'ADW', name: 'Already Done — Work' };

const PAGES = [
  {
    title: 'Vendor onboarding checklist',
    markdown: `Owner team: Procurement Ops. Last reviewed: 2024-02-12.

## Purpose
A repeatable checklist for onboarding a new software vendor: security review, data processing agreement, finance setup and access provisioning.

## Steps
- Collect the vendor security questionnaire and SOC 2 report
- Sign the data processing agreement with Legal
- Create the supplier record in the finance system with payment terms net 30
- Provision SSO access through the identity team
- Book a 30-day check-in to confirm the vendor is used

## Time saved
Teams that used this checklist cut onboarding from three weeks to six working days.`,
  },
  {
    title: 'Q3 customer churn analysis',
    markdown: `Owner team: Customer Insights. Last reviewed: 2025-10-03.

## Question
Why did small-business customers churn more in Q3, and which signals predict it 60 days ahead?

## Findings
- Churned accounts had 40% fewer weekly active users in the 8 weeks before cancelling
- Accounts that never connected an integration churned at twice the rate
- Support tickets about billing were the strongest single predictor

## Method
Cohort analysis of 1,200 synthetic accounts plus a logistic regression on usage features.`,
  },
  {
    title: 'SSO rollout runbook',
    markdown: `Owner team: Identity & Access. Last reviewed: 2023-11-20.

## Scope
Moving internal tools from passwords to single sign-on with SAML, one department at a time.

## Runbook
- Inventory apps and owners in a tracker
- Enable SAML in a test tenant and verify attribute mapping
- Pilot with one team for a week, then roll out per department
- Disable password login after two weeks without incidents

## Lessons learned
Announce cut-over dates twice and keep a break-glass admin account.`,
  },
  {
    title: 'Pricing page A/B test results',
    markdown: `Owner team: Growth Marketing. Last reviewed: 2025-06-18.

## Test
Annual plan shown first versus monthly plan shown first on the pricing page, four weeks, 50/50 split.

## Result
- Annual-first increased annual plan take-up by 18%
- No significant change in total conversion
- Recommendation: keep annual-first and test a savings badge next`,
  },
  {
    title: 'New hire onboarding email sequence',
    markdown: `Owner team: People Experience. Last reviewed: 2024-08-30.

## Sequence
- Day -7: welcome email with first-week agenda and equipment checklist
- Day 1: buddy introduction and links to the handbook
- Day 7: survey on first-week experience
- Day 30: check-in with manager and goals template

## Results
First-week satisfaction rose from 3.6 to 4.4 out of 5 after the sequence launched.`,
  },
  {
    title: 'Customer data retention matrix',
    markdown: `Owner team: Privacy & Compliance. Last reviewed: 2023-05-09.

## What it is
A table of every customer data category, where it is stored, the legal basis, and how long it is kept before deletion.

## Rules
- Support tickets: delete 24 months after closure
- Billing records: keep 7 years for tax purposes
- Marketing consent logs: keep while consent is active plus 2 years

## Review cadence
Review yearly or when a new system stores customer data.`,
  },
  {
    title: 'Holiday support rota template',
    markdown: `Owner team: Customer Support. Last reviewed: 2025-12-01.

## How to use
Copy the template, add names per shift, and share two weeks before the holiday period.

## Rules
- Two agents per shift minimum, one senior
- On-call engineer named for every day
- Escalation path printed at the top of the rota`,
  },
  {
    title: 'Expense policy for contractors',
    markdown: `Owner team: Finance Operations. Last reviewed: 2024-04-15.

## Summary
Contractors can claim travel and equipment costs that are pre-approved in their statement of work.

## Rules
- Claims within 30 days with receipts
- Equipment over 500 USD needs manager approval first
- No reimbursement for meals unless travelling overnight`,
  },
];

const DONE_ISSUES = [
  { summary: 'Create vendor onboarding checklist for software suppliers', description: 'Build a reusable checklist covering security review, DPA, finance setup and SSO access. See the Vendor onboarding checklist page.' },
  { summary: 'Analyse Q3 small-business churn drivers', description: 'Find the leading indicators of churn for small-business customers and present findings to Customer Success.' },
  { summary: 'Roll out SSO to the Finance department', description: 'Pilot SAML single sign-on with Finance, then disable password login after two quiet weeks.' },
  { summary: 'Run annual-first pricing page experiment', description: 'A/B test the order of annual and monthly plans on the pricing page for four weeks.' },
  { summary: 'Automate new hire welcome emails', description: 'Set up the Day -7 to Day 30 onboarding email sequence in the HR system.' },
  { summary: 'Publish customer data retention schedule', description: 'Agree retention periods per data category with Legal and publish the matrix.' },
];

await runSeed('Already Done', async (c) => {
  console.log('Confluence:');
  const space = await c.ensureSpace(SPACE);
  for (const page of PAGES) await c.ensurePage(space, page);

  console.log('Jira:');
  const project = await c.ensureJiraProject(PROJECT);
  for (const issue of DONE_ISSUES) await c.ensureIssue(project, { ...issue, done: true, labels: ['seed'] });

  return [
    `Space ${SPACE.key}: ${PAGES.length} pages. Project ${PROJECT.key}: ${DONE_ISSUES.length} finished issues.`,
    'Demo: create a NEW issue in ADW such as "Onboard a new analytics vendor" — the panel should match the vendor checklist.',
  ].join('\n');
});
