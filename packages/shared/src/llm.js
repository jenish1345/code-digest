// Forge LLM helper.
//
// `structured()` forces the model to answer by calling ONE tool whose parameters are a JSON
// schema (tool_choice = that tool). That gives us parseable output without regex-scraping prose.
// If a model ever replies in plain text instead, we fall back to extracting the first JSON
// object from the text. Either way the result is validated against the same schema.
//
// `chat` is injected (from '@forge/llm') so this file is testable without Forge.

import { checkShape } from './schema.js';

// Haiku for high-volume classification (match scoring, PII residue detection),
// Sonnet for drafting (refresh sections, grading against acceptance criteria).
export const MODELS = {
  fast: 'claude-haiku-5-5',
  smart: 'claude-sonnet-5-5',
};

export class LlmError extends Error {
  constructor(message, { cause, raw } = {}) {
    super(message);
    this.name = 'LlmError';
    this.cause = cause;
    this.raw = raw;
  }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => p?.text ?? '').join('');
  return '';
}

// Finds the first balanced {...} block, ignoring braces inside strings. Handles ```json fences.
export function extractJson(text) {
  if (!text) return null;
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new LlmError(`LLM call timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function createLlm({ chat, timeoutMs = 15000 } = {}) {
  if (typeof chat !== 'function') throw new Error('createLlm needs the chat function from @forge/llm');

  async function structured({
    tier = 'fast',
    system,
    user,
    toolName,
    toolDescription,
    schema,
    maxTokens = 800,
    temperature,
  }) {
    const request = {
      model: MODELS[tier] ?? tier,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      max_completion_tokens: maxTokens,
      tools: [{ type: 'function', function: { name: toolName, description: toolDescription, parameters: schema } }],
      tool_choice: { type: 'function', function: { name: toolName } },
      ...(temperature === undefined ? {} : { temperature }),
    };
    let res;
    try {
      res = await withTimeout(chat(request), timeoutMs);
    } catch (e) {
      // Some models reject sampling parameters: retry once with the model's defaults.
      if (temperature !== undefined && !(e instanceof LlmError) && /temperature/i.test(e.message ?? '')) {
        delete request.temperature;
        try {
          res = await withTimeout(chat(request), timeoutMs);
        } catch (e2) {
          throw e2 instanceof LlmError ? e2 : new LlmError(`LLM call failed: ${e2.message}`, { cause: e2 });
        }
      } else {
        throw e instanceof LlmError ? e : new LlmError(`LLM call failed: ${e.message}`, { cause: e });
      }
    }
    const message = res?.choices?.[0]?.message ?? {};
    let value = message.tool_calls?.[0]?.function?.arguments;
    if (typeof value === 'string') value = extractJson(value) ?? safeParse(value);
    if (!value) value = extractJson(textOf(message.content));
    if (!value) throw new LlmError('LLM returned no structured output', { raw: message });
    const problems = checkShape(value, schema);
    if (problems.length) throw new LlmError(`LLM output failed validation: ${problems.join('; ')}`, { raw: value });
    return { value, usage: res.usage ?? null };
  }

  async function text({ tier = 'smart', system, user, maxTokens = 1200 }) {
    try {
      const res = await withTimeout(
        chat({
          model: MODELS[tier] ?? tier,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          max_completion_tokens: maxTokens,
        }),
        timeoutMs,
      );
      return { text: textOf(res?.choices?.[0]?.message?.content).trim(), usage: res?.usage ?? null };
    } catch (e) {
      throw e instanceof LlmError ? e : new LlmError(`LLM call failed: ${e.message}`, { cause: e });
    }
  }

  return { structured, text };
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
