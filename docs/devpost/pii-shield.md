# PII Shield — Devpost submission

**Category:** Apps for Specialized Industries (healthcare + finance) · **Bonus:** Best app with Atlassian MCP
**Install:** see [`docs/INSTALL-LINKS.md`](../INSTALL-LINKS.md) · **Code:** https://github.com/jenish1345/code-digest

## Tagline
Lets hospitals and banks use AI on service tickets: every AI that reads a ticket through PII Shield sees tokens like
`[PATIENT_1]`, never the patient.

## Inspiration
Clinic and bank service desks are full of names, dates of birth, record numbers, card numbers and IBANs. Teams want
AI triage, summaries and agents, but can't send that data to them. Redacting by hand doesn't scale.

## What it does
- **Within seconds of a JSM request being created, updated or commented on**, PII Shield replaces personal data
  with stable tokens: `[PATIENT_1]`, `[DOB_1]`, `[MRN_1]`, `[PHONE_1]`, `[CARD_1]`, `[IBAN_1]`, `[SSN_1]`…
  The same value always gets the same token within a ticket, so AI can still reason ("[PATIENT_1] called twice").
- **Two presets:**
  - **Healthcare** (HIPAA-style): patient names, DOB, MRN, insurance/member IDs, phones, emails, addresses.
  - **Finance** (PCI/banking): customer names, card numbers (Luhn-checked), IBANs (mod-97-checked), SSNs, account numbers, sort codes.
- **Encrypted vault:** real values are kept only in Forge's encrypted secret storage. SQL tables and logs hold token names and counts, never values.
- **Restore for the right people:** members of a permitted group (default `pii-shield-unmask`) can reveal values in
  the ticket panel after giving a reason. The values are shown to them only, never written back to the ticket.
  Everyone else sees tokens.
- **MCP + Rovo:** `mask_text`, `unmask_text` and `scan_ticket` are exposed as **rovo:mcp tools** and Rovo actions.
  Any agent, including external AI clients over MCP, gets a tokenized view, and unmasking follows the same group
  rule and audit log.
- **Compliance:** a panel on every ticket (what was found, unmask history), an admin page (presets per project,
  permitted group, bulk "Scan all tickets", AI-pass toggle), and a full unmask audit log (who, when, why, allowed or
  denied) that can be exported to Confluence in one click.

## How we built it
| Need | Forge feature |
|---|---|
| React to requests | `trigger` on `avi:jira:created/updated/commented:issue` with `ignoreSelf` (no loops) |
| Detect structured identifiers | Regex + checksums (Luhn, IBAN mod-97) run first, so identifiers in the supported formats are tokens before any LLM sees the text |
| Find names and addresses regexes miss | **Forge LLM** (Claude Haiku), sent only the already-tokenized text |
| Vault | **Forge KVS** `setSecret` (encrypted) + HMAC reverse index with a per-install secret salt |
| Audit + scans | **Forge SQL** (token names and counts only) |
| AI access | **`rovo:mcp`** (3 tools) + `action` + `rovo:agent` "Privacy-safe Triage" |
| Bulk scans | **Forge queue** consumer, one job per ticket |
| UI | `jira:issuePanel`, `jira:issueContext`, `jira:adminPage`; Confluence export of the audit log |

**MCP (bonus):** a ready-made skill for external agents, [`apps/pii-shield/skills/pii-shield/SKILL.md`](../../apps/pii-shield/skills/pii-shield/SKILL.md), teaches Claude or Cursor to read tickets only through `scan-ticket`.
 the same three functions are both Rovo actions and MCP tools, so a Claude/ChatGPT/Cursor user connected
to `https://mcp.atlassian.com/forge/<appId>` can call `scan_ticket CLIN-1` and gets the tokenized ticket. Calling
`unmask_text` checks the caller's group membership and logs the attempt with channel `mcp`. External MCP access
doesn't need Rovo on the site; a site admin enables the app's MCP tools once.

## Honest limits (we say this up front)
- Forge sees a ticket after Jira saves it, so masking happens within seconds, not before saving. The original text
  stays in the issue history, and notification emails may already have gone out. The claim is precise: **every AI that
  reads tickets through PII Shield only sees tokens.** Atlassian's own data classification should cover native features.
- The optional AI pass sends text to Forge LLM, which is hosted by Atlassian, after the regex pass. An identifier in an
  unusual format the regexes miss can still reach that pass (where it is usually caught and tokenized).
- Covered fields: summary, description and the latest 20 comments of service-project tickets. Custom fields,
  attachments and older comments are not masked yet. Text split across formatting (half bold) may be missed.
- Native Jira and Rovo features read the stored ticket and its history directly; the guarantee is for AI that goes
  through PII Shield (its Rovo agent and MCP tools), which also run with the caller's own Jira permissions.
- Customers see tokens in the portal for their own masked requests.

## Test steps for judges (about 5 minutes)
1. Needs Jira **with Jira Service Management**, and you must be a site admin (the seed creates a group). Steps 8–9 need Rovo / MCP.
   Install with the link in `docs/INSTALL-LINKS.md` (Jira; add Confluence for the audit export).
2. Seed from a terminal: `cp .env.example .env`, fill it in, then `npm run seed:pii-shield`.
   Get the seed scripts first: `git clone https://github.com/jenish1345/code-digest && cd code-digest` (needs Node 20+; no `npm install`).
   In `.env` set SITE to your site URL, your Atlassian email, and a classic API token ("Create API token", not "with scopes").
   This creates service projects **CLIN** (clinic) and
   **FINS** (bank) with 8 requests of synthetic personal data, and the group `pii-shield-unmask` with you in it.
   If your site can't create service projects through the API, create CLIN and FINS in the UI and re-run.
3. Jira **Settings (gear) → Apps** → left sidebar **PII Shield — settings & audit** → **Scan all tickets** for CLIN and FINS
   (only needed for requests created before install; new ones are masked automatically).
4. Open **CLIN-1**: the description now reads *"this is [PATIENT_1] (DOB [DOB_1], MRN [MRN_1]) … [PHONE_1] or [EMAIL_1] … [ADDRESS_1]"*.
5. Create a new CLIN request with a name, phone and email. Within seconds it's tokenized.
6. **PII Shield** panel → type a reason → **Reveal for me (audited)**: you see the values; the history shows your reason.
   Remove yourself from `pii-shield-unmask` and reload: the panel now says only members can reveal. A denied attempt through
   Rovo or MCP `unmask-text` is refused and logged; see the unmask audit log on the admin page.
7. Admin page → **Export audit to Confluence** with a space key (any space you have, e.g. `ADKB`) → a page with every unmask event.
8. Rovo chat → **Privacy-safe Triage** → "Summarise CLIN-2 safely". The summary uses tokens only.
9. MCP: admin.atlassian.com → Apps → Sites → *your site* → Connected apps → PII Shield → enable its tools. Connect an MCP
   client to `https://mcp.atlassian.com/forge/21e4fb46-0050-415a-b084-d338d859403b` and call **scan-ticket** with `CLIN-1`.
   Tools run with your own Jira permissions: a ticket you can't open is refused.

## 3-minute video script
| Time | Show | Say |
|---|---|---|
| 0:00 | CLIN-1 before: full name, DOB, MRN, phone, address | "This is a real-looking clinic ticket. You can't send this to an AI." |
| 0:15 | Create a new request; seconds later it shows tokens | "PII Shield tokenizes it within seconds: patient, DOB, MRN, phone, email, address." |
| 0:40 | FINS ticket: card, IBAN, SSN tokens | "The finance preset checks card numbers and IBANs with real checksums." |
| 1:00 | Panel: reveal with reason → values; history | "People in the permitted group can reveal values with a reason. Everyone else sees tokens." |
| 1:25 | Rovo agent summary using tokens | "The Privacy-safe Triage agent only ever sees tokens, and still understands the ticket." |
| 1:50 | MCP client calling scan_ticket, then unmask denied | "The same tools are MCP tools, so external AI clients become privacy-safe too, with the same rules and audit." |
| 2:25 | Admin: presets, bulk scan, audit export to Confluence | "Compliance teams get presets, bulk scans and an exportable audit log." |
| 2:50 | Architecture | "Regex and checksums first, Forge LLM only on tokenized text, encrypted Forge storage. No data leaves Atlassian." |
