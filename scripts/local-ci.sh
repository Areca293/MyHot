#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DATABASE_URL:?Set DATABASE_URL to a disposable database ending in _test or _ci}"
: "${MIGRATION_BASE:=origin/main}"
node -e 'const u = new URL(process.env.DATABASE_URL); if (!(["postgres:", "postgresql:"].includes(u.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) && /_(test|ci)$/.test(u.pathname) && !u.searchParams.has("host") && !u.searchParams.has("port"))) { console.error("Use a local disposable DATABASE_URL ending in _test or _ci"); process.exit(1); }'

ci_temp=$(mktemp -d "${TMPDIR:-/tmp}/myhot-local-ci.XXXXXX")
case "$(uname -s)" in
  Darwin) browser_cache="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/Library/Caches/ms-playwright}" ;;
  *) browser_cache="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}" ;;
esac
api_pid=
web_pid=
cleanup() {
  if [[ -n "${api_pid:-}" ]]; then kill "$api_pid" 2>/dev/null || true; wait "$api_pid" 2>/dev/null || true; fi
  if [[ -n "${web_pid:-}" ]]; then kill "$web_pid" 2>/dev/null || true; wait "$web_pid" 2>/dev/null || true; fi
}
trap cleanup EXIT
# Keep developer credentials and provider settings out of all test processes.
# Launch env directly so $! belongs to the Node process after exec, not a wrapper shell.
# libpq and pg also need the local role when DATABASE_URL omits a username.
ci_env=(env -i PATH="$PATH" HOME="$ci_temp" USER="$(id -un)" TMPDIR="${TMPDIR:-/tmp}" CI=true DATABASE_URL="$DATABASE_URL"
  PLAYWRIGHT_BROWSERS_PATH="$browser_cache"
  AIHOT_CREDENTIALS_DIR="$ci_temp/credentials" AIHOT_DATA_DIR="$ci_temp/data"
  SITE_URL=http://127.0.0.1:34324 API_BASE_URL=http://127.0.0.1:34323 API_PORT=34323 WEB_PORT=34324
  SESSION_SECRET=ci-session-secret-0123456789abcdef IMG_PROXY_SIGN_SECRET=ci-img-secret-0123456789abcdef
  INDEXNOW_SUBMIT_ENABLED=false)
"${ci_env[@]}" node scripts/check-migrations.ts --base "$MIGRATION_BASE"
"${ci_env[@]}" npm run typecheck
"${ci_env[@]}" npm run build -w @aihot/web
"${ci_env[@]}" npm test
"${ci_env[@]}" npm run test:web
"${ci_env[@]}" COLLECT_ENABLED=false MODEL_CALLS_ENABLED=false node apps/api/src/main.ts > "$ci_temp/api.log" 2>&1 & api_pid=$!
"${ci_env[@]}" COLLECT_ENABLED=false MODEL_CALLS_ENABLED=false NODE_ENV=production node apps/web/server.ts > "$ci_temp/web.log" 2>&1 & web_pid=$!
# The API can be healthy before the web cache connects to its invalidation stream.
# Until then the origin intentionally serves uncompressed pages without cache hits.
for ((i=0;i<60;i++)); do
  if curl -fs --max-time 2 -o /dev/null http://127.0.0.1:34324/api/health &&
     curl -fs --max-time 2 http://127.0.0.1:34324/internal/metrics | grep -q '"ssr_cache_connected":true'; then break; fi
  sleep 1
done
if ((i == 60)); then
  echo "Timed out waiting for the local API and web cache. See $ci_temp/{api,web}.log" >&2
  exit 1
fi
"${ci_env[@]}" node scripts/smoke.ts --base http://127.0.0.1:34324
"${ci_env[@]}" node scripts/mcp-check.ts http://127.0.0.1:34324/api/mcp
