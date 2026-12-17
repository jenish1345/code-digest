// Masking pipeline for plain text and Jira ADF documents:
//   1. regex + checksum detectors (structured identifiers never reach the LLM)
//   2. optional Forge LLM pass over the ALREADY-MASKED text for names/addresses regex missed
// `tokenFor(type, value)` comes from the vault (per ticket) or localTokens() (ad hoc).

import { RESIDUE_SCHEMA, RESIDUE_SYSTEM, applyTokens, countByType, detect, residueType, spansFromSubstrings } from './detect.js';

export async function residueFindings({ llm, text, preset }) {
  if (!llm || !/[A-Za-z]{3,}/.test(text)) return { findings: [], used: false };
  const { value } = await llm.structured({
    tier: 'fast',
    system: RESIDUE_SYSTEM,
    user: String(text).slice(0, 6000),
    toolName: 'report_personal_data',
    toolDescription: 'Report remaining personal data as exact substrings.',
    schema: RESIDUE_SCHEMA,
    maxTokens: 600,
    temperature: 0,
  });
  return { findings: value.findings.map((f) => ({ text: f.text, type: residueType(f.type, preset) })), used: true };
}

/** Plain text → { text, used:[{token,type}], counts, llmUsed, notes } */
export async function maskText({ text, preset, tokenFor, llm }) {
  const notes = [];
  const first = await applyTokens(String(text ?? ''), detect(text, preset), tokenFor);
  let out = first.text;
  let used = first.used;
  let llmUsed = false;
  if (llm) {
    try {
      const res = await residueFindings({ llm, text: out, preset });
      llmUsed = res.used;
      const second = await applyTokens(out, spansFromSubstrings(out, res.findings), tokenFor);
      out = second.text;
      used = [...used, ...second.used];
    } catch (e) {
      notes.push(`AI pass unavailable (${e.message.slice(0, 100)}); regex detectors only.`);
    }
  }
  return { text: out, used, counts: countByType(used), llmUsed, notes };
}

function textNodes(node, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (node.type === 'text' && typeof node.text === 'string') acc.push(node);
  for (const c of node.content ?? []) textNodes(c, acc);
  return acc;
}

/**
 * Links can leak what the visible text hides (mailto:, tel:, URLs with ids). Drop any link mark
 * whose href contains personal data, and turn such smart-links (inlineCard) into masked text.
 */
// decodeURIComponent throws on a stray '%' (e.g. "?q=50%off"); never let that stop masking.
function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

async function scrubLinks(node, preset, tokenFor, used) {
  if (!node || typeof node !== 'object') return;
  for (const [i, c] of (node.content ?? []).entries()) {
    const cardUrl = c.type === 'inlineCard' && c.attrs?.url ? safeDecode(c.attrs.url) : null;
    if (cardUrl && detect(cardUrl, preset).length) {
      // Tokenize the decoded URL, so %-encoded values (jane%40x.com) are caught too.
      const r = await applyTokens(cardUrl, detect(cardUrl, preset), tokenFor);
      used.push(...r.used);
      node.content[i] = { type: 'text', text: r.text };
      continue;
    }
    if (c.marks) {
      const before = c.marks.length;
      c.marks = c.marks.filter((m) => !(m.type === 'link' && detect(safeDecode(m.attrs?.href ?? ''), preset).length));
      if (c.marks.length !== before) c.linkScrubbed = true;
    }
    await scrubLinks(c, preset, tokenFor, used);
  }
}

function stripFlags(node) {
  if (!node || typeof node !== 'object') return node;
  delete node.linkScrubbed;
  (node.content ?? []).forEach(stripFlags);
  return node;
}

/** Jira ADF document → masked copy. Each text node is masked in place; one LLM pass over all of them. */
export async function maskAdf({ doc, preset, tokenFor, llm }) {
  if (!doc) return { doc, used: [], counts: {}, llmUsed: false, notes: [], changed: false };
  const copy = JSON.parse(JSON.stringify(doc));
  let used = [];
  await scrubLinks(copy, preset, tokenFor, used);
  const scrubbed = JSON.stringify(copy).includes('"linkScrubbed":true');
  stripFlags(copy);
  const nodes = textNodes(copy);
  for (const n of nodes) {
    const r = await applyTokens(n.text, detect(n.text, preset), tokenFor);
    n.text = r.text;
    used = used.concat(r.used);
  }
  const notes = [];
  let llmUsed = false;
  if (llm && nodes.length) {
    try {
      const res = await residueFindings({ llm, text: nodes.map((n) => n.text).join('\n'), preset });
      llmUsed = res.used;
      for (const n of nodes) {
        const r = await applyTokens(n.text, spansFromSubstrings(n.text, res.findings), tokenFor);
        n.text = r.text;
        used = used.concat(r.used);
      }
    } catch (e) {
      notes.push(`AI pass unavailable (${e.message.slice(0, 100)}); regex detectors only.`);
    }
  }
  return { doc: copy, used, counts: countByType(used), llmUsed, notes, changed: used.length > 0 || scrubbed };
}

export function adfText(doc) {
  return textNodes(doc)
    .map((n) => n.text)
    .join(' ');
}

export function mergeCounts(...counts) {
  const out = {};
  for (const c of counts) for (const [k, v] of Object.entries(c ?? {})) out[k] = (out[k] ?? 0) + v;
  return out;
}
