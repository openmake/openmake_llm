#!/usr/bin/env bash
# Windows 앱 설치 파일 게시 —latest.json 의 windows 블록만 갱신한다(다른 블록 — macOS native·macos 등 값이 객체인
# 최상위 키 — 는 그대로 두고, 값이 객체가 아닌 최상위 키(구 Electron 필드)는 버린다).
#   사용법: bash scripts/publish-desktop-windows.sh [--allow-unsigned] <설치 파일 경로>
#   0.9.0 보다 높은 판은 옆에 이 파일의 서명이 든 SIGNATURES.json 이 있어야 한다. 없으면 멈춘다 — 서명 없이 게시하려면 --allow-unsigned.
#   설치 파일은 openmake/openmake_code 릴리스에서 받는다 — 절차는 scripts/env/README.md "데스크톱 앱 게시".
# 산출: $DESKTOP_UPDATE_DIR(기본 data/desktop-updates)/ 에 설치 파일 복사 + latest.json({ windows }) 갱신.
# 앱은 GET /api/desktop/latest 의 windows 블록으로 새 버전을 확인하고, 받은 파일의 sha256 을 대조한 뒤에만 설치한다.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="${DESKTOP_UPDATE_DIR:-$ROOT/data/desktop-updates}"
ALLOW_UNSIGNED=""
if [ "${1:-}" = "--allow-unsigned" ]; then ALLOW_UNSIGNED="$1"; shift; fi
[ $# -eq 1 ] || { echo "사용법: bash scripts/publish-desktop-windows.sh [--allow-unsigned] <설치 파일 경로>"; exit 1; }
EXE="$1"
[ -f "$EXE" ] || { echo "설치 파일 없음: $EXE"; exit 1; }
FILE="$(basename "$EXE")"
[[ "$FILE" =~ ^OpenMake-Companion-Setup-[A-Za-z0-9.-]+\.exe$ ]] || { echo "OpenMake-Companion-Setup-*.exe 만 게시할 수 있습니다: $FILE"; exit 1; }
VERSION="$(echo "$FILE" | sed -E 's/OpenMake-Companion-Setup-([0-9.]+)\.exe/\1/')"
SHA=$(shasum -a 256 "$EXE" | awk '{print $1}')
# 복사 전에 본다 — 서명이 있어야 하는 판인데 없거나, 옆의 SIGNATURES.json 이 이 파일과 맞지 않으면 여기서 멈춘다.
SIGNED="$(node "$ROOT/scripts/desktop-signature.mjs" "$EXE" "$VERSION" "$SHA" ${ALLOW_UNSIGNED:+"$ALLOW_UNSIGNED"})"
mkdir -p "$DIR"
cp "$EXE" "$DIR/$FILE"

VERSION="$VERSION" FILE="$FILE" SHA="$SHA" SIGNED="$SIGNED" MANIFEST="$DIR/latest.json" node -e '
const fs = require("fs");
const { VERSION, FILE, SHA, SIGNED, MANIFEST } = process.env;
let prev = {};
try { prev = JSON.parse(fs.readFileSync(MANIFEST, "utf8")); } catch { /* 첫 게시 */ }
const next = {};
for (const [key, value] of Object.entries(prev && typeof prev === "object" ? prev : {})) if (value && typeof value === "object" && !Array.isArray(value)) next[key] = value;
next.windows = { version: VERSION, file: FILE, sha256: SHA, ...JSON.parse(SIGNED) };
fs.writeFileSync(MANIFEST, JSON.stringify(next) + "\n");
'
echo "게시됨(windows): v$VERSION → $DIR/$FILE"
cat "$DIR/latest.json"
