import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLlm, extractJson, LlmError } from '../src/llm.js';
import { createDb } from '../src/db.js';

const schema = {
  type: 'object',
  required: ['verdict', 'score'],
  properties: {
    verdict: { type: 'string', enum: ['same_goal', 'partial', 'related'] },
    score: { type: 'integer', minimum: 0, maximum: 100 },
  },
};
const call = { system: 's', user: 'u', toolName: 'score', toolDescription: 'd', schema };

test('structured() reads tool-call arguments and forces the tool', async () => {
  let sent;
  const llm = createLlm({
    chat: async (req) => {
      sent = req;
      return { choices: [{ message: { content: '', tool_calls: [{ function: { arguments: { verdict: 'partial', score: 70 } } }] } }] };
    },
  });
  const r = await llm.structured(call);
  assert.deepEqual(r.value, { verdict: 'partial', score: 70 });
  assert.equal(sent.model, 'claude-haiku-5-5');
  assert.equal(sent.tool_choice.function.name, 'score');
  assert.equal(sent.temperature, undefined); // some models reject it
});

test('structured() falls back to JSON in text and validates it', async () => {
  const llm = createLlm({ chat: async () => ({ choices: [{ message: { content: 'Here:\n```json\n{"verdict":"related","score":40}\n```' } }] }) });
  assert.equal((await llm.structured(call)).value.score, 40);

  const bad = createLlm({ chat: async () => ({ choices: [{ message: { content: '{"verdict":"maybe","score":400}' } }] }) });
  await assert.rejects(() => bad.structured(call), (e) => e instanceof LlmError && /one of/.test(e.message));
});

test('structured() sends temperature and retries without it if rejected', async () => {
  const seen = [];
  const llm = createLlm({
    chat: async (req) => {
      seen.push(req.temperature);
      if (req.temperature !== undefined) throw new Error('temperature is not supported for this model');
      return { choices: [{ message: { tool_calls: [{ function: { arguments: '{"verdict":"related","score":30}' } }] } }] };
    },
  });
  assert.equal((await llm.structured({ ...call, temperature: 0 })).value.score, 30);
  assert.deepEqual(seen, [0, undefined]);
});

test('structured() times out', async () => {
  const llm = createLlm({ chat: () => new Promise(() => {}), timeoutMs: 20 });
  await assert.rejects(() => llm.structured(call), /timed out/);
});

test('extractJson ignores braces inside strings', () => {
  assert.deepEqual(extractJson('x {"a":"}{","b":{"c":1}} y'), { a: '}{', b: { c: 1 } });
  assert.equal(extractJson('no json'), null);
});

function fakeForgeSql() {
  const ran = [];
  const statements = [];
  const runner = {
    queue: [],
    enqueue(name, ddl) {
      this.queue.push(name);
      return this;
    },
    async run() {
      ran.push([...this.queue]);
      return this.queue;
    },
  };
  const sql = {
    prepare(text) {
      return {
        params: [],
        bindParams(...p) {
          this.params = p;
          return this;
        },
        async execute() {
          statements.push({ text, params: this.params });
          return { rows: text.startsWith('SELECT') ? [{ id: 1, detail: '{"a":1}' }] : { affectedRows: 1, insertId: 7 } };
        },
      };
    },
  };
  return { sql, runner, ran, statements };
}

test('db runs migrations once per instance and audit uses placeholders', async () => {
  const f = fakeForgeSql();
  const db = createDb({ sql: f.sql, migrationRunner: f.runner, migrations: [{ name: 'v001_x', ddl: 'CREATE TABLE x (id INT)' }] });
  await db.audit.record({ actor: 'acc-1', action: 'unmask', target: 'CLIN-1', detail: { tokens: ['[PHONE_1]'] } });
  const list = await db.audit.list({ target: 'CLIN-1', limit: 9999 });
  assert.equal(f.ran.length, 1);
  assert.deepEqual(f.ran[0], ['v000_audit_log', 'v001_x']);
  assert.deepEqual(f.statements[0].params, ['acc-1', 'unmask', 'CLIN-1', '{"tokens":["[PHONE_1]"]}']);
  assert.match(f.statements[1].text, /LIMIT 500$/);
  assert.deepEqual(list[0].detail, { a: 1 });
});
