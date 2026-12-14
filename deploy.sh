#!/usr/bin/env bash
# Deploys and installs all three apps from your Mac's own Terminal.
#   bash deploy.sh          → register (if needed), deploy dev + production, install on the demo site
#   bash deploy.sh --fresh  → also install the production apps on the fresh test site and seed it
# Safe to re-run: registered apps stay registered, installs are upgraded instead of duplicated.
# Everything is logged to deploy.log so Claude can read what happened.
set -uo pipefail
cd "$(dirname "$0")"
ROOT=$(pwd)
exec > >(tee "$ROOT/deploy.log") 2>&1

DEMO=one-atlas-imoi.atlassian.net
FRESH=jenish-cg-fresh.atlassian.net
SPACE_ID=d33d014f-799b-497e-8514-d886862a498a   # Developer Space "Codegeist 2026"
FRESH_MODE=0; [ "${1:-}" = "--fresh" ] && FRESH_MODE=1

step() { printf '\n== %s\n' "$1"; }
die() { printf '\nSTOPPED: %s\n' "$1"; exit 1; }

step "Node.js (Forge CLI needs 22 or newer)"
major() { node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/'; }
if [ "$(major || echo 0)" -lt 22 ] 2>/dev/null || ! command -v node >/dev/null; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    . "$NVM_DIR/nvm.sh"
    nvm install 22 >/dev/null && nvm use 22 >/dev/null || die "nvm could not install Node 22"
  elif command -v brew >/dev/null; then
    brew install node@22 && export PATH="$(brew --prefix node@22)/bin:$PATH"
  else
    die "Node $(node -v 2>/dev/null) is too old. Install Node 22 from https://nodejs.org, then re-run."
  fi
fi
node -v

step "Forge CLI (installed in ~/.codegeist-forge, no sudo needed)"
TOOLS="$HOME/.codegeist-forge"
mkdir -p "$TOOLS"
if [ ! -x "$TOOLS/node_modules/.bin/forge" ]; then
  npm install --prefix "$TOOLS" @forge/cli@latest --no-audit --no-fund --loglevel=error || die "Could not install the Forge CLI."
fi
FORGE="$TOOLS/node_modules/.bin/forge"
"$FORGE" --version
"$FORGE" settings set usage-analytics false >/dev/null 2>&1 || true

step "Credentials from .env"
[ -f .env ] || die ".env not found in $ROOT"
set -a; . ./.env; set +a
export FORGE_EMAIL="$ATLASSIAN_EMAIL" FORGE_API_TOKEN="$ATLASSIAN_API_TOKEN"
"$FORGE" whoami | tail -2 || die "Forge login failed: check ATLASSIAN_EMAIL / ATLASSIAN_API_TOKEN in .env"

step "Dependencies"
npm install --no-audit --no-fund --loglevel=error
for app in already-done earned-autonomy pii-shield; do
  (cd "apps/$app" && npm install --no-audit --no-fund --loglevel=error) || die "npm install failed in $app"
done
node scripts/sync-shared.mjs
npm test 2>&1 | grep -E "^# (pass|fail)"

register() { # app-folder "Display name"
  if grep -q 'REPLACE-WITH-forge-register' "apps/$1/manifest.yml"; then
    step "Register $2"
    (cd "apps/$1" && "$FORGE" register "$2" --developer-space-id "$SPACE_ID" --accept-terms --non-interactive) || die "register $2 failed"
  fi
  grep -m1 '  id:' "apps/$1/manifest.yml"
}
register pii-shield "PII Shield"
register earned-autonomy "Earned Autonomy"

deploy() { # app env
  step "Deploy $1 → $2"
  (cd "apps/$1" && "$FORGE" deploy --non-interactive -e "$2" --approve MAJOR_VERSION_RULE 2>&1 | grep -vE '^[[:space:]]*$|Press Ctrl' | tail -6) || die "deploy $1 $2 failed"
}

install() { # app env site product
  step "Install $1 ($2) on $3 [$4]"
  (cd "apps/$1" && ("$FORGE" install -e "$2" -s "$3" -p "$4" --confirm-scopes --non-interactive 2>&1 || "$FORGE" install --upgrade -e "$2" -s "$3" -p "$4" --confirm-scopes --non-interactive 2>&1) | grep -E '✔|rror|already' | head -3)
}

for app in already-done pii-shield earned-autonomy; do
  deploy "$app" development
  deploy "$app" production
done

install already-done development "$DEMO" jira
install pii-shield development "$DEMO" jira
install pii-shield development "$DEMO" confluence
install earned-autonomy development "$DEMO" jira

if [ "$FRESH_MODE" = 1 ]; then
  install already-done production "$FRESH" jira
  install already-done production "$FRESH" confluence
  install pii-shield production "$FRESH" jira
  install pii-shield production "$FRESH" confluence
  install earned-autonomy production "$FRESH" jira
  step "Seed the fresh site"
  SITE="https://$FRESH" node apps/earned-autonomy/seed/seed.mjs | tail -3
  SITE="https://$FRESH" node apps/pii-shield/seed/seed.mjs | tail -3
fi

step "DONE"
echo "Tell Claude: deploy done (the log is in deploy.log)."
