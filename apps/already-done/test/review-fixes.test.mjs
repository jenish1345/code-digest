import test from 'node:test';
import assert from 'node:assert/strict';
import { termScore } from '../src/lib/text.js';
import { teamRelation } from '../src/lib/enrich.js';

test('plurals match their singular (policies ~ policy)', () => {
  assert.ok(termScore(['retention policy'], 'Data retention policies for customer records') > 0);
});

test('team relation tells another team from your team', () => {
  assert.equal(teamRelation(['t1'], ['t2']), 'other');
  assert.equal(teamRelation(['t1', 't2'], ['t2']), 'yours');
  assert.equal(teamRelation([], ['t2']), null);
  assert.equal(teamRelation(['t1'], null), null);
});
