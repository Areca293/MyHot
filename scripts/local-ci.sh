#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DATABASE_URL:?Set DATABASE_URL to a disposable database ending in _test or _ci}"
: "${MIGRATION_BASE:=origin/codex/myhot}"
node -e 'const u = new URL(process.env.DATABASE_URL); if (!(["postgres:", "postgresql:"].includes(u.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) && /_(test|ci)$/.test(u.pathname) && !u.searchParams.has("host") && !u.searchParams.has("port"))) { console.error("Use a local disposable DATABASE_URL ending in _test or _ci"); process.exit(1); }'

ci_temp=$(mktemp -d "${TMPDIR:-/tmp}/myhot-local-ci.XXXXXX")
case "$(uname -s)" in
  Darwin) browser_cache="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/Library/Caches/ms-playwright}" ;;
  *) browser_cache="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}" ;;
esac
cleanup() {
  if [[ -n "${api_pid:-}" ]]; then kill "$api_pid" 2>/dev/null || true; wait "$api_pid" 2>/dev/null || true; fi
  if [[ -n "${web_pid:-}" ]]; then kill "$web_pid" 2>/dev/null || true; wait "$web_pid" 2>/dev/null || true; fi
}
trap cleanup EXIT
# Keep developer credentials and provider settings out of all test processes.
run_ci() {
  env -i PATH="$PATH" HOME="$ci_temp" TMPDIR="${TMPDIR:-/tmp}" CI=true DATABASE_URL="$DATABASE_URL" \
    PLAYWRIGHT_BROWSERS_PATH="$browser_cache" \
    AIHOT_CREDENTIALS_DIR="$ci_temp/credentials" AIHOT_DATA_DIR="$ci_temp/data" \
    SITE_URL=http://127.0.0.1:34324 API_BASE_URL=http://127.0.0.1:34323 API_PORT=34323 WEB_PORT=34324 \
    SESSION_SECRET=ci-session-secret-0123456789abcdef IMG_PROXY_SIGN_SECRET=ci-img-secret-0123456789abcdef \
    INDEXNOW_SUBMIT_ENABLED=false BAIDU_PUSH_ENABLED=false FEISHU_ENABLED=false \
    FEISHU_CONTENT_PUSH_ENABLED=false DINGTALK_CONTENT_PUSH_ENABLED=false "$@"
}
run_ci node scripts/check-migrations.ts --base "$MIGRATION_BASE"
run_ci npm run typecheck
run_ci npm run build -w @aihot/web
run_ci npm test
run_ci npm run test:web
run_ci env COLLECT_ENABLED=false MODEL_CALLS_ENABLED=false node apps/api/src/main.ts > "$ci_temp/api.log" 2>&1 & api_pid=$!
run_ci env COLLECT_ENABLED=false MODEL_CALLS_ENABLED=false NODE_ENV=production node apps/web/server.ts > "$ci_temp/web.log" 2>&1 & web_pid=$!
for ((i=0;i<60;i++)); do
  if curl -fsS -o /dev/null http://127.0.0.1:34324/api/health; then break; fi
  sleep 1
done
run_ci node scripts/smoke.ts --base http://127.0.0.1:34324
run_ci node scripts/mcp-check.ts http://127.0.0.1:34324/api/mcp
