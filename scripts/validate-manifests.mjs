// Offline manifest validation using the same @forge/manifest validators the Forge CLI uses
// (`forge lint` needs a login first; this doesn't). Usage: node scripts/validate-manifests.mjs
import { FullValidationProcessor } from '@forge/manifest';
import { readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
for (const app of readdirSync(join(root, 'apps'))) {
  const dir = join(root, 'apps', app);
  if (!existsSync(join(dir, 'manifest.yml'))) continue;
  process.chdir(dir); // validators resolve handlers/resources relative to the app
  const result = await new FullValidationProcessor({}).process(join(dir, 'manifest.yml'));
  const errors = result.errors ?? [];
  console.log(`${result.success ? 'OK  ' : 'FAIL'} ${app}`);
  for (const e of errors) console.log(`   ${e.level ?? 'error'} ${e.line ?? ''}:${e.column ?? ''} ${e.message}`);
  if (!result.success) failed++;
}
process.exit(failed ? 1 : 0);
