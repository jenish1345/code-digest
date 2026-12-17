// PII detection: deterministic regex + checksum detectors run FIRST, so structured
// identifiers in the formats below (cards, IBANs, SSNs, MRNs, phones, emails, dates of birth) never reach any LLM.
// Only free-text residue (names, street addresses the regexes miss) goes to Forge LLM, and by
// then the structured values are already tokens.
//
// Pure module: no Forge imports. Every detector returns spans; overlapping spans are resolved
// by priority (earlier detector wins), so "4111 1111 1111 1111" is a CARD, never a PHONE.

export const PRESETS = {
  healthcare: { label: 'Healthcare (HIPAA-style identifiers)', person: 'PATIENT' },
  finance: { label: 'Finance (PCI / banking identifiers)', person: 'CUSTOMER' },
};

/** Already-masked tokens like [PHONE_1] are never re-detected. */
export const TOKEN_RE = /\[[A-Z]+(?:_[A-Z]+)*_\d+\]/g;

function luhn(digits) {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function ibanValid(raw) {
  const s = raw.replace(/\s+/g, '').toUpperCase();
  if (s.length < 15 || s.length > 34) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

/**
 * Detectors in priority order. `group` (optional) = which capture group holds the value,
 * so labels like "MRN" or "DOB" stay readable and only the value is tokenized.
 */
const DETECTORS = [
  { type: 'EMAIL', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  {
    type: 'CARD',
    re: /\b(?:\d[ -]?){12,18}\d\b/g,
    check: (v) => {
      const d = v.replace(/\D/g, '');
      return d.length >= 13 && d.length <= 19 && luhn(d);
    },
  },
  { type: 'IBAN', re: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g, check: ibanValid },
  { type: 'SSN', re: /\b\d{3}-\d{2}-\d{4}\b/g },
  { type: 'SSN', re: /\b(?:SSN|social security(?: number| no\.?)?)[\s:#]*(\d{3}[ -]?\d{2}[ -]?\d{4})\b/gi, group: 1 },
  { type: 'MRN', re: /\b(?:MRN|medical record (?:number|no\.?)|patient ID)[\s:#-]*(?:MRN[\s-]*)?([A-Z]{0,3}-?\d{6,10})\b/gi, group: 1, presets: ['healthcare'] },
  {
    type: 'DOB',
    re: /\b(?:DOB|D\.O\.B\.?|date of birth|birth ?date|birthday|born(?: on)?)[\s:,-]*(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?,?\s+\d{4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})\b/gi,
    group: 1,
  },
  { type: 'INSURANCE_ID', re: /\b(?:insurance (?:member )?ID|member ID|policy (?:no\.?|number))[\s:#]*([A-Z0-9][A-Z0-9-]{5,19})\b/gi, group: 1, presets: ['healthcare'] },
  { type: 'ACCOUNT', re: /\b(?:account (?:number|no\.?)|acct\.?)[\s:#]*(\d{6,12})\b/gi, group: 1, presets: ['finance'] },
  { type: 'SORT_CODE', re: /\bsort code[\s:]*(\d{2}-\d{2}-\d{2})\b/gi, group: 1, presets: ['finance'] },
  // International numbers: +CC then 6-12 more digits in groups (e.g. +44 20 7946 0958, +91 98765 43210).
  { type: 'PHONE', re: /\+\d{1,3}(?:[\s.-]?\(?\d{1,5}\)?){2,5}(?=\b)/g, check: (m) => m.replace(/\D/g, '').length >= 9 },
  {
    type: 'PHONE',
    re: /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)[\s.-]?\d{3}[\s.-]?\d{4}|\b\d{3}[\s.-]\d{4}\b|\b0\d{4}[\s.-]?\d{6}\b|\b\d{4}[\s.-]\d{6}\b|\b\d{3}[\s.-]\d{3}[\s.-]\d{4}\b|\b\d{4}[\s.-]\d{3}[\s.-]\d{3}\b)/g,
  },
  {
    type: 'ADDRESS',
    re: /\b\d{1,5}\s+(?:[A-Z][a-z]+\s){1,3}(?:Street|St|Road|Rd|Lane|Ln|Avenue|Ave|Court|Ct|Drive|Dr|Way|Boulevard|Blvd|Place|Pl|Close|Crescent)\b\.?(?:,\s*[A-Z][a-z]+(?:\s[A-Z][a-z]+)?)?(?:,?\s*(?:[A-Z]{2}\s\d{5}|[A-Z]{1,2}\d{1,2}[A-Z]?\s\d[A-Z]{2}))?/g,
  },
  {
    // Fallback name rule when the LLM is unavailable: a role word followed by 2-3 capitalised words.
    type: 'PERSON',
    re: /\b(?:[Pp]atient|[Cc]ustomer|[Aa]pplicant|[Cc]lient|Name:|this is|for)\s+([A-Z][a-z]+(?:[-'][A-Z][a-z]+)?(?:\s[A-Z][a-z]+(?:-[A-Z][a-z]+)?){1,2})\b/g,
    group: 1,
  },
];

/** Returns non-overlapping spans [{start, end, type, value}] sorted by start. */
export function detect(text, preset = 'healthcare') {
  const src = String(text ?? '');
  const taken = [];
  // Existing tokens are off-limits.
  for (const m of src.matchAll(TOKEN_RE)) taken.push([m.index, m.index + m[0].length]);
  const overlaps = (s, e) => taken.some(([a, b]) => s < b && e > a);
  const spans = [];
  for (const d of DETECTORS) {
    if (d.presets && !d.presets.includes(preset)) continue;
    for (const m of src.matchAll(d.re)) {
      let value = m[0];
      let start = m.index;
      if (d.group) {
        value = m[d.group];
        if (!value) continue;
        start = m.index + m[0].indexOf(value);
      }
      value = value.replace(/[.,;:]+$/, '');
      const end = start + value.length;
      if (d.check && !d.check(value)) continue;
      if (overlaps(start, end)) continue;
      taken.push([start, end]);
      spans.push({ start, end, type: d.type === 'PERSON' ? PRESETS[preset]?.person ?? 'PERSON' : d.type, value });
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}

/**
 * Replace spans with tokens. `tokenFor(type, value)` returns e.g. "[PHONE_1]" (may be async:
 * the vault keeps the same value → same token within a ticket).
 */
export async function applyTokens(text, spans, tokenFor) {
  let out = '';
  let last = 0;
  const used = [];
  for (const s of spans) {
    const token = await tokenFor(s.type, s.value);
    out += text.slice(last, s.start) + token;
    last = s.end;
    used.push({ token, type: s.type });
  }
  return { text: out + text.slice(last), used };
}

/** Finds the exact substrings an LLM reported (it can't be trusted with positions). */
export function spansFromSubstrings(text, findings) {
  const spans = [];
  const taken = [...String(text).matchAll(TOKEN_RE)].map((m) => [m.index, m.index + m[0].length]);
  for (const f of findings) {
    const needle = String(f.text ?? '').trim();
    if (needle.length < 3 || TOKEN_RE.test(needle)) {
      TOKEN_RE.lastIndex = 0;
      continue;
    }
    TOKEN_RE.lastIndex = 0;
    let from = 0;
    let idx;
    while ((idx = text.indexOf(needle, from)) >= 0) {
      const end = idx + needle.length;
      // Whole words only: a finding "Ann" must not replace part of "announcement".
      const wordChar = /[A-Za-z0-9]/;
      const bounded = !wordChar.test(text[idx - 1] ?? '') && !wordChar.test(text[end] ?? '');
      if (bounded && !taken.some(([a, b]) => idx < b && end > a)) {
        taken.push([idx, end]);
        spans.push({ start: idx, end, type: f.type, value: needle });
      }
      from = end;
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}

export const RESIDUE_SCHEMA = {
  type: 'object',
  required: ['findings'],
  properties: {
    findings: {
      type: 'array',
      maxItems: 40,
      items: {
        type: 'object',
        required: ['text', 'type'],
        properties: {
          text: { type: 'string', maxLength: 120 },
          type: { type: 'string', enum: ['PERSON', 'ADDRESS', 'ID_NUMBER', 'OTHER'] },
        },
      },
    },
  },
};

export const RESIDUE_SYSTEM = `You find personal data that is still visible in a support ticket.
Structured identifiers were already replaced with tokens like [PHONE_1] or [CARD_1]; ignore tokens.
Report every remaining person's name (patients, customers, relatives; not staff roles or companies), street address,
and any other identifying number, as the EXACT substring from the text.
Do not report generic words, product names, dates without a person, or amounts of money. If nothing is left, return an empty list.`;

/** Map LLM finding types to preset token types. */
export function residueType(type, preset) {
  if (type === 'PERSON') return PRESETS[preset]?.person ?? 'PERSON';
  if (type === 'ADDRESS') return 'ADDRESS';
  return 'ID';
}

export function countByType(used) {
  const counts = {};
  for (const u of used) counts[u.type] = (counts[u.type] ?? 0) + 1;
  return counts;
}
