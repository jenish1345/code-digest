// Copies packages/shared/src into each app's src/shared/ so the Forge bundler sees plain
// local files (no workspace symlinks to resolve). Run before every `forge deploy`:
//   npm run sync-shared
// apps/*/src/shared/ is git-ignored: edit packages/shared/src, never the copies.
import { cpSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'packages', 'shared', 'src');
for (const app of readdirSync(join(root, 'apps'))) {
  const target = join(root, 'apps', app, 'src', 'shared');
  if (!existsSync(join(root, 'apps', app, 'manifest.yml'))) continue;
  rmSync(target, { recursive: true, force: true });
  cpSync(src, target, { recursive: true });
  console.log(`synced shared → apps/${app}/src/shared`);
}
