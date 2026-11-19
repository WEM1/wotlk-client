#!/usr/bin/env bash
# Decompiled C of Wow.exe functions from the Ghidra project (see tools/re/Decompile.py).
# Usage: tools/re/decompile.sh <hex> [<hex> | callers:<hex> ...] > out.c
set -euo pipefail
GHIDRA="${GHIDRA:-C:\\Users\\Robin\\tools\\ghidra_11.0.1_PUBLIC}"
PROJECTS="${GHIDRA_PROJECTS:-C:\\Users\\Robin\\tools\\ghidra-projects}"
here="$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)"
out="$(mktemp)"
DECOMPILE_OUT="$(cygpath -w "$out" 2>/dev/null || echo "$out")" \
  cmd //c "$GHIDRA\\support\\analyzeHeadless.bat $PROJECTS wow335 -process Wow.exe -noanalysis -readOnly -scriptPath $here -postScript Decompile.py $*" > /dev/null 2>&1
cat "$out"
rm -f "$out"
