#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=${1:?version required}
num='(0|[1-9][0-9]*)'
id="($num|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)"
semver="^v$num\\.$num\\.$num(-$id(\\.$id)*)?(\\+[0-9A-Za-z-]+(\\.[0-9A-Za-z-]+)*)?$"
[[ $version =~ $semver ]] || { echo "无效 SemVer" >&2; exit 2; }
if [[ ${2:-} == --validate ]]; then exit 0; fi

previous=$(git describe --tags --abbrev=0 --match 'v[0-9]*.[0-9]*.[0-9]*' --exclude "$version" HEAD 2>/dev/null || true)
if [[ -n $previous ]]; then
  base=$previous
  range="$previous..HEAD"
else
  base=$(git hash-object -t tree /dev/null)
  range=HEAD
fi
echo "## 提交摘要（${previous:-首个版本} → ${version}，最近 50 条）"
git log -50 --no-merges --format='- %h %s' "$range"
echo "## 新增迁移"
files=$(git diff --no-renames --name-only --diff-filter=A "$base" HEAD -- 'database/migrations/*.sql' 'modules/*/migrations/*.sql')
risk=false
if [[ -n $files ]]; then
  while IFS= read -r file; do
    echo "- $file"
    sql_text=$(git show "HEAD:$file")
    if grep -Eiq '(^|[^a-z_])(alter|drop|truncate|delete|update|rename)([^a-z_]|$)' <<< "$sql_text"; then risk=true; fi
  done <<< "$files"
else echo "无"; fi
if $risk; then echo "可能含不可逆变更，先评审 SQL 并准备恢复备份。"; else echo "未发现明显破坏性语句，仍需人工核对。"; fi
echo "## .env.example 变更（只列变量名）"
git diff --stat "$base" HEAD -- .env.example
git diff -U0 "$base" HEAD -- .env.example | sed -nE 's/^([+-])#?[[:space:]]*([A-Z][A-Z0-9_]*)=.*/\1 \2/p' | sort -u
echo "## 部署"
printf '```bash\nAIHOT_RELEASE=%s deploy/release.sh --ref %s\n```\n' "$version" "$version"
echo "脚本将标签解析为 SHA，健康接口应返回 $(git rev-parse HEAD)。"
