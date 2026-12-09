#!/usr/bin/env bash
# 뷰어 오리진에 self-host 할 라이브러리 + bootstrap.js 를 data/vendor 에 준비한다(외부 CDN 0 — 뷰어 오리진에서 서빙).
# 라이브러리는 전부 판과 sha256 을 고정한다. 이미 그 판(같은 sha256)이 있으면 받지 않고, 받은 내용이 다르거나 받지
# 못하면 있던 파일을 그대로 둔다. bootstrap.js(저장소 SoT)는 라이브러리 캐시 키(?v=)를 채워 라이브러리 실패와
# 상관없이 맞춘다. 하나라도 실패하면 끝에 exit 1.
# 'omk env update' 가 뷰어 환경(OMK_ARTIFACT_VIEWER=1, 또는 ARTIFACT_VIEWER_ENABLED=true 이고 vendor 폴더가 이미 있는 곳)에서
# 배포마다 부른다 — 고정 판이 그대로면 네트워크를 쓰지 않는다.
# 디자인 시스템 런타임(astryx-runtime.js·css — Astryx 를 import 하는 react 아티팩트용)은 받지 않고 이 저장소의
# node_modules 로 빌드한다(infra/artifact-runtime/build.mjs, 판은 package-lock 이 고정 — 네트워크 없음).
#   bash infra/artifact-viewer/fetch-vendor.sh           # 준비 (없거나 다른 파일만 받는다)
#   bash infra/artifact-viewer/fetch-vendor.sh --check   # 확인만 — 받지도 쓰지도 않는다. 고정 판과 다르면 exit 1
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# 기본값은 백엔드(config/artifact-viewer.ts)·docker-compose.yml 과 같은 <repo>/data/artifact-viewer
DATA_DIR="${ARTIFACT_VIEWER_DATA_DIR:-$HERE/../../data/artifact-viewer}"
VENDOR="$DATA_DIR/vendor"

CHECK=0
case "${1:-}" in
  "") ;;
  --check) CHECK=1 ;;
  *) echo "사용법: $0 [--check]" >&2; exit 2 ;;
esac

# 고정 판 — 주소의 판과 sha256(npm 패키지 안 그 파일의 sha256)을 함께 바꾼다. CDN 이 만들어 주는 파일(jsDelivr 의
# 자동 .min.js 등)은 바이트가 바뀔 수 있어 쓰지 않고 패키지에 든 파일만 받는다(chart.js 4.4.0 에는 chart.umd.min.js 가
# 없다 — 이미 압축된 dist/chart.umd.js 를 그 이름으로 둔다). /vendor 는 7일 캐시(nginx.conf)라 bootstrap.js 가
# 라이브러리를 ?v=<sha256 앞자리> 로 부른다 — 그 값은 아래 sha256 에서 나오므로 따로 올릴 번호가 없다(vkey).
MERMAID_VERSION="11.17.2"
MERMAID_SHA256="581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8"
CHARTJS_VERSION="4.4.0"
CHARTJS_SHA256="321e3a3fa98da4aaa957d10be57cbb514de0989eed8f9d726b5d05902cd01904"
REACT_VERSION="18.3.1"   # react·react-dom 은 같은 판이어야 한다
REACT_SHA256="d949f1c3687aedadcedac85261865f29b17cd273997e7f6b2bfc53b2f9d4c4dd"
REACT_DOM_SHA256="35f4f974f4b2bcd44da73963347f8952e341f83909e4498227d4e26b98f66f0d"
BABEL_VERSION="8.1.5"
BABEL_SHA256="3e74b35e2b1e4ce72d6e0a7434d8dcec06c51470d5a13c44cad60be3f2b8eb2e"
# marked 는 16 부터 패키지 루트의 marked.min.js 가 없어졌다 — 브라우저용은 이미 압축된 lib/marked.umd.js(전역 marked,
# 15 와 같은 UMD 머리)이고, chart.js 처럼 그 파일을 vendor 의 marked.min.js 이름으로 둔다(bootstrap.js·캐시 키 이름 그대로).
# bootstrap.js 의 취소선 규칙(물결표 두 개만)을 시험한 판이다. 올릴 때는 루트 package.json 의 devDependencies.marked 와
# 함께 바꾼다 — viewer-markdown.test.mjs 가 판·sha256·아래 주소의 파일 경로를 맞춰 본다(Dependabot 은 올리지 않는다).
MARKED_VERSION="18.4.0"
MARKED_SHA256="ab94b9fb8f0be18b3f0e3e25982653014149e36edde6a16367e327f10e273bdc"

sha256_of() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

FAILED=()
FETCHED=0
KEPT=0
PARTIAL=""
RUNTIME_TMP=""
trap '[[ -z "$PARTIAL" ]] || rm -f "$PARTIAL"; [[ -z "$RUNTIME_TMP" ]] || rm -rf "$RUNTIME_TMP"' EXIT

# 라이브러리 캐시 키 — bootstrap.js 의 /*@vendor-v@*/ 자리에 채울 "파일":"sha256 앞 VKEY_LEN 자" 목록. vendor 에 실제로
# 남는 파일의 sha256 이다: 받았거나 그대로면 고정 값, 받지 못해 있던 파일을 두면 그 파일의 값(옛 내용이 새 키로 브라우저에
# 캐시되지 않게), 파일이 없으면 넣지 않는다(?v= 없이 부른다).
VKEY_LEN=12
VENDOR_V=""
vkey() { [[ -z "$2" ]] || VENDOR_V="${VENDOR_V:+$VENDOR_V,}\"$1\":\"${2:0:$VKEY_LEN}\""; }

# $1=파일 $2=주소 $3=sha256 — 같은 sha256 이 이미 있으면 건너뛴다. 받은 내용이 다르거나 받지 못하면 있던 파일을 그대로 둔다.
pinned() {
  local file="$1" url="$2" want="$3" dest="$VENDOR/$1" had="" got=""
  [[ ! -f "$dest" ]] || had="$(sha256_of "$dest")"
  if [[ "$had" == "$want" ]]; then
    echo "  = $file (고정 판 그대로)"; KEPT=$((KEPT + 1)); vkey "$file" "$want"; return 0
  fi
  if [[ $CHECK -eq 1 ]]; then
    echo "✗ $file 이 고정 판이 아닙니다 — 기대 $want, 지금 ${had:-없음}" >&2
    FAILED+=("$file"); vkey "$file" "$had"; return 0
  fi
  PARTIAL="$VENDOR/.$file.download"
  echo "  → $file (받아서 sha256 확인)"
  if ! curl -fsSL --connect-timeout 15 --max-time 300 --retry 2 "$url" -o "$PARTIAL"; then
    rm -f "$PARTIAL"; PARTIAL=""
    echo "✗ $file 을 받지 못했습니다 ($url)" >&2
    FAILED+=("$file"); vkey "$file" "$had"; return 0
  fi
  got="$(sha256_of "$PARTIAL")"
  if [[ "$got" != "$want" ]]; then
    rm -f "$PARTIAL"; PARTIAL=""
    echo "✗ $file 의 sha256 이 다릅니다 — 기대 $want, 받은 것 $got ($url)" >&2
    FAILED+=("$file"); vkey "$file" "$had"; return 0
  fi
  mv -f "$PARTIAL" "$dest"; PARTIAL=""
  FETCHED=$((FETCHED + 1)); vkey "$file" "$want"
}

[[ $CHECK -eq 1 ]] || mkdir -p "$VENDOR"
echo "라이브러리 (판·sha256 고정) → $VENDOR"
pinned mermaid.min.js              "https://cdn.jsdelivr.net/npm/mermaid@$MERMAID_VERSION/dist/mermaid.min.js"  "$MERMAID_SHA256"
pinned chart.umd.min.js            "https://cdn.jsdelivr.net/npm/chart.js@$CHARTJS_VERSION/dist/chart.umd.js"   "$CHARTJS_SHA256"
pinned react.production.min.js     "https://unpkg.com/react@$REACT_VERSION/umd/react.production.min.js"         "$REACT_SHA256"
pinned react-dom.production.min.js "https://unpkg.com/react-dom@$REACT_VERSION/umd/react-dom.production.min.js" "$REACT_DOM_SHA256"
pinned babel.min.js                "https://unpkg.com/@babel/standalone@$BABEL_VERSION/babel.min.js"            "$BABEL_SHA256"
pinned marked.min.js               "https://cdn.jsdelivr.net/npm/marked@$MARKED_VERSION/lib/marked.umd.js"      "$MARKED_SHA256"

# 디자인 시스템 런타임 (repo 빌드 → vendor) — 같은 설치면 같은 바이트라, 지금 vendor 와 같으면 그대로 두고 다르면 바꿔 넣는다.
# 캐시 키(?v=)는 뷰어 서비스가 게시할 때 서빙 중인 파일의 sha256 으로 붙인다(artifact-viewer-service.ts) — bootstrap.js 의
# 고정 판 캐시 키(VENDOR_V)에는 넣지 않는다. 빌드하지 못하면(node_modules 없음 등) 있던 파일을 둔 채 끝에 실패로 알린다.
# 빌드는 vendor 안 임시 폴더에서 해 같은 파일 시스템 안의 이름 바꾸기로 넣는다(서빙 중 반쯤 쓰인 파일이 읽히지 않게).
RUNTIME_BUILD="${ARTIFACT_RUNTIME_BUILD:-$HERE/../artifact-runtime/build.mjs}"
RUNTIME_FILES=(astryx-runtime.js astryx-runtime.css)
RUNTIME_BUILT=0
build_runtime() {
  local f
  if [[ $CHECK -eq 1 ]]; then RUNTIME_TMP="$(mktemp -d "${TMPDIR:-/tmp}/artifact-runtime.XXXXXX")"
  else RUNTIME_TMP="$(mktemp -d "$VENDOR/.artifact-runtime.XXXXXX")"; fi
  if ! node "$RUNTIME_BUILD" --out "$RUNTIME_TMP" >/dev/null; then
    echo "✗ 디자인 시스템 런타임을 빌드하지 못했습니다 ($RUNTIME_BUILD) — 있던 파일을 둡니다" >&2
    FAILED+=("${RUNTIME_FILES[@]}")
  else
    for f in "${RUNTIME_FILES[@]}"; do
      if [[ -f "$VENDOR/$f" ]] && cmp -s "$RUNTIME_TMP/$f" "$VENDOR/$f"; then
        echo "  = $f (빌드 결과와 같음)"
      elif [[ $CHECK -eq 1 ]]; then
        echo "✗ $f 이 지금 설치로 빌드한 것과 다릅니다" >&2; FAILED+=("$f")
      else
        mv -f "$RUNTIME_TMP/$f" "$VENDOR/$f"; RUNTIME_BUILT=$((RUNTIME_BUILT + 1))
        echo "  → $f (빌드)"
      fi
    done
  fi
  rm -rf "$RUNTIME_TMP"; RUNTIME_TMP=""
}
echo "디자인 시스템 런타임 (저장소 빌드) → $VENDOR"
build_runtime

# 우리 렌더러 (repo SoT → vendor) — 라이브러리를 받지 못했어도 맞춘다. 저장소 파일의 /*@vendor-v@*/ 자리에 위 캐시 키를
# 채운 것을 둔다 — 라이브러리 판이 바뀌면 bootstrap.js 내용도 바뀐다. 백엔드는 지금 서빙 중인 이 파일의 sha256 으로
# bootstrap.js?v= 를 만들므로(artifact-viewer-service.ts) 새로 게시하는 페이지는 바로 새 bootstrap.js 와 새 라이브러리를
# 받는다. 이미 게시된 페이지(index.html 은 다시 만들지 않는다)는 적힌 옛 ?v= 로 같은 파일을 받는다 — 그 주소를 이미
# 캐시한 브라우저에는 캐시가 끝난 뒤(최대 7일) 닿는다.
render_bootstrap() { sed "s|/\*@vendor-v@\*/|$VENDOR_V|" "$HERE/vendor/bootstrap.js"; }
if render_bootstrap | cmp -s - "$VENDOR/bootstrap.js"; then
  echo "  = bootstrap.js (저장소 + 캐시 키와 같음)"
elif [[ $CHECK -eq 1 ]]; then
  echo "✗ bootstrap.js 가 저장소의 것과 다릅니다 (저장소 파일에 캐시 키를 채운 것과 비교 — $HERE/vendor/bootstrap.js)" >&2
  FAILED+=("bootstrap.js")
else
  PARTIAL="$VENDOR/.bootstrap.js.download"
  render_bootstrap > "$PARTIAL"
  mv -f "$PARTIAL" "$VENDOR/bootstrap.js"; PARTIAL=""
  echo "  → bootstrap.js (repo + 캐시 키)"
fi

if [[ ${#FAILED[@]} -gt 0 ]]; then
  if [[ $CHECK -eq 1 ]]; then
    echo "✗ 고정 판과 다른 파일: ${FAILED[*]} — 맞추려면 --check 없이 다시 실행하세요" >&2
  else
    echo "✗ vendor 준비 실패: ${FAILED[*]} — 그 파일은 있던 것을 그대로 둡니다. 고친 뒤 다시 실행하세요" >&2
  fi
  exit 1
fi
if [[ $CHECK -eq 1 ]]; then
  echo "✓ vendor 가 고정 판과 같습니다: $VENDOR"
else
  echo "✓ vendor 준비 완료: $VENDOR (받음 $FETCHED · 그대로 $KEPT · 런타임 빌드 $RUNTIME_BUILT)"
fi
