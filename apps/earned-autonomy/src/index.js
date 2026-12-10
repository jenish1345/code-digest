// Backend entry point. Day 1: schema + health check. Every manifest function key is exported.
import Resolver from '@forge/resolver';
import { sql, migrationRunner } from '@forge/sql';
import { createDb } from './shared/db.js';
import { migrations } from './db/migrations.js';

const db = createDb({ sql, migrationRunner, migrations });
const r = new Resolver();

r.define('health', async ({ context }) => {
  try {
    await db.ensureSchema();
    await db.audit.record({ actor: context.accountId, action: 'health_check' });
    return { ok: true, message: 'Forge SQL schema ready.' };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

export const resolver = r.getDefinitions();

const notYet = (name) => async () => ({ status: 'not_implemented', message: `${name} is not built yet.` });
export const getTrustScore = notYet('getTrustScore');
export const draftChange = notYet('draftChange');
export const gradeChange = notYet('gradeChange');
export const requestHumanReview = notYet('requestHumanReview');
