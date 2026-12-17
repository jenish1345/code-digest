import test from 'node:test';
import assert from 'node:assert/strict';
import { detect, spansFromSubstrings } from '../src/lib/detect.js';
import { maskAdf } from '../src/lib/masker.js';
import { createVault, localTokens } from '../src/lib/vault.js';

test('detects international phones, spaced SSNs and written dates of birth', () => {
  const types = (t) => detect(t, 'healthcare').map((s) => s.type);
  assert.deepEqual(types('Call +44 20 7946 0958'), ['PHONE']);
  assert.deepEqual(types('SSN 123 45 6789'), ['SSN']);
  assert.deepEqual(types('DOB 14 March 1985'), ['DOB']);
  assert.deepEqual(types('born March 14, 1985'), ['DOB']);
});

test('AI findings only replace whole words', () => {
  const spans = spansFromSubstrings('Ann called about the announcement', [{ text: 'Ann', type: 'PATIENT' }]);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].start, 0);
});

test('a stray % in a link does not stop masking, and encoded emails in smart links are caught', async () => {
  const doc = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [
    { type: 'text', text: 'SSN 123-45-6789 ', marks: [{ type: 'link', attrs: { href: 'https://x.com/?q=50%off' } }] },
    { type: 'inlineCard', attrs: { url: 'https://crm.example.com/c?email=jane%40x.com' } },
  ] }] };
  const r = await maskAdf({ doc, preset: 'healthcare', tokenFor: localTokens() });
  const text = JSON.stringify(r.doc);
  assert.ok(!text.includes('123-45-6789'));
  assert.ok(!text.includes('jane%40x.com') && !text.includes('jane@x.com'));
});

test('concurrent masking never gives two values the same token (atomic allocator)', async () => {
  const store = new Map();
  const secrets = new Map();
  const kvs = { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v), setSecret: async (k, v) => void secrets.set(k, v), getSecret: async (k) => secrets.get(k) };
  const rows = [];
  const tick = () => new Promise((r) => setTimeout(r, Math.random() * 3));
  const alloc = {
    async allocate(scope, type, rev, floor = 0) {
      for (;;) {
        const hit = rows.find((r) => r.scope === scope && r.rev === rev);
        if (hit) return { token: `[${hit.type}_${hit.n}]`, created: false };
        await tick();
        const n = Math.max(floor, ...rows.filter((r) => r.scope === scope && r.type === type).map((r) => r.n), 0) + 1;
        await tick();
        if (rows.some((r) => r.scope === scope && (r.rev === rev || (r.type === type && r.n === n)))) continue;
        rows.push({ scope, type, n, rev });
        return { token: `[${type}_${n}]`, created: true };
      }
    },
    async list(scope) { return rows.filter((r) => r.scope === scope).map((r) => ({ token: `[${r.type}_${r.n}]`, type: r.type })); },
  };
  const v = createVault({ kvs, hmac: (s) => s.padEnd(40, 'x'), alloc });
  const names = ['Alice A', 'Bob B', 'Carol C', 'Dan D', 'Alice A'];
  const tokens = await Promise.all(names.map((n) => v.tokenFor('1', 'PATIENT', n)));
  assert.equal(tokens[0], tokens[4]);
  assert.equal(new Set(tokens).size, 4);
  const values = await v.reveal('1', tokens);
  assert.equal(values[tokens[1]], 'Bob B');
});
