#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export GIT_OPTIONAL_LOCKS=0
version=${1:?Usage: scripts/prepare-release.sh v1.0.0}
scripts/release-notes.sh "$version" --validate
if git show-ref --verify --quiet "refs/tags/$version"; then echo "Tag 已存在" >&2; exit 1; fi
[[ $(git branch --show-current) == main ]] || { echo "请在 main 执行" >&2; exit 1; }
dirty=$(git status --porcelain)
[[ -z $dirty ]] || { echo "工作区不干净" >&2; exit 1; }
head=$(git rev-parse HEAD)
remote=$(git rev-parse --verify origin/main)
[[ $head == "$remote" ]] || { echo "main 与 origin/main 不一致" >&2; exit 1; }
scripts/release-notes.sh "$version"
if [[ -f site/changelog.json ]]; then echo "请核对 site/changelog.json"; else echo "当前无 site/changelog.json，请核对发布说明"; fi
printf '人工确认后执行\ngit tag -a %s -m "Release %s" && git push origin %s\n' "$version" "$version" "$version"
