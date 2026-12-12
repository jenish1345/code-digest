// "Refresh, don't redo": when matched work is stale, draft ONLY what changed instead of
// rewriting it, publish that as a child page of the original, and credit + notify the author.
// Pure helpers (prompt, schema, rendering) so they are unit-tested without Forge.

import { clip } from './text.js';

export const REFRESH_SCHEMA = {
  type: 'object',
  required: ['summary', 'stillValid', 'changes'],
  properties: {
    summary: { type: 'string', maxLength: 400 },
    stillValid: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 200 } },
    changes: {
      type: 'array',
      minItems: 1,
      maxItems: 6,
      items: {
        type: 'object',
        required: ['heading', 'points'],
        properties: {
          heading: { type: 'string', maxLength: 80 },
          points: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', maxLength: 240 } },
        },
      },
    },
  },
};

export const REFRESH_SYSTEM = `You update existing company documentation instead of rewriting it.
You get an ORIGINAL page (possibly out of date), the NEW work someone is starting, and optionally what changed.
Write a short "refresh" that someone can publish next to the original:
- summary: 1-2 sentences on how the original applies to the new work.
- stillValid: the parts of the original that can be reused unchanged (short phrases, max 6).
- changes: ONLY what must be added or changed for the new work, grouped under short headings, as concrete points.
Do not repeat what the original already says. Do not invent facts, names, dates or numbers that are in neither input;
if something needs checking, phrase it as a question or a "Confirm ..." point.`;

export function buildRefreshPrompt({ original, source, whatChanged, staleSince }) {
  return [
    `ORIGINAL PAGE: ${original.title}${staleSince ? ` (last reviewed ${staleSince})` : ''}`,
    clip(original.text, 3500),
    '',
    `NEW WORK: ${source.title}`,
    clip(source.text, 1200) || '(no details)',
    '',
    `WHAT CHANGED (from the user): ${clip(whatChanged, 800) || '(not given, infer from the new work)'}`,
  ].join('\n');
}

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Confluence storage format for the child page. */
export function refreshStorage({ draft, original, author, team, refreshedBy, sourceTitle, sourceUrl, date }) {
  const credit = author ? ` by <strong>${esc(author)}</strong>${team ? ` (${esc(team)})` : ''}` : '';
  const from = sourceUrl ? `<a href="${esc(sourceUrl)}">${esc(sourceTitle)}</a>` : esc(sourceTitle);
  const parts = [
    `<ac:structured-macro ac:name="info"><ac:rich-text-body><p>This page refreshes <a href="${esc(original.url)}">${esc(original.title)}</a>${credit}` +
      ` instead of redoing it. Refreshed on ${esc(date)} for ${from}${refreshedBy ? ` by ${esc(refreshedBy)}` : ''} with Already Done.</p></ac:rich-text-body></ac:structured-macro>`,
    `<p>${esc(draft.summary)}</p>`,
  ];
  if (draft.stillValid?.length) {
    parts.push('<h2>Still valid, reuse as-is</h2>', `<ul>${draft.stillValid.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`);
  }
  parts.push('<h2>What changed</h2>');
  for (const c of draft.changes) {
    parts.push(`<h3>${esc(c.heading)}</h3>`, `<ul>${c.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`);
  }
  return parts.join('');
}

/** Footer comment on the ORIGINAL page that credits and @mentions its author. */
export function creditCommentStorage({ authorAccountId, newPageUrl, newPageTitle, sourceTitle }) {
  const mention = authorAccountId ? `<ac:link><ri:user ri:account-id="${esc(authorAccountId)}" /></ac:link> ` : '';
  return (
    `<p>${mention}your page was reused instead of redone: <a href="${esc(newPageUrl)}">${esc(newPageTitle)}</a> ` +
    `adds only what changed for "${esc(clip(sourceTitle, 120))}". Thank you!</p><p><em>Sent with Already Done.</em></p>`
  );
}

/** Plain lines for the UI preview and for Rovo chat. */
export function refreshPreview(draft) {
  const lines = [draft.summary];
  if (draft.stillValid?.length) lines.push('', 'Still valid:', ...draft.stillValid.map((s) => `• ${s}`));
  lines.push('', 'What changed:');
  for (const c of draft.changes) lines.push(`${c.heading}:`, ...c.points.map((p) => `• ${p}`));
  return lines.join('\n');
}

export const refreshTitle = (originalTitle, date) => clip(`${originalTitle} (refresh ${date})`, 250);
