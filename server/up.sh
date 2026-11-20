#!/bin/bash
# Recreates the world server container (project wotlk-browser-ac) on the training images, after
# running their db-import once (database updates of the playerbot fork and its module), or with
# --original on AzerothCore's own image and configuration again. The compose files and .env.acore
# it was made with are read, not changed. The browser clients are disconnected while it restarts.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
files=(-f "E:/wow-azeroth-core/azerothcore-wotlk/docker-compose.yml" -f "F:/wotlk-browser/docker-compose.acore.override.yml")
compose() { docker compose -p wotlk-browser-ac "${files[@]}" --env-file "F:/wotlk-browser/.env.acore" "$@"; }
if [ "${1:-}" = "--original" ]; then
  compose up -d --no-deps --force-recreate ac-authserver ac-worldserver
  exit 0
fi
files+=(-f "$here/server/docker-compose.training.yml")
[ "${1:-}" = "--no-import" ] || compose run --rm --no-deps ac-db-import
compose up -d --no-deps ac-authserver ac-worldserver
