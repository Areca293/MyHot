#!/usr/bin/env bash
# Sourced before checkout so that switching versions cannot change a running deployment.
die() { echo "$*" >&2; exit 1; }
space() {
  local kb
  kb=$(awk 'END {print $4}')
  [[ $kb =~ ^[0-9]+$ && $kb -ge 2097152 ]] || die "$1 可用空间不足 2 GiB 或无法读取"
}
compose() { docker compose "$@"; }
backup_db() (
  local partial dump
  partial=$(mktemp "$dir/pre-deploy-$stamp-XXXXXX")
  trap 'rm -f -- "$partial"' EXIT
  dump="$partial-${current:0:12}.dump"
  compose exec -T db pg_dump -U aihot --format=custom --compress=6 aihot > "$partial"
  compose exec -T db pg_restore --list < "$partial" >/dev/null
  mv "$partial" "$dump"
  echo "已验证 $dump"
  local copies=("$dir"/pre-deploy-*.dump) i
  for ((i=0;i<${#copies[@]}-5;i++)); do rm -- "${copies[i]}"; done
)
check_schema() {
  local file sql_text changes blocked=false destructive=false
  changes=$(git diff --no-renames --name-status "$current" "$target" -- 'database/migrations/*.sql' 'modules/*/migrations/*.sql')
  [[ -n $changes ]] || { echo "无迁移差异"; return; }
  printf '迁移差异（当前 → 目标）\n%s\n' "$changes"
  while IFS=$'\t' read -r status file; do
    case $status in
      A) sql_text=$(git show "$target:$file") ;;
      D)
        [[ $mode == rollback ]] || die "目标缺少现有迁移，请改用 rollback.sh"
        grep -Fxq -- "${file##*/}" <<< "$applied" || continue
        blocked=true
        sql_text=$(git show "$current:$file") ;;
      *) die "已有迁移被修改，需人工核对" ;;
    esac
    sql_text=$(tr '\n\r\t' '   ' <<< "$sql_text")
    if grep -Eiq '(^|[^a-z_])(alter|drop|truncate|delete|update|rename)[[:space:]]' <<< "$sql_text"; then
      echo "$file 可能改变数据或结构，回滚时需同步恢复数据库"
    fi
    if grep -Eiq '(^|[^a-z_])(drop[[:space:]]+(table|column|schema)|truncate|rename|delete[[:space:]]+from)' <<< "$sql_text"; then
      destructive=true
    fi
  done <<< "$changes"
  if $blocked; then
    echo "数据库领先。仅确认向后兼容后可用 --allow-schema-ahead。破坏性变更须先将发布前 .dump 恢复到空库并核验，再回滚。" >&2
    if $destructive || ! $allow; then die "拒绝代码回滚"; fi
  fi
}
verify_release() {
  local base=http://127.0.0.1:3000 i health
  for ((i=0;i<60;i++)); do
    if curl -fs --max-time 4 "$base/healthz" >/dev/null &&
       curl -fs --max-time 4 "$base/api/readyz" | grep -q '"ok":true' &&
       health=$(curl -fs --max-time 4 "$base/api/health") &&
       [[ $health == *'"db":"ok"'* && $health == *"\"release\":\"$target\""* ]]; then
      if command -v node >/dev/null; then
        node scripts/smoke.ts --base "$base"
      else
        compose run --rm --no-deps --entrypoint node setup scripts/smoke.ts --base http://web:3000
      fi
      return
    fi
    sleep 2
  done
  die "健康检查未通过，期望 release=$target"
}
deploy_version() {
  local mode=$1 ref='' dry=false skip=false allow=false https=false
  local dir=.data/releases current target stamp applied running history
  shift
  while (($#)); do
    case "$mode:$1" in
      release:--ref|rollback:--to) ref=${2:?missing ref}; shift ;;
      *:--https) https=true ;;
      *:--dry-run) dry=true ;;
      release:--skip-backup) skip=true; echo '警告：跳过发布前备份！' >&2 ;;
      rollback:--allow-schema-ahead) allow=true ;;
      *) die "不支持的参数 $1" ;;
    esac
    shift
  done
  umask 077
  export GIT_OPTIONAL_LOCKS=0
  [[ -f .env ]] || die '缺少 .env'
  local dirty
  dirty=$(git status --porcelain)
  [[ -z $dirty ]] || die '工作区不干净'
  current=$(git rev-parse HEAD)
  history="$dir/history.log"
  if [[ -z $ref ]]; then
    if [[ $mode == rollback ]]; then
      [[ -f $history ]] || die '请指定 --to'
      ref=$(awk -v sha="$current" '$2=="success" && $3!=sha {last=$3} END {print last}' "$history")
      [[ -n $ref ]] || die '没有上个成功版本，请指定 --to'
    else
      ref=origin/main
    fi
  fi
  [[ $ref =~ ^[a-zA-Z0-9_][a-zA-Z0-9._+/-]*$ && $ref != *..* ]] || die '无效 ref'
  df -Pk / | space /
  df -Pk . | space .
  compose exec -T db df -Pk /var/lib/postgresql/data | space PGDATA
  running=$(compose --profile https ps --status running --services)
  if grep -Fxq caddy <<< "$running"; then https=true; fi
  echo "启用 --profile https: $https"
  applied=$(compose exec -T db psql -XAt -v ON_ERROR_STOP=1 -U aihot -d aihot -c 'SELECT name FROM schema_migrations')
  local count
  count=$(awk 'NF {n++} END {print n+0}' <<< "$applied")
  if ! $dry; then git fetch origin; fi
  if [[ $mode == release && ! $ref =~ ^[0-9a-f]{40}$ ]] && git show-ref --verify --quiet "refs/remotes/origin/$ref"; then ref="origin/$ref"; fi
  target=$(git rev-parse --verify "$ref^{commit}") || die "找不到目标，演练前请先 git fetch origin"
  if [[ $ref =~ ^[0-9a-f]{40}$ && $ref != "$target" ]]; then die 'SHA 不匹配'; fi
  echo "$mode $current → ${target}，已应用 $count 条迁移"
  check_schema
  if $dry; then
    echo "dry-run: 备份(跳过=$skip) → checkout → build → stop → setup → up → 健康检查与 smoke"
    return
  fi
  mkdir -p "$dir"
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  echo "$stamp start $current $count $mode $target" >> "$history"
  if ! $skip; then backup_db; fi
  git checkout --detach "$target"
  export AIHOT_RELEASE="$target"
  compose build
  compose stop api media worker web
  compose run --rm setup
  if $https; then compose --profile https up -d; else compose up -d; fi
  verify_release
  echo "$(date -u +%Y%m%dT%H%M%SZ) success $target $mode" >> "$history"
  echo "已验证 release=$target"
}
