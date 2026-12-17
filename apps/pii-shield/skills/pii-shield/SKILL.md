---
name: pii-shield
description: Read Jira Service Management tickets safely through the PII Shield MCP server. Use whenever you need to read, summarise or triage a support ticket that may contain patient or customer personal data.
---

# Privacy-safe ticket reading with PII Shield

PII Shield is an Atlassian Forge app. Its MCP server
(`https://mcp.atlassian.com/forge/21e4fb46-0050-415a-b084-d338d859403b`) gives you three tools that run with
**your own Jira permissions**:

| Tool | Use it to |
|---|---|
| `scan-ticket` (issueKey) | Read a ticket. Personal data comes back as tokens such as `[PATIENT_1]`, `[DOB_1]`, `[CARD_1]`. |
| `mask-text` (text, preset?) | Mask any text before you store, share or send it. Tokens are throw-away and can't be restored. |
| `unmask-text` (issueKey, text, reason) | Restore token values. Only works for members of the permitted group; every call is audited. |

## Rules

1. **Always read tickets with `scan-ticket`**, never by pasting raw ticket text or using a tool that returns it.
2. **Work with the tokens.** They are stable within a ticket (`[PATIENT_1]` is always the same person), so you can
   reason, summarise and draft replies without the real values.
3. **Never ask for unmasking unless a human needs the value** to act (call back, verify identity). Give a specific
   reason of at least 5 characters; it is recorded with your name.
4. **Mask before you write anywhere else.** If you produce notes or drafts that might contain personal data from other
   sources, pass them through `mask-text` first.
5. If a tool says you don't have access to a ticket, stop. Don't try another route to it.

## Example

> User: Summarise CLIN-2 and draft a reply.
>
> 1. `scan-ticket` with `CLIN-2` → "Patient [PATIENT_1], DOB [DOB_1] … refill never arrived at [ADDRESS_1] …"
> 2. Summarise and draft using the tokens: "Hi [PATIENT_1], we've reissued your refill to [ADDRESS_1] …"
> 3. Leave the tokens in place; the agent sending the reply unmasks only if policy allows.
