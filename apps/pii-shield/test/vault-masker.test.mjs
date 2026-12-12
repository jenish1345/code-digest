import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createVault, localTokens, restore } from '../src/lib/vault.js';
import { maskText, maskAdf } from '../src/lib/masker.js';

function memKvs() {
  const plain = new Map();
  const secret = new Map();
  return {
    plain,
    secret,
    get: async (k) => plain.get(k),
    set: async (k, v) => void plain.set(k, JSON.parse(JSON.stringify(v))),
    getSecret: async (k) => secret.get(k),
    setSecret: async (k, v) => void secret.set(k, v),
  };
}
const hmac = (s) => createHmac('sha256', 'salt').update(s).digest('hex');

test('vault: same value → same token per ticket, values only in secret store', async () => {
  const kvs = memKvs();
  const v = createVault({ kvs, hmac });
  const t1 = await v.tokenFor('10001', 'PHONE', '(555) 555-0142');
  const t2 = await v.tokenFor('10001', 'PHONE', '555 555 0142');
  const t3 = await v.tokenFor('10001', 'PHONE', '+44 7700 900123');
  const other = await v.tokenFor('10002', 'PHONE', '(555) 555-0142');
  assert.deepEqual([t1, t2, t3, other], ['[PHONE_1]', '[PHONE_1]', '[PHONE_2]', '[PHONE_1]']);
  assert.equal(await kvs.getSecret('vault:10001:PHONE_1'), '(555) 555-0142');
  const plainDump = JSON.stringify([...kvs.plain.entries()]);
  assert.ok(!plainDump.includes('555-0142') && !plainDump.includes('7700'), 'no values in plain KVS');
  assert.deepEqual(await v.reveal('10001', ['[PHONE_2]', '[NOPE]', 'x']), { '[PHONE_2]': '+44 7700 900123' });
  assert.deepEqual((await v.index('10001')).map((x) => x.token), ['[PHONE_1]', '[PHONE_2]']);
});

test('restore swaps only known tokens', () => {
  assert.equal(restore('Call [PHONE_1] or [EMAIL_9]', { '[PHONE_1]': '555' }), 'Call 555 or [EMAIL_9]');
});

test('maskText: LLM only sees already-masked text and catches residue names', async () => {
  let seen;
  const llm = {
    structured: async (r) => {
      seen = r.user;
      return { value: { findings: [{ text: 'Diego', type: 'PERSON' }] } };
    },
  };
  const r = await maskText({ text: 'Card 4111 1111 1111 1111, ask for Diego at helena@example.com', preset: 'finance', tokenFor: localTokens(), llm });
  assert.ok(!seen.includes('4111') && !seen.includes('helena@'), 'structured values never sent to LLM');
  assert.equal(r.text, 'Card [CARD_1], ask for [CUSTOMER_1] at [EMAIL_1]');
  assert.deepEqual(r.counts, { CARD: 1, EMAIL: 1, CUSTOMER: 1 });
  assert.equal(r.llmUsed, true);
});

test('maskText falls back to regex when the LLM fails', async () => {
  const llm = { structured: async () => { throw new Error('down'); } };
  const r = await maskText({ text: 'SSN 987-65-4321', preset: 'finance', tokenFor: localTokens(), llm });
  assert.equal(r.text, 'SSN [SSN_1]');
  assert.match(r.notes[0], /AI pass unavailable/);
});

test('maskAdf masks every text node, keeps structure, one LLM call', async () => {
  let calls = 0;
  const llm = { structured: async () => (calls++, { value: { findings: [{ text: 'Tobias Wren', type: 'PERSON' }] } }) };
  const doc = { type: 'doc', version: 1, content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Tobias Wren called from +1 555 0188.' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Email ' }, { type: 'text', text: 'tw@example.com', marks: [{ type: 'link', attrs: { href: 'mailto:tw@example.com' } }] }] },
  ] };
  const r = await maskAdf({ doc, preset: 'healthcare', tokenFor: localTokens(), llm });
  assert.equal(calls, 1);
  assert.equal(r.doc.content[0].content[0].text, '[PATIENT_1] called from [PHONE_1].');
  assert.equal(r.doc.content[1].content[1].text, '[EMAIL_1]');
  assert.ok(!JSON.stringify(r.doc).includes('tw@example.com'), 'mailto link removed too');
  assert.equal(r.changed, true);
  assert.equal(doc.content[0].content[0].text, 'Tobias Wren called from +1 555 0188.', 'input not mutated');
});

test('maskAdf turns a smart-link with personal data into masked text', async () => {
  const doc = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: 'mailto:anika.voss@example.org' } }] }] };
  const r = await maskAdf({ doc, preset: 'healthcare', tokenFor: localTokens(), llm: null });
  assert.ok(!JSON.stringify(r.doc).includes('anika'), JSON.stringify(r.doc));
  assert.equal(r.changed, true);
});
