// Query expansion: Forge LLM picks the search terms a colleague would use to find prior work,
// including standard acronyms and synonyms. Plain keyword extraction misses these: a page about
// "single sign-on" is searched as "single, sign" and never finds the "SSO rollout runbook".
import { keywords } from './text.js';

export const TERMS_SCHEMA = {
  type: 'object',
  required: ['terms'],
  properties: {
    terms: {
      type: 'array',
      minItems: 2,
      maxItems: 8,
      items: { type: 'string', maxLength: 40 },
    },
  },
};

const SYSTEM = `You write search terms to find EXISTING work in a company's Jira and Confluence that matches a NEW piece of work.
Return 4 to 6 terms, most distinctive first. Each term is 1 or 2 words.
Include the standard acronym or common synonym when one exists (for example "single sign-on" → "SSO", "SAML";
"data processing agreement" → "DPA"; "customer churn" → "churn", "retention").
Leave out generic words (plan, project, team, new, process, update) and the names of departments unless they ARE the topic.`;

/** @returns {{ terms: string[], usedLlm: boolean, note?: string }} */
export async function searchTerms({ llm, source }) {
  const fallback = keywords(source.title, source.text, 6);
  if (!llm) return { terms: fallback, usedLlm: false };
  try {
    const { value } = await llm.structured({
      tier: 'fast',
      system: SYSTEM,
      user: `NEW WORK\ntitle: ${source.title}\ndetails: ${String(source.text ?? '').slice(0, 1200) || '(none)'}`,
      toolName: 'search_terms',
      toolDescription: 'Record the search terms.',
      schema: TERMS_SCHEMA,
      maxTokens: 200,
      temperature: 0,
    });
    const terms = [...new Set(value.terms.map((t) => t.replace(/["\\]/g, '').trim()).filter((t) => t.length > 1))].slice(0, 6);
    return terms.length >= 2 ? { terms, usedLlm: true } : { terms: fallback, usedLlm: false };
  } catch (e) {
    return { terms: fallback, usedLlm: false, note: `AI search terms unavailable (${e.message.slice(0, 100)}); used keywords.` };
  }
}
