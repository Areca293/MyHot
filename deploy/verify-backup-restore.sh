#!/usr/bin/env bash
set -euo pipefail
umask 077
dump='' files='' source_type=docker
while (($#)); do
  case $1 in
    --dump) dump=${2:?missing dump} ;;
    --files) files=${2:?missing files} ;;
    --source) source_type=${2:?missing source} ;;
    *) echo "Usage: $0 --dump PATH [--files PATH] [--source docker|local]" >&2; exit 2 ;;
  esac
  shift 2
done
[[ -f $dump && ( -z $files || -f $files ) ]] || { echo "FAIL 归档不存在"; exit 1; }
case $source_type in
  docker) pg() { docker compose exec -T -e PGUSER=aihot db "$@"; } ;;
  local) pg() { "$@"; } ;;
  *) exit 2 ;;
esac
drill="myhot_drill_$(openssl rand -hex 10)_restore_test"
[[ $drill =~ ^myhot_drill_[0-9a-f]{20}_restore_test$ ]] || exit 1
scratch=$(mktemp -d)
created=false
cleanup() {
  rc=$?
  trap - EXIT
  if $created; then pg dropdb "$drill" || rc=1; fi
  rm -rf -- "$scratch" || rc=1
  if ((rc)); then echo "FAIL $drill"; else echo "PASS $drill 已清理"; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
pg pg_restore --list < "$dump" > /dev/null
echo 'PASS 归档目录'
pg createdb -T template0 "$drill"
created=true
pg pg_restore --no-acl --no-owner --exit-on-error -d "$drill" < "$dump"
pg psql -X -v ON_ERROR_STOP=1 -d "$drill" <<'SQL'
SELECT (SELECT count(*) FROM schema_migrations) AS migrations,
       (SELECT count(*) FROM sources) AS sources,
       (SELECT count(*) FROM articles) AS articles,
       (SELECT count(*) FROM publications) AS publications,
       (SELECT count(*) FROM reports) AS reports,
       (SELECT count(*) FROM settings) AS settings,
       (SELECT max(discovered_at) FROM articles) AS last_article,
       (SELECT max(key) FROM reports WHERE kind='daily') AS last_daily;
SQL
echo 'PASS 数据库恢复与核心表读取'
if [[ -n $files ]]; then
  gzip -t < "$files"
  tar -xzf - -C "$scratch" < "$files"
  n=$(find "$scratch" -type f | wc -l)
  ((n > 0)) || { echo "FAIL 附件包为空"; exit 1; }
  echo "PASS 附件数 $n"
fi
