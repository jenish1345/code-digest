import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyTaskType } from '../src/lib/trust.js';

test('task types use whole words and put bug words first', () => {
  assert.equal(classifyTaskType({ summary: 'Document upload crashes with null pointer' }), 'bug_fix');
  assert.equal(classifyTaskType({ summary: 'Bump Docker base image' }), 'bug_fix');
  assert.equal(classifyTaskType({ summary: 'Migrate orders.status to new state machine' }), 'migration');
  assert.equal(classifyTaskType({ summary: 'Document the retry policy' }), 'docs');
  assert.equal(classifyTaskType({ summary: 'Columns misaligned in table layout' }), 'ui');
});
