#!/bin/bash
# Mac reader mirror. The SSH key is restricted to the server's export command.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
state="$PWD/.data/contabo-20261221"
mirror="$state/pull"
mkdir -p "$mirror"
shlock -f "$mirror/lock" -p $$ || exit 0
tmp=$(mktemp -d "$mirror/run.XXXXXXXX")
sql() { docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -AtqU aihot -d "$1" -c "$2"; }
stop_readers() { docker compose stop web api media; }
start_readers() { docker compose up -d --wait --wait-timeout 120 --no-deps api media web; }
swap() {
  sql postgres "BEGIN; ALTER DATABASE aihot RENAME TO $1; ALTER DATABASE $2 RENAME TO aihot; COMMIT;"
}
finish() {
  rc=$?
  trap - EXIT INT TERM
  set +e
  if [[ -e "$mirror/switching" ]]; then
    echo "Restoring previous local database"
    stop_readers
    if [[ "$(sql postgres "select oid from pg_database where datname='aihot'")" == "$(cat "$mirror/switching")" ]]; then
      swap myhot_pull_stage myhot_pull_previous || { echo "Rollback failed, previous database retained"; exit 1; }
    fi
    start_readers && rm -f "$mirror/switching"
  fi
  rm -rf -- "$tmp"
  rm -f "$mirror/lock"
  echo "$(date -u) exit=$rc"
  exit "$rc"
}
trap finish EXIT
trap 'exit 1' INT TERM
echo "$(date -u) starting mirror"
[[ "$(docker context show)" == desktop-linux || "$(docker context show)" == default ]]
[[ -z "${DOCKER_HOST:-}" ]]
[[ "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" == unix://* ]]
running=$(docker compose --profile manual-worker ps --status running --services)
if grep -qx worker <<< "$running"; then
  echo "Local worker is running, refusing to replace its data" >&2
  exit 1
fi
docker compose up -d --wait db
[[ ! -e "$mirror/switching" ]] || exit 1
ssh -T -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=15 -o ServerAliveInterval=20 \
  -o ServerAliveCountMax=3 -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$state/known_hosts" \
  -i "$state/mirror" myhot@62.171.167.52 export </dev/null |
  tar xf - -C "$tmp" SHA256SUMS mirror.dump files.tgz
(cd "$tmp"; shasum -a 256 -c SHA256SUMS; gzip -t files.tgz)
sql postgres "DROP DATABASE IF EXISTS myhot_pull_stage"
sql postgres "CREATE DATABASE myhot_pull_stage TEMPLATE template0"
docker compose exec -T db pg_restore -U aihot --no-acl --no-owner --exit-on-error -d myhot_pull_stage < "$tmp/mirror.dump"
counts="select (select count(*) from articles),(select count(*) from publications),(select count(*) from reports where kind='daily'),(select max(key) from reports where kind='daily'),(select count(*) from admin_sessions),(select count(*) from pgboss.job),(select count(*) from pgboss.schedule)"
summary=$(sql myhot_pull_stage "$counts")
echo "Restored $summary"
IFS='|' read -r articles published daily latest sessions jobs schedules <<< "$summary"
[[ "$articles" -gt 0 && "$published" -gt 0 && "$daily" -gt 0 && "$sessions,$jobs,$schedules" == 0,0,0 ]]
[[ "$latest" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]
local_schema=$(sql aihot "select md5(string_agg(name,',' order by name)) from schema_migrations")
remote_schema=$(sql myhot_pull_stage "select md5(string_agg(name,',' order by name)) from schema_migrations")
[[ -n "$local_schema" && "$local_schema" == "$remote_schema" ]]
# Only add new content-addressed uploads and UUID screenshots. Never replace a live attachment.
docker compose run --rm --no-deps -T setup sh -ec '
  stage=$(mktemp -d)
  trap '\''rm -rf "$stage"'\'' EXIT
  tar xzf - -C "$stage"
  for dir in uploads feedback-screenshots; do
    test -d "$stage/$dir" || continue
    mkdir -p "/data/$dir"
    for src in "$stage/$dir"/*; do
      test -f "$src" || continue
      dest="/data/$dir/${src##*/}"
      if test -e "$dest"; then cmp "$src" "$dest"; else cp "$src" "$dest"; fi
    done
  done
' < "$tmp/files.tgz"
sql postgres "DROP DATABASE IF EXISTS myhot_pull_previous"
sql postgres "select oid from pg_database where datname='myhot_pull_stage'" > "$mirror/switching"
stop_readers
swap myhot_pull_previous myhot_pull_stage
docker compose run --rm --no-deps -T setup sh -ec 'rm -rf /data/snapshots /data/search-index'
start_readers
base=http://127.0.0.1:3000
curl -fsS --max-time 20 "$base/api/readyz" >/dev/null
curl -fsS --max-time 20 "$base/api/v1/items?mode=all&limit=1" | node -e 'if(!JSON.parse(require("fs").readFileSync(0)).items[0]?.id) process.exit(1)'
curl -fsS --max-time 20 "$base/api/v1/dailies/latest" | node -e 'if(JSON.parse(require("fs").readFileSync(0)).report.date!==process.argv[1]) process.exit(1)' "$latest"
rm -f "$mirror/switching"
printf '%s %s\n' "$(date -u)" "$summary" > "$mirror/last-success"
