// Runs every seed script twice against an in-memory fake of the Jira, JSM and Confluence
// REST endpoints they use. Checks: everything is created once, the second run creates
// nothing (idempotent), descriptions are valid ADF, and no request goes to a real site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adf, storage } from '../lib/atlassian.mjs';

function fakeAtlassian() {
  const s = { projects: {}, issues: [], spaces: [], pages: [], groups: new Set(), members: new Set(), links: [], creates: 0, desks: [] };
  const json = (status, body) => ({ status, headers: { get: () => null }, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  const issueTypes = (type) =>
    type === 'service_desk'
      ? [{ id: '10', name: '[System] Service request', subtask: false }]
      : [{ id: '1', name: 'Task', subtask: false }, { id: '2', name: 'Bug', subtask: false }, { id: '3', name: 'Sub-task', subtask: true }];

  async function fetch(url, { method = 'GET', body, headers } = {}) {
    assert.ok(url.startsWith('https://fake.atlassian.net/'), `unexpected host ${url}`);
    assert.match(headers.Authorization, /^Basic /);
    const u = new URL(url);
    const p = u.pathname;
    const b = body ? JSON.parse(body) : null;
    let m;

    if (p === '/rest/api/3/myself') return json(200, { accountId: 'acc-me' });
    if ((m = p.match(/^\/rest\/api\/3\/project\/([A-Z]+)$/))) return s.projects[m[1]] ? json(200, s.projects[m[1]]) : json(404, {});
    if (p === '/rest/api/3/project' && method === 'POST') {
      s.creates++;
      s.projects[b.key] = { key: b.key, projectTypeKey: b.projectTypeKey, issueTypes: issueTypes(b.projectTypeKey) };
      if (b.projectTypeKey === 'service_desk') s.desks.push({ id: String(s.desks.length + 1), projectKey: b.key });
      return json(201, { key: b.key });
    }
    if (p === '/rest/api/3/search/jql') {
      const key = b.jql.match(/project = (\w+)/)[1];
      return json(200, { issues: s.issues.filter((i) => i.project === key).map((i) => ({ key: i.key, fields: { summary: i.summary } })) });
    }
    if (p === '/rest/api/3/issue' && method === 'POST') {
      assert.equal(b.fields.description.type, 'doc');
      s.creates++;
      const key = `${b.fields.project.key}-${s.issues.length + 1}`;
      s.issues.push({ key, project: b.fields.project.key, summary: b.fields.summary, status: 'open' });
      return json(201, { key });
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([\w-]+)\/transitions$/))) {
      if (method === 'GET') return json(200, { transitions: [{ id: '31', to: { statusCategory: { key: 'done' } } }] });
      s.issues.find((i) => i.key === m[1]).status = 'done';
      return json(204);
    }
    if (p === '/rest/api/3/issueLink') return s.links.push(b), json(201);
    if (p === '/rest/api/3/group') return s.groups.has(b.name) ? json(400, { errorMessages: ['exists'] }) : (s.groups.add(b.name), s.creates++, json(201, {}));
    if (p === '/rest/api/3/group/user') {
      const k = `${u.searchParams.get('groupname')}:${b.accountId}`;
      return s.members.has(k) ? json(400, {}) : (s.members.add(k), json(201, {}));
    }
    if (p === '/rest/servicedeskapi/servicedesk') return json(200, { values: s.desks });
    if (/\/requesttype$/.test(p)) return json(200, { values: [{ id: '7', name: 'Report a bug' }, { id: '8', name: 'Get help' }] });
    if ((m = p.match(/requesttype\/(\d+)\/field$/))) {
      // request type 7 requires an extra field → the client must skip it and pick 8
      const fields = [{ fieldId: 'summary', required: true }, { fieldId: 'description', required: false }];
      if (m[1] === '7') fields.push({ fieldId: 'customfield_1', required: true });
      return json(200, { requestTypeFields: fields });
    }
    if (p === '/rest/servicedeskapi/request') {
      assert.equal(b.requestTypeId, '8');
      s.creates++;
      const desk = s.desks.find((d) => d.id === b.serviceDeskId);
      const key = `${desk.projectKey}-${s.issues.length + 1}`;
      s.issues.push({ key, project: desk.projectKey, summary: b.requestFieldValues.summary });
      return json(201, { issueKey: key });
    }
    if (p === '/wiki/api/v2/spaces') {
      if (method === 'POST') return s.creates++, s.spaces.push({ id: `s${s.spaces.length + 1}`, key: b.key }), json(200, {});
      return json(200, { results: s.spaces.filter((x) => x.key === u.searchParams.get('keys')) });
    }
    if (p === '/wiki/api/v2/pages') {
      if (method === 'POST') {
        assert.match(b.body.value, /^<(p|h3)>/);
        s.creates++;
        s.pages.push({ id: `p${s.pages.length + 1}`, spaceId: b.spaceId, title: b.title });
        return json(200, s.pages.at(-1));
      }
      const sid = u.searchParams.get('space-id');
      const title = u.searchParams.get('title');
      return json(200, { results: s.pages.filter((x) => x.spaceId === sid && x.title === title) });
    }
    throw new Error(`fake has no route for ${method} ${p}`);
  }
  return { s, fetch };
}

process.env.SITE = 'https://fake.atlassian.net';
process.env.ATLASSIAN_EMAIL = 'me@example.com';
process.env.ATLASSIAN_API_TOKEN = 'test-token';

async function runTwice(seedPath, fake) {
  globalThis.fetch = fake.fetch;
  const quiet = console.log;
  console.log = () => {};
  try {
    await import(`${seedPath}?run=1`);
    const afterFirst = fake.s.creates;
    await import(`${seedPath}?run=2`);
    return { afterFirst, afterSecond: fake.s.creates };
  } finally {
    console.log = quiet;
  }
}

test('Already Done seed: 1 space, 8 pages, 1 project, 6 done issues; idempotent', async () => {
  const fake = fakeAtlassian();
  const { afterFirst, afterSecond } = await runTwice('../../apps/already-done/seed/seed.mjs', fake);
  assert.equal(fake.s.spaces.length, 1);
  assert.equal(fake.s.pages.length, 8);
  assert.equal(fake.s.issues.length, 6);
  assert.ok(fake.s.issues.every((i) => i.status === 'done'));
  assert.equal(afterFirst, 16);
  assert.equal(afterSecond, afterFirst);
});

test('Earned Autonomy seed: issues per task type + linked incident; idempotent', async () => {
  const fake = fakeAtlassian();
  const { afterFirst, afterSecond } = await runTwice('../../apps/earned-autonomy/seed/seed.mjs', fake);
  assert.equal(fake.s.issues.length, 7);
  assert.equal(fake.s.links.length, 2); // ensureLink runs each time; Jira ignores duplicate links
  assert.equal(afterSecond, afterFirst);
});

test('PII Shield seed: 2 service projects, 8 requests, group; skips request types with extra required fields', async () => {
  const fake = fakeAtlassian();
  const { afterFirst, afterSecond } = await runTwice('../../apps/pii-shield/seed/seed.mjs', fake);
  assert.deepEqual(Object.keys(fake.s.projects).sort(), ['CLIN', 'FINS']);
  assert.equal(fake.s.issues.length, 8);
  assert.ok(fake.s.members.has('pii-shield-unmask:acc-me'));
  assert.equal(afterSecond, afterFirst);
});

test('adf() and storage() handle headings, bullets and code', () => {
  const doc = adf('## Title\nPara one\ncontinues\n\n- a\n- b\n```js\nx()\n```');
  assert.deepEqual(doc.content.map((n) => n.type), ['heading', 'paragraph', 'bulletList', 'codeBlock']);
  assert.equal(doc.content[1].content[0].text, 'Para one continues');
  assert.equal(storage('## A & B\n- <x>'), '<h3>A &amp; B</h3><ul><li>&lt;x&gt;</li></ul>');
});
