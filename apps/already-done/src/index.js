// Already Done — backend entry point. Day 1: schema + Teamwork Graph diagnostic.
// Every function key in manifest.yml must be exported here, or `forge deploy` fails.
import api from '@forge/api';
import Resolver from '@forge/resolver';
import { sql, migrationRunner } from '@forge/sql';
import { createGraphClient } from './shared/graph.js';
import { createDb } from './shared/db.js';
import { migrations } from './db/migrations.js';

const db = createDb({ sql, migrationRunner, migrations });

// asUser(): the graph only answers as the person using the app. This works in resolvers and
// Rovo actions (a user is present), NOT in product-event triggers.
const graphAsUser = () =>
  createGraphClient({
    request: (q, v, op) => api.asUser().requestTeamworkGraph(q, v, op),
    log: console.log,
  });

const ECHO = `query alreadydone_echo { echo(myString: "Already Done is connected") }`;

// Lists the root Query fields so we can find the curated queries this site exposes
// (there is no "list curated queries" endpoint; introspection is the documented way).
const SCHEMA_FIELDS = `query alreadydone_schemaFields {
  __schema { queryType { fields { name args { name } } } }
}`;

const r = new Resolver();

r.define('graphCheck', async ({ context }) => {
  const result = { accountId: context.accountId, echo: null, curatedFields: [], errors: [], notes: [] };
  const graph = graphAsUser();
  try {
    const { data } = await graph.query(ECHO, {}, 'alreadydone_echo');
    result.echo = data.echo;
  } catch (e) {
    result.errors.push(`echo: ${e.message}`);
  }
  try {
    const { data } = await graph.query(SCHEMA_FIELDS, {}, 'alreadydone_schemaFields');
    result.curatedFields = (data.__schema?.queryType?.fields ?? [])
      .filter((f) => /^(atlassian|jira|confluence|external|team)/i.test(f.name))
      .map((f) => `${f.name}(${f.args.map((a) => a.name).join(', ')})`)
      .sort();
  } catch (e) {
    result.errors.push(`introspection: ${e.message}`);
  }
  try {
    await db.ensureSchema();
    await db.audit.record({ actor: context.accountId, action: 'graph_check', detail: { ok: !result.errors.length } });
    result.notes.push('Forge SQL schema ready.');
  } catch (e) {
    result.errors.push(`sql: ${e.message}`);
  }
  return result;
});

export const resolver = r.getDefinitions();

// ---- Day 2/3 stubs (deployable now, implemented later) ----
export async function onIssueCreated(event) {
  console.log('[already-done] issue created', event?.issue?.key);
}
export async function onPageCreated(event) {
  console.log('[already-done] page created', event?.content?.id);
}
const notYet = (name) => async () => ({ status: 'not_implemented', message: `${name} arrives on Day 2/3.` });
export const findPriorWork = notYet('find-prior-work');
export const draftRefresh = notYet('draft-refresh');
export const publishRefresh = notYet('publish-refresh');
