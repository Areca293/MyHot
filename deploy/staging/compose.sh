#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ -f deploy/staging/.env.staging ]] || { echo "请先创建独立的 .env.staging"; exit 1; }
[[ -z ${DOCKER_HOST:-} && $(docker context inspect --format '{{.Endpoints.docker.Host}}') == unix://* ]] || { echo "只允许本机 Docker"; exit 1; }
exec env -i HOME="$HOME" PATH="$PATH" docker compose -p myhot-staging \
  -f docker-compose.yml -f deploy/staging/docker-compose.staging.yml --env-file deploy/staging/.env.staging "$@"
