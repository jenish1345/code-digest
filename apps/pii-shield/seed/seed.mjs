// Seeds App 3 (PII Shield): a healthcare and a finance service project with requests full
// of SYNTHETIC personal data, plus the "pii-shield-unmask" group containing you.
//
// All identifiers are fake or reserved for testing:
//  - phone numbers in the 555-01xx and UK 07700 900xxx drama ranges
//  - @example.com / @example.org email addresses
//  - published test card numbers (4111 1111 1111 1111, 5555 5555 5555 4444)
//  - the standard example IBANs used in documentation
//  - SSNs in the 987-65-432x range reserved for advertising
//
// Run it AFTER installing PII Shield to watch requests get masked as they arrive,
// or before, then use "Scan now" in the panel.
//
// Usage (from repo root):  npm run seed:pii-shield
import { runSeed } from '../../../scripts/lib/atlassian.mjs';

// Template keys differ between site editions; the client tries each in turn.
const JSM_TEMPLATES = [
  'com.atlassian.servicedesk:simplified-general-service-desk-it',
  'com.atlassian.servicedesk:simplified-general-service-desk',
  'com.atlassian.servicedesk:simplified-it-service-management',
  'com.atlassian.servicedesk:simplified-internal-service-desk',
  'com.atlassian.servicedesk:simplified-external-service-desk',
];

const DESKS = [
  {
    key: 'CLIN',
    name: 'Clinic Patient Support',
    requests: [
      {
        summary: 'Reschedule cardiology follow-up',
        description:
          'Hi, this is Marisol Okafor-Lind (DOB 14/03/1987, MRN 00482913). I need to move my cardiology follow-up next Tuesday. You can reach me on (555) 555-0142 or marisol.okafor@example.com. My address is 42 Larkspur Lane, Springfield, IL 62704.',
      },
      {
        summary: 'Prescription refill not received',
        description:
          'Patient Tobias Wren, date of birth 1979-11-02, medical record number MRN-77120458, says his refill for lisinopril never arrived at 9 Old Mill Road, Dunmore. Insurance member ID HPX-5521-0098. Call back on +1 555 0188.',
      },
      {
        summary: 'Request copy of lab results',
        description:
          'Please send my lab results from 2 Dec to anika.voss@example.org. Name: Anika Voss, DOB 30/07/1992, patient ID MRN 00519377.',
      },
      {
        summary: 'Billing question about telehealth visit',
        description:
          'Rafael Duarte-Quinn (MRN 00611208) was charged twice for a telehealth visit. He paid with card 4111 1111 1111 1111. Phone 07700 900123.',
      },
    ],
  },
  {
    key: 'FINS',
    name: 'Bank Customer Support',
    requests: [
      {
        summary: 'Dispute card transaction',
        description:
          'Customer Helena Marsh disputes a 249.00 charge on card 5555 5555 5555 4444. Email helena.marsh@example.com, phone (555) 555-0117. SSN on file 987-65-4321.',
      },
      {
        summary: 'Update payout IBAN',
        description:
          'Please change the payout account for Jonas Feld to IBAN DE89 3704 0044 0532 0130 00 (was GB82 WEST 1234 5698 7654 32). Address 17 Kestrel Court, Leeds LS1 4AB.',
      },
      {
        summary: 'Locked out of online banking',
        description:
          'Priyanka Sethi-Moreau, DOB 1990-05-21, account number 12345678 sort code 12-34-56, cannot log in. Reach her at priyanka.sm@example.org.',
      },
      {
        summary: 'Loan application status',
        description:
          'Applicant Dmitri Halvorsen (SSN 987-65-4325) asks for an update on his loan. Phone +44 7700 900456, address 5 Quarry Lane, Bristol BS1 5TR.',
      },
    ],
  },
];

const GROUP = 'pii-shield-unmask';

await runSeed('PII Shield', async (c) => {
  let count = 0;
  for (const d of DESKS) {
    console.log(`${d.key}:`);
    const project = await c.ensureJiraProject({ key: d.key, name: d.name, type: 'service_desk', templates: JSM_TEMPLATES });
    let desk = null;
    try {
      desk = await c.serviceDeskFor(d.key);
    } catch {
      // Some new sites create the project but never finish setting up its service space.
      // PII Shield only needs a service-type project, so fall back to plain Jira issues.
      console.log('  service space not ready; creating the tickets as plain Jira issues');
    }
    if (desk) console.log(`  using request type "${desk.requestTypeName}"`);
    for (const r of d.requests) {
      if (desk) await c.ensureRequest(d.key, desk, r);
      else await c.ensureIssue(project, { summary: r.summary, description: r.description });
      count++;
    }
  }
  console.log('Permissions:');
  await c.ensureGroupWithMe(GROUP);
  return [
    `${count} requests across CLIN (healthcare preset) and FINS (finance preset).`,
    `Group "${GROUP}" created with you in it: members can unmask, everyone else sees tokens.`,
  ].join('\n');
});
