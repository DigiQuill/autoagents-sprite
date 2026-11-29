#!/usr/bin/env bash
set -euo pipefail
app_dir=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$app_dir"
exec node --env-file-if-exists=.env src/server.mjs
