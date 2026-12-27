#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
repo=Areca293/MyHot
dry=false
while (($#)); do
  case $1 in
    --repo) repo=${2:?missing owner/repo}; shift 2 ;;
    --dry-run) dry=true; shift ;;
    *) echo "Usage: $0 [--repo owner/repo] [--dry-run]" >&2; exit 2 ;;
  esac
done
[[ $repo =~ ^[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+$ ]] || exit 2
if ! $dry; then gh auth status --hostname github.com >/dev/null 2>&1 || { echo "Run gh auth login first" >&2; exit 1; }; fi
# JSON is a YAML subset. Read only data, without evaluating shell fragments.
node -e 'for (const {name,color,description} of JSON.parse(require("fs").readFileSync(".github/labels.yml","utf8"))) console.log([name,color,description].join("\t"))' |
while IFS=$'\t' read -r name color description; do
  args=(label create "$name" --force --repo "$repo" --color "$color" --description "$description")
  if $dry; then printf 'gh'; printf ' %s' "${args[@]}"; printf '\n'; else gh "${args[@]}"; fi
done
