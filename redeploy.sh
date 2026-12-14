#!/usr/bin/env bash
# Redeploys ONE app to development (and production with --prod), e.g.:
#   bash redeploy.sh earned-autonomy
# Log: redeploy.log
set -uo pipefail
cd "$(dirname "$0")"; ROOT=$(pwd)
exec > >(tee "$ROOT/redeploy.log") 2>&1
APP="${1:?usage: bash redeploy.sh <already-done|pii-shield|earned-autonomy> [--prod]}"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"; [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" && nvm use 22 >/dev/null
FORGE="$HOME/.codegeist-forge/node_modules/.bin/forge"
set -a; . ./.env; set +a
export FORGE_EMAIL="$ATLASSIAN_EMAIL" FORGE_API_TOKEN="$ATLASSIAN_API_TOKEN"
node scripts/sync-shared.mjs >/dev/null
cd "apps/$APP"
for env in development $([ "${2:-}" = "--prod" ] && echo production); do
  echo "== Deploy $APP → $env"
  "$FORGE" deploy --non-interactive -e "$env" --approve MAJOR_VERSION_RULE 2>&1 | grep -E "✔|rror|Deployed" || true
done
echo "== DONE"
