#!/bin/bash
# Builds the world server, db-import and authserver images for training: AzerothCore's playerbot fork
# (liyunfan1223/azerothcore-wotlk, branch Playerbot) with mod-playerbots, mod-ale (as the original
# containers have it) and the wotlk-web training module (server/mod-wotlk-training).
#
# The sources are cloned into .pb-build/ (git-ignored). The images are tagged
# wotlk-web/ac-worldserver:training and wotlk-web/ac-db-import:training; AzerothCore's own images
# stay as they were. server/up.sh runs them (server/up.sh --original goes back).
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
build="$here/.pb-build"
if [ ! -d "$build/.git" ]; then
  git clone --depth 1 --branch Playerbot https://github.com/liyunfan1223/azerothcore-wotlk.git "$build"
  git clone --depth 1 https://github.com/liyunfan1223/mod-playerbots.git "$build/modules/mod-playerbots"
  cp -r "E:/wow-azeroth-core/azerothcore-wotlk/modules/mod-ale" "$build/modules/" && rm -rf "$build/modules/mod-ale/.git"
fi
rm -rf "$build/modules/mod-wotlk-training"
cp -r "$here/server/mod-wotlk-training" "$build/modules/"
# Changes to mod-playerbots (server/patches/mod-playerbots-*.patch, made with `git add -N` and
# `git diff` in its checkout, so new files are in them): the checkout goes back to its commit first,
# then each patch applies once.
git -C "$build/modules/mod-playerbots" reset -q --hard
git -C "$build/modules/mod-playerbots" clean -qfd -- src
for patch in "$here"/server/patches/mod-playerbots-*.patch; do
  [ -e "$patch" ] || continue
  git -C "$build/modules/mod-playerbots" apply "$patch"
done
cd "$build"
for target in ${TARGETS:-worldserver db-import authserver}; do
  DOCKER_BUILDKIT=1 docker build -f apps/docker/Dockerfile --target "$target" -t "wotlk-web/ac-$target:training" . > "build-$target.log" 2>&1 \
    || { grep -n "error:" "build-$target.log" | head -40; tail -5 "build-$target.log"; exit 1; }
  echo "built wotlk-web/ac-$target:training"
done
