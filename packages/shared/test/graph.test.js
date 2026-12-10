import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphClient, GraphError } from '../src/graph.js';

const Q = 'query cgtest_echo { echo(myString: "hi") }';
const noSleep = async () => {};
const response = (status, body) => ({ status, json: async () => body });

test('success requires data and no errors', async () => {
  const g = createGraphClient({ request: async () => response(200, { data: { echo: 'hi' } }), sleep: noSleep });
  const r = await g.query(Q, {}, 'cgtest_echo');
  assert.deepEqual(r.data, { echo: 'hi' });
  assert.deepEqual(r.notes, []);
});

test('HTTP 200 with errors is a failure, not a success', async () => {
  const g = createGraphClient({
    request: async () =>
      response(200, { data: null, errors: [{ message: 'bad op', extensions: { errorType: 'DataFetchingException' } }] }),
    sleep: noSleep,
  });
  await assert.rejects(() => g.query(Q, {}, 'cgtest_echo'), (e) => e instanceof GraphError && /DataFetchingException/.test(e.message));
});

test('retries rate limits then succeeds', async () => {
  let calls = 0;
  const g = createGraphClient({
    request: async () => {
      calls++;
      return calls < 3
        ? response(200, { errors: [{ message: 'slow down', extensions: { errorType: 'RATE_LIMIT_EXCEEDED' } }] })
        : response(200, { data: { echo: 'ok' } });
    },
    sleep: noSleep,
  });
  assert.equal((await g.query(Q, {}, 'cgtest_echo')).data.echo, 'ok');
  assert.equal(calls, 3);
});

test('gives up after maxRetries on 429', async () => {
  let calls = 0;
  const g = createGraphClient({ request: async () => (calls++, response(429, {})), sleep: noSleep, maxRetries: 2 });
  await assert.rejects(() => g.query(Q, {}, 'cgtest_echo'), GraphError);
  assert.equal(calls, 3);
});

test('empty result retried once, then returned with a note', async () => {
  let calls = 0;
  const g = createGraphClient({ request: async () => (calls++, response(200, { data: { items: [] } })), sleep: noSleep });
  const r = await g.query(Q, {}, 'cgtest_echo', { isEmpty: (d) => d.items.length === 0 });
  assert.equal(calls, 2);
  assert.equal(r.notes.length, 1);
});

test('accepts bridge-style {data, errors} results', async () => {
  const g = createGraphClient({ request: async () => ({ data: { echo: 'bridge' } }), sleep: noSleep });
  assert.equal((await g.query(Q, {}, 'cgtest_echo')).data.echo, 'bridge');
});

test('rejects badly named operations before calling the API', async () => {
  let called = false;
  const g = createGraphClient({ request: async () => ((called = true), response(200, {})), sleep: noSleep });
  await assert.rejects(() => g.query('query ab_x { echo }', {}, 'ab_x'), /company_operation/);
  await assert.rejects(() => g.query('query other_name { echo }', {}, 'cgtest_echo'), /must declare/);
  assert.equal(called, false);
});

test('paginate follows hasNextPage even on short pages', async () => {
  const pages = [
    { nodes: [1, 2], pageInfo: { hasNextPage: true, endCursor: 'a' } },
    { nodes: [3], pageInfo: { hasNextPage: true, endCursor: 'b' } },
    { nodes: [4], pageInfo: { hasNextPage: false, endCursor: null } },
  ];
  const seen = [];
  const g = createGraphClient({
    request: async (_q, vars) => {
      seen.push(vars.after);
      return response(200, { data: { conn: pages[seen.length - 1] } });
    },
    sleep: noSleep,
  });
  const r = await g.paginate('query cgtest_list { x }', {}, 'cgtest_list', { getConnection: (d) => d.conn });
  assert.deepEqual(r.items, [1, 2, 3, 4]);
  assert.deepEqual(seen, [null, 'a', 'b']);
});

test('retries "temporarily unavailable" DataFetchingExceptions (seen live)', async () => {
  let calls = 0;
  const g = createGraphClient({
    request: async () =>
      ++calls === 1
        ? response(200, { errors: [{ message: 'Permission checks are temporarily unavailable. Please retry after a short delay.', extensions: { errorType: 'DataFetchingException' } }] })
        : response(200, { data: { echo: 'ok' } }),
    sleep: noSleep,
  });
  assert.equal((await g.query(Q, {}, 'cgtest_echo')).data.echo, 'ok');
  assert.equal(calls, 2);
});
