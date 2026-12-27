#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/deployment.sh
deploy_version rollback "$@"
