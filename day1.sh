#!/usr/bin/env bash
# Day 1 in one go: Forge CLI → login → demo site → deploy + install App 1 → seed all 3 apps.
# Safe to re-run: every step skips what is already done.
# It stops only where you must act: forge login (your API token), install scope approval,
# and the seed credentials (written to .env with owner-only permissions).
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(pwd)
step() { printf '\n\033[1;34m== %s\033[0m\n' "$1"; }
fail() { printf '\n\033[1;31m%s\033[0m\n' "$1"; exit 1; }

step "1/7 Node.js"
command -v node >/dev/null || fail "Node.js is not installed. Install Node 22 (e.g. 'brew install node@22' or nvm), then re-run."
major=$(node -p 'process.versions.node.split(".")[0]')
[ "$major" -ge 20 ] || fail "Node $major found; Forge needs 20+ (22 recommended)."
echo "node $(node -v)"

step "2/7 Forge CLI"
if ! command -v forge >/dev/null; then npm install -g @forge/cli@latest; fi
forge --version
forge settings set usage-analytics false >/dev/null 2>&1 || true

step "3/7 Forge login"
if forge whoami >/dev/null 2>&1; then
  forge whoami
else
  echo "Create an API token at https://id.atlassian.com/manage-profile/security/api-tokens"
  echo "then enter your Atlassian email and paste the token when asked."
  forge login
fi

step "4/7 Demo site (Enterprise Jira, Confluence, JSM + Rovo; 90 days)"
# First run can print 'Status: FAILED' while still creating the site; running again shows the URL.
provision_out=$(forge site provision 2>&1 || true)
echo "$provision_out"
SITE=$(printf '%s\n' "$provision_out" | grep -Eo 'https://[A-Za-z0-9.-]+\.atlassian\.net' | head -1 || true)
if [ -z "$SITE" ]; then
  sleep 20
  provision_out=$(forge site provision 2>&1 || true)
  echo "$provision_out"
  SITE=$(printf '%s\n' "$provision_out" | grep -Eo 'https://[A-Za-z0-9.-]+\.atlassian\.net' | head -1 || true)
fi
if [ -z "$SITE" ]; then
  read -r -p "Couldn't read the site URL. Paste it (https://….atlassian.net): " SITE
fi
SITE=${SITE%/}
echo "Site: $SITE"

step "5/7 Install dependencies"
npm install --no-audit --no-fund
(cd apps/already-done && npm install --no-audit --no-fund)

step "6/7 Register, deploy and install App 1 (Already Done)"
cd "$ROOT/apps/already-done"
if grep -q 'REPLACE-WITH-forge-register' manifest.yml; then
  forge register "Already Done"
fi
npm run deploy
echo "Approve the requested scopes when asked (Teamwork Graph scopes need an org admin; on your demo site that's you)."
forge install --demo-site --product jira || forge install --upgrade --demo-site --product jira
forge install --demo-site --product confluence || forge install --upgrade --demo-site --product confluence
cd "$ROOT"

step "7/7 Seed demo data for all three apps"
if [ ! -f .env ] || ! grep -q '^ATLASSIAN_API_TOKEN=.\+' .env; then
  read -r -p "Atlassian email for seeding: " SEED_EMAIL
  read -r -s -p "API token (same kind as forge login; hidden): " SEED_TOKEN; echo
  umask 077
  printf 'SITE=%s\nATLASSIAN_EMAIL=%s\nATLASSIAN_API_TOKEN=%s\n' "$SITE" "$SEED_EMAIL" "$SEED_TOKEN" > .env
  echo "Saved .env (readable only by you; git-ignored)."
fi
npm run seed:already-done
npm run seed:earned-autonomy
npm run seed:pii-shield || echo "PII Shield seed failed — see message above (usually: create JSM projects CLIN/FINS in the UI, then re-run this script)."

step "Done — now prove the Teamwork Graph works"
cat <<EOF
1. Open $SITE/jira/software/projects/ADW/boards (or Projects → "Already Done — Work")
2. Open any issue → "Already done?" panel → "Run Teamwork Graph check"
3. Expect: green "Graph says: Already Done is connected", "Forge SQL schema ready.",
   and a list of curated query fields. Send that list (or any red error) back to Claude.
Logs if needed:  cd apps/already-done && forge logs -e development --since 15m
EOF
