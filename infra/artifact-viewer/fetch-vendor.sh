#!/usr/bin/env bash
# 뷰어 오리진에 self-host 할 라이브러리 + bootstrap.js 를 data/vendor 에 준비.
# 외부 CDN 0 (라이브러리를 뷰어 오리진에서 직접 서빙) 을 위해 1회 다운로드.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# 기본값은 백엔드(config/artifact-viewer.ts)·docker-compose.yml 과 같은 <repo>/data/artifact-viewer
DATA_DIR="${ARTIFACT_VIEWER_DATA_DIR:-$HERE/../../data/artifact-viewer}"
VENDOR="$DATA_DIR/vendor"

# marked 는 판과 sha256 을 고정한다. 버전 없는 주소는 marked.min.js 가 패키지 루트에 있던 마지막 판(15.x — 16 부터
# lib/ 로 옮겨졌다)을 주고, 판이 바뀌면 bootstrap.js 의 취소선 규칙(물결표 두 개만)을 시험한 판과 달라진다.
# 올릴 때는 루트 package.json 의 devDependencies.marked 와 함께 바꾼다 — viewer-markdown.test.mjs 가 셋을 맞춰 본다.
MARKED_VERSION="15.0.12"
MARKED_SHA256="3e7e7d7feb3e5d58cb6c804f68ab5c24cc7e5eb6270fd6e5cbb9124739217d0c"

mkdir -p "$VENDOR"

fetch() { echo "  → $2"; curl -fsSL "$1" -o "$VENDOR/$2"; }

sha256_of() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# $1=url $2=파일 $3=sha256 — 받은 내용이 다르면 있던 파일을 그대로 두고 실패한다.
fetch_pinned() {
  local tmp="$VENDOR/.$2.download" got
  echo "  → $2 (sha256 확인)"
  curl -fsSL "$1" -o "$tmp" || { rm -f "$tmp"; return 1; }
  got="$(sha256_of "$tmp")"
  if [[ "$got" != "$3" ]]; then
    rm -f "$tmp"
    echo "✗ $2 의 sha256 이 다릅니다 — 기대 $3, 받은 것 $got ($1)" >&2
    return 1
  fi
  mv -f "$tmp" "$VENDOR/$2"
}

echo "라이브러리 다운로드 → $VENDOR"
fetch "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"            mermaid.min.js
fetch "https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"      chart.umd.min.js
fetch "https://unpkg.com/react@18/umd/react.production.min.js"                 react.production.min.js
fetch "https://unpkg.com/react-dom@18/umd/react-dom.production.min.js"         react-dom.production.min.js
fetch "https://unpkg.com/@babel/standalone/babel.min.js"                       babel.min.js
fetch_pinned "https://cdn.jsdelivr.net/npm/marked@$MARKED_VERSION/marked.min.js" marked.min.js "$MARKED_SHA256"

# 우리 렌더러 (repo SoT → vendor)
cp "$HERE/vendor/bootstrap.js" "$VENDOR/bootstrap.js"
echo "  → bootstrap.js (repo)"

echo "✓ vendor 준비 완료: $VENDOR"
