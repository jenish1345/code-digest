// Tiny Atlassian Cloud REST client for seed scripts (runs on YOUR machine, not in Forge).
// Auth: your email + API token (https://id.atlassian.com/manage-profile/security/api-tokens).
// Every ensure*() call is idempotent: it looks the thing up first, so re-running a seed
// never creates duplicates.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Reads KEY=value lines from the repo's .env (if present) without overriding real env vars. */
export function loadEnv(file = join(ROOT, '.env')) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

export function configFromEnv() {
  loadEnv();
  const { SITE, ATLASSIAN_EMAIL, ATLASSIAN_API_TOKEN } = process.env;
  const missing = ['SITE', 'ATLASSIAN_EMAIL', 'ATLASSIAN_API_TOKEN'].filter((k) => !process.env[k]);
  if (missing.length) {
    console.error(`Missing ${missing.join(', ')}. Copy .env.example to .env and fill it in.`);
    process.exit(1);
  }
  return { site: SITE.replace(/\/+$/, ''), email: ATLASSIAN_EMAIL, token: ATLASSIAN_API_TOKEN };
}

export class HttpError extends Error {
  constructor(method, path, status, body) {
    super(`${method} ${path} → ${status}: ${typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300)}`);
    this.status = status;
    this.body = body;
  }
}

// ---------- Atlassian Document Format from a tiny Markdown subset ----------
// Supports: "## heading", "- bullet", ``` code fences ```, blank-line separated paragraphs.
export function adf(markdown) {
  const content = [];
  const lines = markdown.trim().split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('```')) {
      const lang = line.slice(3).trim() || undefined;
      const code = [];
      while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i]);
      content.push({ type: 'codeBlock', attrs: lang ? { language: lang } : {}, content: [{ type: 'text', text: code.join('\n') }] });
    } else if (line.startsWith('## ')) {
      content.push({ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: line.slice(3) }] });
    } else if (line.startsWith('- ')) {
      const items = [];
      for (; i < lines.length && lines[i].startsWith('- '); i++) {
        items.push({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: lines[i].slice(2) }] }] });
      }
      i--;
      content.push({ type: 'bulletList', content: items });
    } else if (line.trim()) {
      const para = [line];
      while (i + 1 < lines.length && lines[i + 1].trim() && !/^(## |- |```)/.test(lines[i + 1])) para.push(lines[++i]);
      content.push({ type: 'paragraph', content: [{ type: 'text', text: para.join(' ') }] });
    }
  }
  return { type: 'doc', version: 1, content };
}

/** Same Markdown subset → Confluence storage format (XHTML). */
export function storage(markdown) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return adf(markdown)
    .content.map((n) => {
      if (n.type === 'heading') return `<h3>${esc(n.content[0].text)}</h3>`;
      if (n.type === 'paragraph') return `<p>${esc(n.content[0].text)}</p>`;
      if (n.type === 'bulletList') return `<ul>${n.content.map((li) => `<li>${esc(li.content[0].content[0].text)}</li>`).join('')}</ul>`;
      if (n.type === 'codeBlock') return `<pre>${esc(n.content[0].text)}</pre>`;
      return '';
    })
    .join('');
}

const jqlString = (s) => `"${s.replace(/["\\]/g, ' ').replace(/[+\-&|!(){}[\]^~*?:/]/g, ' ').trim()}"`;

export function createClient({ site, email, token, fetchImpl = globalThis.fetch, log = console.log, sleep } = {}) {
  const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64');
  const wait = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

  async function call(method, path, body, { expect404 = false } = {}) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(site + path, {
        method,
        headers: { Authorization: auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 429 && attempt < 5) {
        await wait(1000 * Number(res.headers?.get?.('retry-after') ?? 2 ** attempt));
        continue;
      }
      const text = await res.text();
      let data = text;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {}
      if (expect404 && res.status === 404) return null;
      if (res.status >= 400) throw new HttpError(method, path, res.status, data);
      return data;
    }
  }
  const get = (p, o) => call('GET', p, undefined, o);
  const post = (p, b) => call('POST', p, b);

  let me;
  const myself = async () => (me ??= await get('/rest/api/3/myself'));

  // ---------- Jira ----------
  async function ensureJiraProject({ key, name, type = 'software', templates }) {
    const existing = await get(`/rest/api/3/project/${key}`, { expect404: true });
    if (existing) {
      log(`  project ${key} exists`);
      return existing;
    }
    const lead = (await myself()).accountId;
    const candidates = templates ?? ['com.pyxis.greenhopper.jira:gh-simplified-kanban-classic'];
    let lastError;
    for (const projectTemplateKey of candidates) {
      try {
        await post('/rest/api/3/project', { key, name, projectTypeKey: type, projectTemplateKey, leadAccountId: lead, assigneeType: 'UNASSIGNED' });
        log(`  created project ${key} (${projectTemplateKey})`);
        return await get(`/rest/api/3/project/${key}`);
      } catch (e) {
        lastError = e;
      }
    }
    throw new Error(`Could not create ${type} project ${key}. Create it in the UI with key ${key}, then re-run. Last error: ${lastError.message}`);
  }

  function pickIssueType(project, preferred) {
    const types = (project.issueTypes ?? []).filter((t) => !t.subtask);
    return types.find((t) => preferred.includes(t.name)) ?? types[0];
  }

  async function findIssueBySummary(projectKey, summary) {
    const res = await post('/rest/api/3/search/jql', {
      jql: `project = ${projectKey} AND summary ~ ${jqlString(summary)}`,
      fields: ['summary', 'status'],
      maxResults: 50,
    });
    return (res.issues ?? []).find((i) => i.fields?.summary === summary) ?? null;
  }

  async function ensureIssue(project, { summary, description = '', labels = [], issueType = ['Task'], done = false }) {
    const found = await findIssueBySummary(project.key, summary);
    if (found) {
      log(`  issue exists: ${found.key} ${summary}`);
      return found;
    }
    const type = pickIssueType(project, issueType);
    const created = await post('/rest/api/3/issue', {
      fields: { project: { key: project.key }, summary, issuetype: { id: type.id }, labels, description: adf(description) },
    });
    log(`  created ${created.key} ${summary}`);
    if (done) await transitionToDone(created.key);
    return created;
  }

  async function transitionToDone(issueKey) {
    const { transitions = [] } = await get(`/rest/api/3/issue/${issueKey}/transitions`);
    const t = transitions.find((x) => x.to?.statusCategory?.key === 'done');
    if (!t) return log(`  (no Done transition for ${issueKey}; left open)`);
    await post(`/rest/api/3/issue/${issueKey}/transitions`, { transition: { id: t.id } });
  }

  async function ensureLink(fromKey, toKey, typeName = 'Relates') {
    try {
      await post('/rest/api/3/issueLink', { type: { name: typeName }, inwardIssue: { key: fromKey }, outwardIssue: { key: toKey } });
    } catch (e) {
      log(`  link ${fromKey} → ${toKey} skipped: ${e.message}`);
    }
  }

  async function ensureGroupWithMe(name) {
    try {
      await post('/rest/api/3/group', { name });
      log(`  created group ${name}`);
    } catch (e) {
      if (e.status !== 400) throw e;
      log(`  group ${name} exists`);
    }
    try {
      await post(`/rest/api/3/group/user?groupname=${encodeURIComponent(name)}`, { accountId: (await myself()).accountId });
    } catch (e) {
      if (e.status !== 400) throw e; // 400 = already a member
    }
  }

  // ---------- Jira Service Management ----------
  async function serviceDeskFor(projectKey) {
    const { values = [] } = await get('/rest/servicedeskapi/servicedesk?limit=100');
    const desk = values.find((d) => d.projectKey === projectKey);
    if (!desk) throw new Error(`${projectKey} is not a service project`);
    const types = (await get(`/rest/servicedeskapi/servicedesk/${desk.id}/requesttype?limit=100`)).values ?? [];
    // Pick a request type whose required fields are only summary/description.
    for (const rt of types) {
      const fields = (await get(`/rest/servicedeskapi/servicedesk/${desk.id}/requesttype/${rt.id}/field`)).requestTypeFields ?? [];
      const ids = fields.map((f) => f.fieldId);
      const requiredOk = fields.filter((f) => f.required).every((f) => ['summary', 'description'].includes(f.fieldId));
      if (requiredOk && ids.includes('summary') && ids.includes('description')) return { deskId: desk.id, requestTypeId: rt.id, requestTypeName: rt.name };
    }
    throw new Error(`No request type in ${projectKey} accepts just summary + description`);
  }

  async function ensureRequest(projectKey, desk, { summary, description }) {
    const found = await findIssueBySummary(projectKey, summary);
    if (found) {
      log(`  request exists: ${found.key} ${summary}`);
      return found;
    }
    const created = await post('/rest/servicedeskapi/request', {
      serviceDeskId: desk.deskId,
      requestTypeId: desk.requestTypeId,
      requestFieldValues: { summary, description },
    });
    log(`  created ${created.issueKey} ${summary}`);
    return { key: created.issueKey };
  }

  // ---------- Confluence ----------
  async function ensureSpace({ key, name }) {
    const found = (await get(`/wiki/api/v2/spaces?keys=${key}`)).results?.[0];
    if (found) {
      log(`  space ${key} exists`);
      return found;
    }
    try {
      await post('/wiki/api/v2/spaces', { key, name });
    } catch (e) {
      if (![404, 405, 501].includes(e.status)) throw e;
      await post('/wiki/rest/api/space', { key, name }); // older API as a fallback
    }
    log(`  created space ${key}`);
    return (await get(`/wiki/api/v2/spaces?keys=${key}`)).results[0];
  }

  async function ensurePage(space, { title, markdown, parentId }) {
    const found = (await get(`/wiki/api/v2/pages?space-id=${space.id}&title=${encodeURIComponent(title)}`)).results?.[0];
    if (found) {
      log(`  page exists: ${title}`);
      return found;
    }
    const page = await post('/wiki/api/v2/pages', {
      spaceId: space.id,
      status: 'current',
      title,
      ...(parentId ? { parentId } : {}),
      body: { representation: 'storage', value: storage(markdown) },
    });
    log(`  created page: ${title}`);
    return page;
  }

  return {
    get, post, myself,
    ensureJiraProject, ensureIssue, findIssueBySummary, transitionToDone, ensureLink, ensureGroupWithMe,
    serviceDeskFor, ensureRequest,
    ensureSpace, ensurePage,
  };
}

/** Standard runner: prints a summary and a non-zero exit code on failure. */
export async function runSeed(name, fn) {
  const cfg = configFromEnv();
  const client = createClient(cfg);
  console.log(`Seeding ${name} on ${cfg.site}`);
  try {
    const summary = await fn(client, cfg);
    console.log(`\nDone: ${name}`);
    if (summary) console.log(summary);
  } catch (e) {
    console.error(`\nSeed failed: ${e.message}`);
    process.exit(1);
  }
}
