#!/usr/bin/env bash
set -euo pipefail
[[ $# == 1 && -r $1 && -f $1 ]] || { echo "Usage: $0 trusted.dump"; exit 2; }
sc="$(dirname "$0")/compose.sh"
# Refuse inherited project or volume names before starting or stopping anything.
port=$("$sc" --profile '*' config --format json | node -e '
  const c = JSON.parse(require("fs").readFileSync(0));
  const port = c.services.web.ports[0];
  const db = c.services.db;
  const volume = db.volumes.find(v => v.target === "/var/lib/postgresql/data");
  if (c.name !== "myhot-staging" || c.volumes[volume.source].name !== "myhot-staging_staging_db" ||
      db.environment.POSTGRES_DB !== "myhot_staging" || port.host_ip !== "127.0.0.1" || !/^\d+$/.test(port.published)) process.exit(1);
  console.log(port.published);
')
"$sc" build
"$sc" up -d --wait db
db() { "$sc" exec -T -e PGUSER=myhot_stage db "$@"; }
db pg_restore --list < "$1" >/dev/null
"$sc" --profile '*' stop worker web media api caddy
# Keep the previous staging database untouched until the new archive has restored and been scrubbed.
fresh="hydrate_$(openssl rand -hex 8)"
db createdb -T template0 "$fresh"
trap 'db dropdb --if-exists "$fresh"' EXIT
db pg_restore --no-acl --no-owner --exit-on-error -d "$fresh" < "$1"
db psql -X -v ON_ERROR_STOP=1 -d "$fresh" <<'SQL'
TRUNCATE admin_sessions;
DO $$
BEGIN
  IF to_regclass('pgboss.job') IS NOT NULL THEN TRUNCATE pgboss.job; END IF;
  IF to_regclass('pgboss.schedule') IS NOT NULL THEN TRUNCATE pgboss.schedule; END IF;
END $$;
DELETE FROM settings WHERE key LIKE 'webhook.event.%';
SQL
db psql -X -v ON_ERROR_STOP=1 -d postgres -c "BEGIN; ALTER DATABASE myhot_staging RENAME TO previous_$fresh; ALTER DATABASE $fresh RENAME TO myhot_staging; COMMIT;"
trap - EXIT
db dropdb "previous_$fresh"
"$sc" run --rm --no-deps setup
"$sc" up -d --wait --wait-timeout 180 api media web
node "$(dirname "$0")/../../scripts/smoke.ts" --base "http://127.0.0.1:$port"
