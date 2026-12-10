// Forge LLM judges each candidate against the new work: same goal / partial / related /
// unrelated, a 0-100 "how much is already done" score, and a one-line reason.
// One batched call for all candidates keeps latency inside the 25 s resolver limit.
// If the LLM is unavailable, we fall back to keyword overlap and say so.

import { clip, sharedKeywords } from './text.js';

export const VERDICTS = ['same_goal', 'partial', 'related', 'unrelated'];

export const SCORE_SCHEMA = {
  type: 'object',
  required: ['matches'],
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'verdict', 'score', 'reason'],
        properties: {
          id: { type: 'string' },
          verdict: { type: 'string', enum: VERDICTS },
          score: { type: 'integer', minimum: 0, maximum: 100 },
          reason: { type: 'string', maxLength: 240 },
        },
      },
    },
  },
};

const SYSTEM = `You help people avoid redoing work that already exists in their company.
You get a NEW piece of work and a numbered list of EXISTING items (Jira issues and Confluence pages).
For EVERY existing item decide:
- verdict: "same_goal" (it already achieves what the new work wants), "partial" (covers a real part of it, reusable),
  "related" (same topic, useful context, not reusable as-is) or "unrelated".
- score: 0-100, how much of the NEW work is already done by this item. same_goal is usually 80-100, partial 50-79,
  related 20-49, unrelated below 20.
- reason: ONE short sentence (max 20 words) naming the concrete thing that can be reused. No filler.
Judge by goal and outcome, not by shared words. Different departments or a different system means it is not the same goal.
Return every item exactly once, using its id.`;

export function buildPrompt(source, candidates) {
  const items = candidates
    .map(
      (c) =>
        `id: ${c.ref}\ntype: ${c.type === 'page' ? 'Confluence page' : `Jira issue (${c.done ? 'done' : 'open'})`}\ntitle: ${c.title}\ncontent: ${clip(c.excerpt, 700)}`,
    )
    .join('\n---\n');
  return `NEW WORK\ntitle: ${source.title}\ndetails: ${clip(source.text, 900) || '(none)'}\n\nEXISTING ITEMS\n${items}`;
}

export function fallbackScores(source, candidates) {
  return candidates.map((c) => {
    const shared = sharedKeywords(source.title, source.text, `${c.title} ${c.text}`);
    const score = Math.round(c.lexical * 100);
    return {
      ref: c.ref,
      verdict: score >= 70 ? 'partial' : score >= 30 ? 'related' : 'unrelated',
      score,
      reason: shared.length ? `Shares the key terms: ${shared.join(', ')}.` : 'Similar wording.',
    };
  });
}

/**
 * @returns {{ scored: Array<candidate & {verdict, score, reason}>, notes: string[], usedLlm: boolean }}
 */
export async function scoreCandidates({ llm, source, candidates }) {
  const withRefs = candidates.map((c, i) => ({ ...c, ref: `c${i + 1}` }));
  const notes = [];
  let results;
  let usedLlm = false;
  if (llm && withRefs.length) {
    try {
      const { value } = await llm.structured({
        tier: 'fast',
        system: SYSTEM,
        user: buildPrompt(source, withRefs),
        toolName: 'record_matches',
        toolDescription: 'Record the verdict, score and reason for every existing item.',
        schema: SCORE_SCHEMA,
        maxTokens: 1200,
        temperature: 0, // same input → same verdict, so cards don't flip between refreshes
      });
      results = value.matches.map((m) => ({ ...m, ref: m.id }));
      usedLlm = true;
    } catch (e) {
      notes.push(`AI scoring unavailable (${e.message.slice(0, 120)}); showing keyword matches instead.`);
    }
  }
  results ??= fallbackScores(source, withRefs);
  const byRef = new Map(results.map((r) => [r.ref, r]));
  const scored = withRefs
    .map((c) => {
      const r = byRef.get(c.ref);
      return r ? { ...c, verdict: r.verdict, score: r.score, reason: clip(r.reason, 240) } : null;
    })
    .filter(Boolean);
  return { scored, notes, usedLlm };
}

/** Keep the best `max` matches above the threshold, skipping anything the user rejected. */
export function pickTop(scored, { minScore = 50, max = 3, rejected = new Set() } = {}) {
  return scored
    .filter((m) => m.verdict !== 'unrelated' && m.score >= minScore && !rejected.has(`${m.type}:${m.id}`))
    .sort((a, b) => b.score - a.score || VERDICTS.indexOf(a.verdict) - VERDICTS.indexOf(b.verdict))
    .slice(0, max);
}
