#!/usr/bin/env bash
# ==============================================================================
# omk — OpenMake 환경 매니저 (dev / staging / online)
# ==============================================================================
# openmake_llm 을 한 호스트에 여러 환경으로 나란히 설치·갱신·리셋한다 (openmake_bench 는 --bench 로 고를 때만).
# 모든 무거운 일은 기존 도구에 위임한다 — install.sh(툴체인·.env·DB·빌드·PM2),
# openmake_llm.sh(update/deploy/start/stop), uninstall.sh(역순 제거). 이 스크립트는
# "어느 디렉터리에서, 어떤 인스턴스 이름으로, 어떤 브랜치를" 만 정하고 리버스 프록시
# (Caddy, PM2 로 운영)와 고른 add-on(bench)을 그 옆에 붙인다.
#
# 원칙 — omk 는 값을 기억하지 않는다:
#   · 포트는 install.sh 가 할당하고 omk 는 각 환경의 .env 를 읽기만 한다
#   · PM2 앱·docker 컨테이너·볼륨 이름은 환경 이름에서 파생한다 (.env 없이도 reset 가능)
#   · 경로는 OMK_ROOT(기본 ~/.openmake) 하나에서만 파생한다
#   · 도메인·리포 URL·브랜치는 플래그/환경변수로만 받는다 (스크립트에 없음)
#
# 환경 규칙:
#   online   = install.sh 의 기본(무접미사) 인스턴스 — 소스의 기본 포트가 곧 online 포트.
#              PM2 openmake-llm / openmake-next / openmake-bench, docker openmake-postgres …
#   그 외     = 이름 있는 인스턴스 (install.sh --instance <env>) — 포트는 install.sh 규칙으로
#              한 칸 옆(52417/3010/5433/6380)부터, 점유 시 빈 포트로 자동 이동.
#              PM2 openmake-llm-<env> …, docker openmake-<env>-postgres …
#   dev      = 작업 클론 안에서 `omk dev …` 로 띄운다 (~/.openmake 아래에 두지 않음).
#
# 디렉터리:
#   $OMK_ROOT/<env>/llm      openmake_llm 클론 (.env 포함)
#   $OMK_ROOT/<env>/bench    openmake_bench 클론 (.env, data/ 포함)
#   $OMK_ROOT/<env>/logs     PM2 로그
#   $OMK_ROOT/caddy          프록시 설정 (Caddyfile + caddy.d/<env>.caddy)
#   $OMK_ROOT/bin            caddy 바이너리(필요 시), omk 래퍼
#
# 사용:
#   # 아무것도 없는 PC 에서 한 줄 (macOS / Linux / Windows→WSL2 안에서)
#   curl -fsSL https://raw.githubusercontent.com/openmake/openmake_llm/main/scripts/env/omk.sh \
#     | bash -s -- env install staging --tailscale
#
#   omk env install <env> [--ref BR] [--bench [--bench-ref BR]] [--public-url URL] [--no-proxy] [--no-searxng] [--no-runtime-images] [--tailscale] [--host H]…
#                         [--no-litellm] [--no-default-model] [--qwen-vllm-base U --bge-vllm-base U --vllm-api-key K]
#                         [--llm-base-url U --llm-api-key K --llm-model M] [--autoupdate|--no-autoupdate] [--release-gate]
#                         [--ops-profile] [--dgx-host H] [--https-host H] [--artifact-viewer] [--discord-token T]
#                         ↑ 운영 구성 옵션 (install_mac.sh · install_linux.sh 가 켠다 — 주지 않으면 기존 동작 그대로):
#                           --ops-profile     운영 기능 플래그(scripts/setup/profiles/ops-features.env)·웹 푸시 키·작업 공간·스크래퍼 파이썬
#                           --dgx-host H      DGX vLLM(:8002 채팅·:8003 임베딩·:8005 음악)을 게이트웨이 업스트림으로 + 연결 확인
#                           --https-host H    내부망 HTTPS (Caddy tls internal · :443) — 사내 기기는 루트 인증서를 한 번 신뢰 등록
#                           --artifact-viewer 아티팩트 공유 뷰어 (기본 인스턴스 전용) · --discord-token T  Discord 봇 (이 서버 전용 새 토큰)
#   omk env update  <env> [--if-behind] [--no-backup] [--force-unverified] [--redeploy] [--report]   # llm(ff-only→build→migrate→restart) → 뷰어 vendor → bench → proxy (--redeploy: 최신이어도 다시 배포)
#                                                       # --report: 갱신 → 스모크 → 그 커밋에 결과 표지(autoupdate 가 쓴다)
#   omk env smoke   <env> [--report]                    # health · 빌드본의 API 포트 · /generated · 로그인 · /ready(LLM·DB·기본 모델)
#                                                        # + 채팅 1회(릴리스를 따르는 환경은 빼고 쓰기 없는 검사만). 실패하면 종료 코드 3
#   omk env pipeline staging|online [--schedule [CRON]|--off] # managed update/smoke/validation/hold or verified release
#   omk env approve staging --sha FULL_SHA [--yes]     # human OK: verified ref + private receipt, then release hold
#   omk env hold <env> [--release]                      # hold installed SHA against update
#   omk env validate staging                          # local .pipeline/checks.json mandatory argv commands
#   omk env verify  <env> [--sha FULL_SHA] [--list]                      # 확인을 마친 커밋을 origin 에 기록 — 릴리스 게이트(OMK_RELEASE_GATE=1)가 읽는다
#   omk env reset   <env> [--keep-data] [--keep-env] [--purge-images] [--reinstall] [--yes]
#   omk env status|start|stop|logs <env>
#   omk env expose <env> [--tailscale] [--host H]…      # 다른 기기에서 프록시 포트로 보기 — 호스트를 CORS 에 허용(.env 에 기억)
#   omk env backup  <env> [--schedule ['CRON']] [--off] [--list] [--dry-run]   # DB 덤프 → $OMK_ROOT/backups/<env> (reset 에도 남는다)
#   omk env autoupdate <env> [--every 'CRON'] [--off]   # 선택 — 기본은 수동 배포. PM2 cron 앱 omk-updater-<env>
#                                                       # .env 에 OMK_STATUS_TOKEN 이 있으면 갱신 뒤 스모크·결과 표지까지 간다
#   omk proxy status|reload|render <env>
#   omk dev setup [--no-searxng] [--no-runtime-images] [--no-litellm] [--no-default-model] [--llm-base-url U --llm-api-key K --llm-model M]
#                 [--dgx-host H [--vllm-api-key K]]
#   omk dev up|down|status|reset [api|web|bench|deps|all]
#   omk dev up [대상] [--tailscale] [--host H]…   # 다른 기기에서 보기 — 호스트를 CORS·Next·vite 에 허용(.env 에 기억)
#   omk dev up [대상] [--no-sync]                  # 기본은 먼저 'dev sync' 를 한다 — 끄려면 --no-sync
#   omk dev sync                                    # 로컬 dev 를 origin/dev 로 fast-forward 만 (변경 사항·갈라짐이면 그대로 두고 종료 1)
#
# 환경변수:
#   OMK_ROOT(~/.openmake)  OMK_REPO_URL  OMKB_REPO_URL  OMK_CADDY_VERSION  OMK_CADDY_ADMIN(localhost:2019)
#   OMK_AUTOUPDATE_CRON('*/10 * * * *')  OMK_DEV_LLM  OMK_DEV_BENCH  OMKB_PORT_BASE(9400)  OMK_PROXY_PORT_BASE(33000)
#   OMK_SEARXNG_IMAGE(searxng/searxng:latest)  OMK_SEARXNG_PORT_BASE(8888)  OMK_NET_PROBE_URLS  OMK_SEARCH_PROBE_QUERY
#   OMK_VERIFY_PUSH_URL(origin)   'omk env verify' 가 기록을 push 할 원격 (클론이 https 면 ssh 주소)
#   OMK_SMOKE_TIMEOUT(120)  OMK_SMOKE_READY_WAIT(60)  OMK_GITHUB_API(https://api.github.com)
#   OMK_LOG(켜짐)   설치·갱신·리셋의 출력을 $OMK_ROOT/logs/omk/ 에도 남긴다. 끄려면 off
#   OMK_FORCE_FOREIGN=1   같은 인스턴스 이름을 쓰는 다른 설치본의 컨테이너·PM2 앱도 건드린다 (기본: 거부)
#
# 종료 코드: 0 성공 / 1 사용법·전제조건 / 2 단계 실패 / 3 health check 실패
# ==============================================================================
set -euo pipefail

# PM2 는 앱 옵션을 같은 이름의 환경변수로 자식에 넣는다. 예약 작업(omk-pipeline·updater·backup, --cron-restart)
# 안에서 `pm2 start ecosystem.config.js --only <앱>` 을 하면 PM2 가 상속한 cron_restart 를 앱 옵션으로 읽어
# 배포한 앱이 10분마다 재시작됐다. 예약 작업 자신의 등록은 --cron-restart 인자로 한다.
unset cron_restart

# ── 필수 하드코딩 (이것뿐이다) ─────────────────────────────────────────────────
readonly OMK_DEFAULT_REPO_URL="https://github.com/openmake/openmake_llm.git"
readonly OMKB_DEFAULT_REPO_URL="https://github.com/openmake/openmake_bench.git"
readonly OMK_DEFAULT_ENV="online"                 # 기본(무접미사) 인스턴스로 매핑되는 환경 이름
readonly OMK_PROXY_APP="omk-proxy"                # PM2 에 등록되는 Caddy 앱 이름 (호스트당 1개)
CADDY_PINNED_VERSION="2.11.9"                     # 직접 받는 caddy 의 고정 판 — scripts/ci/toolchain-bump.mjs 가 올린다(OMK_CADDY_VERSION 으로 덮어씀)

OMK_ROOT="${OMK_ROOT:-$HOME/.openmake}"
OMK_REPO_URL="${OMK_REPO_URL:-$OMK_DEFAULT_REPO_URL}"
OMKB_REPO_URL="${OMKB_REPO_URL:-$OMKB_DEFAULT_REPO_URL}"
OMKB_PORT_BASE="${OMKB_PORT_BASE:-9400}"          # bench 빈 포트 탐색 시작점 (기본 인스턴스가 비어 있으면 그대로)
OMK_PROXY_PORT_BASE="${OMK_PROXY_PORT_BASE:-33000}"
OMK_CADDY_ADMIN="${OMK_CADDY_ADMIN:-localhost:2019}"
OMK_AUTOUPDATE_CRON="${OMK_AUTOUPDATE_CRON:-*/10 * * * *}"
OMK_SMOKE_TIMEOUT="${OMK_SMOKE_TIMEOUT:-120}"             # 스모크 요청 하나의 제한 시간(초) — 채팅 1회가 가장 길다
OMK_SMOKE_READY_WAIT="${OMK_SMOKE_READY_WAIT:-60}"        # /ready 가 200 이 될 때까지 기다리는 최대 시간(초) — 재기동 직후 LLM 노드 첫 확인
OMK_GITHUB_API="${OMK_GITHUB_API:-https://api.github.com}"   # 결과 표지(커밋 상태)를 올릴 API
OMK_SEARXNG_IMAGE="${OMK_SEARXNG_IMAGE:-searxng/searxng:latest}"
OMK_SEARXNG_PORT_BASE="${OMK_SEARXNG_PORT_BASE:-8888}"   # .env.example 의 SEARXNG_URL 예시 포트. 점유 시 다음 빈 포트
OMK_BACKUP_CRON="${OMK_BACKUP_CRON:-30 3 * * *}"          # omk env backup --schedule 의 기본 주기 (매일 03:30)
OMK_LITELLM_PORT_BASE="${OMK_LITELLM_PORT_BASE:-13401}"  # LiteLLM 게이트웨이 빈 포트 탐색 시작점
# LiteLLM 고정 버전 — 설치·update 모두 이 버전으로 맞춘다(다르면 새 venv 로 교체). 1.102~1.110.2 는 /v1/models 가 1.100.1 보다
# ~50% 느리다(2026-11-21 같은 config 로컬 실측 p50 28→43ms) — 감수하고 올림. 고정을 풀려면 OMK_LITELLM_SPEC='litellm[proxy]'.
# 판을 올릴 때는 임베딩 주·예비 전환을 다시 본다: scripts/vllm/litellm-standby.test.mjs (LITELLM_BIN 을 주어야 돈다).
OMK_LITELLM_VERSION="${OMK_LITELLM_VERSION:-1.115.1}"
OMK_LITELLM_SPEC="${OMK_LITELLM_SPEC:-litellm[proxy]==$OMK_LITELLM_VERSION}"    # pip 설치 대상
# 기본 모델 — 업스트림을 주지 않은 설치본도 바로 채팅이 되게 하는 최소 모델. 호스트당 llama.cpp 서버 하나(PM2), 환경들이 공유한다.
# 작업 클론의 로컬 개발('omk dev up' · 핫 리로드)이 쓰는 인스턴스 이름 — 환경 'dev'(~/.openmake/dev)와 컨테이너·볼륨·포트가
# 겹치지 않게 따로 둔다. 같은 호스트에서 로컬 개발과 환경 dev 를 동시에 쓸 수 있다.
OMK_LOCAL_INSTANCE="local"
OMK_LLAMACPP_APP="omk-llamacpp"
OMK_LLAMACPP_TAG="${OMK_LLAMACPP_TAG:-b10964}"                          # llama.cpp 릴리스 태그 (v0.4.1 에 대응)
OMK_LLAMACPP_PORT_BASE="${OMK_LLAMACPP_PORT_BASE:-18080}"
# 모델 선택: 명시한 환경변수 > 호스트에 기억된 값($OMK_ROOT/llamacpp/model.conf) > 아래 기본값. default_model_resolve 가 채운다.
OMK_DEFAULT_MODEL_HF="${OMK_DEFAULT_MODEL_HF:-}"       # HuggingFace GGUF (repo:quant). 기본 Qwen/Qwen3-1.7B-GGUF:Q8_0 — 도구 호출이 되는 가장 작은 선(1.8GB)
OMK_DEFAULT_MODEL_NAME="${OMK_DEFAULT_MODEL_NAME:-}"   # 앱·게이트웨이에 보이는 모델 이름. 기본 qwen3-1.7b
OMK_DEFAULT_MODEL_CTX="${OMK_DEFAULT_MODEL_CTX:-}"     # 기본 16384
# 외부 연결 점검 대상(하나라도 열리면 온라인) · 검색 동작 확인용 질의
OMK_NET_PROBE_URLS="${OMK_NET_PROBE_URLS:-https://duckduckgo.com https://www.bing.com https://www.wikipedia.org}"
OMK_SEARCH_PROBE_QUERY="${OMK_SEARCH_PROBE_QUERY:-wikipedia}"

# curl | bash 에서는 BASH_SOURCE 가 비어 있다 — 그때는 "레포 밖" 으로 취급한다.
SCRIPT_PATH="${BASH_SOURCE[0]:-}"
SCRIPT_DIR=""
[[ -n "$SCRIPT_PATH" && -f "$SCRIPT_PATH" ]] && SCRIPT_DIR="$( cd "$( dirname "$SCRIPT_PATH" )" && pwd )"

# ── 출력 ─────────────────────────────────────────────────────────────────────
C_INFO=$'\033[36m'; C_OK=$'\033[32m'; C_WARN=$'\033[33m'; C_ERR=$'\033[31m'; C_RESET=$'\033[0m'
[[ -t 1 || -n "${OMK_FORCE_COLOR:-}" ]] || { C_INFO=""; C_OK=""; C_WARN=""; C_ERR=""; C_RESET=""; }
log_info() { printf "%s[INFO]%s  %s\n" "$C_INFO" "$C_RESET" "$*"; }
log_ok()   { printf "%s[OK]%s    %s\n" "$C_OK"   "$C_RESET" "$*"; }
log_warn() { printf "%s[WARN]%s  %s\n" "$C_WARN" "$C_RESET" "$*"; }
log_err()  { printf "%s[ERR]%s   %s\n" "$C_ERR"  "$C_RESET" "$*" >&2; }
log_step() { printf "\n%s━━ %s ━━%s\n" "$C_INFO" "$*" "$C_RESET"; }
die()      { log_err "$*"; exit 2; }
usage_die(){ log_err "$*"; echo ""; usage; exit 1; }
has()      { command -v "$1" >/dev/null 2>&1; }

ASSUME_YES=0
TTY_DEV=""; [[ -r /dev/tty ]] && TTY_DEV="/dev/tty"
confirm() {
    [[ $ASSUME_YES -eq 1 ]] && return 0
    [[ -n "$TTY_DEV" ]] || return 0          # 비대화형(CI·cron)은 자동 승인
    local reply=""
    read -r -p "$(printf '%s%s%s [y/N]: ' "$C_WARN" "$1" "$C_RESET")" reply < "$TTY_DEV" || true
    case "$reply" in [yY]|[yY][eE][sS]) return 0 ;; *) return 1 ;; esac
}

usage() {
    if [[ -n "$SCRIPT_PATH" && -f "$SCRIPT_PATH" ]]; then
        sed -n '/^# 사용:/,/^# 종료 코드/p' "$SCRIPT_PATH" | sed 's/^# \{0,1\}//'
    else
        echo "omk env install|update|smoke|verify|reset|status|start|stop|logs|autoupdate <env> · omk proxy render|reload|status · omk dev setup|up|down|status|reset"
    fi
}

# ── 플랫폼 ───────────────────────────────────────────────────────────────────
platform_guard() {
    case "$(uname -s)" in
        MINGW*|MSYS*|CYGWIN*)
            log_err "Windows 네이티브 셸에서는 실행할 수 없습니다 — WSL2(Ubuntu) 안에서 실행하세요."
            echo "  PowerShell 에서 (WSL2·Docker Desktop 준비 후 WSL 로 재진입):"
            echo "    irm https://raw.githubusercontent.com/openmake/openmake_llm/main/scripts/env/omk.ps1 | iex"
            exit 1 ;;
    esac
}
# macOS 의 openmake 는 전용 Colima(프로필 openmake)에서 돈다 — 소켓이 있으면 그쪽을 가리킨다.
# 기본 Docker 컨텍스트 및 DOCKER_HOST 값과 무관하게 OpenMake 명령은 Colima 를 선택한다.
# shellcheck disable=SC2120  # 인자는 omk.test.sh 가 준다 — 이 파일 안에서는 인자 없이 부른다
# curl|bash bootstrap has no checkout yet; the named context is its only macOS target.
[[ -z "$SCRIPT_DIR" || ! -f "$SCRIPT_DIR/../lib/colima.sh" ]] || . "$SCRIPT_DIR/../lib/colima.sh"
# shellcheck disable=SC2120  # Explicit parameters are used by fixture tests.
omk_docker_host() { # [$1=platform] [$2=user home]
    if declare -F openmake_select_docker >/dev/null; then openmake_select_docker "$@"; return; fi
    [[ "${1:-$(uname -s)}" == Darwin ]] || return 0
    export DOCKER_CONTEXT=colima-openmake
    unset DOCKER_HOST
}

# ── .env 읽기/쓰기 (source 하지 않는다 — 값의 공백/특수문자 안전) ──────────────
dotenv_get() { # $1=file $2=key
    [[ -f "$1" ]] || return 0
    local v
    v="$(grep -E "^${2}=" "$1" 2>/dev/null | tail -1 | cut -d= -f2- || true)"
    if [[ "$v" =~ ^\"(.*)\"$ ]] || [[ "$v" =~ ^\'(.*)\'$ ]]; then v="${BASH_REMATCH[1]}"; fi
    printf '%s' "$v"
}
# 표준 입력으로 파일을 바꿔 쓴다. 비밀이 든 파일이라 쓰다 실패하거나 끊겨도 쓰던 파일은 그대로고 임시 파일은 남지 않는다.
# 같은 폴더에 만들어야 mv 가 한 번에 바꾼다. 이름의 .bak 은 .gitignore 가 거르는 꼴이다(강제 종료로 남아도 커밋되지 않는다).
dotenv_replace() { # $1=file $2…=새 내용을 내는 함수와 인자
    ( file="$1"; shift; tmp=""
      trap '[[ -z "$tmp" ]] || rm -f "$tmp"' EXIT; trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP
      tmp="$(mktemp "$file.bak.XXXXXX")" || exit 1
      "$@" < "$file" > "$tmp" || exit 1
      mv "$tmp" "$file" || exit 1
      tmp="" )
}
# 값은 이 셸 안에서만 다룬다 — 다른 명령에 인자나 환경으로 넘기면 프로세스 목록에서 읽힌다
dotenv_lines_set() { # $1=key $2=value — 첫 줄의 값을 바꾸고 같은 키의 나머지 줄은 뺀다(dotenv_get 은 마지막 줄을 읽는다)
    local line done=""
    while IFS= read -r line || [[ -n "$line" ]]; do
        if [[ "$line" == "$1="* ]]; then
            [[ -z "$done" ]] || continue
            line="$1=$2"; done=1
        fi
        printf '%s\n' "$line" || return 1
    done
}
dotenv_lines_unset() { # $1=key
    local line
    while IFS= read -r line || [[ -n "$line" ]]; do
        [[ "$line" == "$1="* ]] || printf '%s\n' "$line" || return 1
    done
}
# 키가 없으면 붙이고, 있으면 값을 바꾼다. sed -i 는 macOS/Linux 인자가 달라 쓰지 않는다.
dotenv_set() { # $1=file $2=key $3=value
    local nl=""
    touch "$1" || return 1
    if grep -qE "^${2}=" "$1" 2>/dev/null; then
        dotenv_replace "$1" dotenv_lines_set "$2" "$3"
    else
        # 마지막 줄이 줄바꿈으로 끝나지 않으면 그 줄에 이어 붙지 않게
        [[ ! -s "$1" || -z "$(tail -c 1 "$1")" ]] || nl=$'\n'
        printf '%s%s=%s\n' "$nl" "$2" "$3" >> "$1"
    fi
}
dotenv_unset() { # $1=file $2=key
    [[ -f "$1" ]] && grep -qE "^${2}=" "$1" || return 0
    dotenv_replace "$1" dotenv_lines_unset "$2"
}
dotenv_ensure() { # $1=file $2=key $3=default — 없을 때만 붙인다 (기존 값 존중)
    [[ -n "$(dotenv_get "$1" "$2")" ]] || dotenv_set "$1" "$2" "$3"
}
gen_secret() { # [$1=바이트 수, 기본 24] → 그 두 배 길이의 16진수. 모자라거나 다른 글이 나오면 아무것도 내지 않고 실패한다
    local s n="${1:-24}"
    # openssl 우선 — PATH 에 다른 od 가 앞서면 -An 을 모른다
    if has openssl; then s="$(openssl rand -hex "$n")" || return 1
    else s="$(/usr/bin/od -An -tx1 -N"$n" /dev/urandom | tr -d ' \n')" || return 1; fi
    [[ "$s" =~ ^[0-9a-f]+$ && ${#s} -eq $((n * 2)) ]] || return 1
    printf '%s' "$s"
}
dotenv_ensure_secret() { # $1=file $2=key [$3=앞에 붙일 글] — 없을 때만 만들어 적는다. 만들지 못하면 적지 않고 실패한다
    local s
    [[ -z "$(dotenv_get "$1" "$2")" ]] || return 0
    s="$(gen_secret)" || return 1
    dotenv_set "$1" "$2" "${3:-}$s"
}

# ── 환경 이름 → 경로/이름 파생 ──────────────────────────────────────────────
validate_env() {
    [[ "$1" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] || usage_die "환경 이름은 소문자·숫자·하이픈 1~32자: '$1'"
    [[ "$1" != "$OMK_LOCAL_INSTANCE" ]] || usage_die "'$1' 은 작업 클론의 로컬 개발('omk dev …')이 쓰는 이름입니다 — 다른 환경 이름을 고르세요"
}
env_dir()    { printf '%s/%s' "$OMK_ROOT" "$1"; }
llm_dir()    { printf '%s/%s/llm' "$OMK_ROOT" "$1"; }
bench_dir()  { printf '%s/%s/bench' "$OMK_ROOT" "$1"; }
logs_dir()   { printf '%s/%s/logs' "$OMK_ROOT" "$1"; }
proxy_dir()  { printf '%s/caddy' "$OMK_ROOT"; }
env_suffix() { [[ "$1" == "$OMK_DEFAULT_ENV" ]] && printf '' || printf -- '-%s' "$1"; }
# 기본 ref — 환경 dev 는 브랜치 dev(feature/* 가 모이는 곳)를, staging 과 그 밖의 환경은 main HEAD 를 따른다.
# 브랜치 dev 가 없는 포크에서는 --ref main 으로 준다. feature/* 를 머지 전에 따로 볼 때도 --ref 로 준다.
# online(기본 인스턴스)은 **최신 릴리스 태그**를 따른다('release') — main 은 개발이 모이는 곳이고, staging 에서 확인하기 전의
# main 을 운영·외부 설치자가 받지 않게 한다. 어느 환경이든 --ref release 로 같은 방식을 고를 수 있다.
env_default_ref() {
    case "$1" in
        "$OMK_DEFAULT_ENV") printf 'release' ;;
        dev)                printf 'dev' ;;
        *)                  printf 'main' ;;
    esac
}
remote_has_branch() { # $1=리포 URL $2=브랜치 → 0 있음 / 1 없음 / 2 원격을 읽지 못함
    local out; out="$(git ls-remote --heads "$1" "refs/heads/$2" 2>/dev/null)" || return 2
    [[ -n "$out" ]]
}
latest_release_tag() { # $1=리포 URL 또는 클론 경로 → vX.Y.Z 중 가장 높은 것
    git ls-remote --tags --refs "$1" 2>/dev/null | sed 's#.*refs/tags/##' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1
}
# 릴리스를 따르는 클론은 upstream 없는 로컬 브랜치 'release' 에 있다(.env 의 OMK_TRACK=release). openmake_llm.sh update 의
# `git pull --ff-only` 는 브랜치 upstream 이 있어야 하므로, omk 가 태그까지 fast-forward 한 뒤 같은 체인의 뒷부분(deploy)을 부른다.
release_checkout() { # $1=dir $2=tag
    git -C "$1" checkout -q -B release "$2" || die "릴리스 $2 체크아웃 실패: $1"
}
release_behind() { # $1=dir → 새 릴리스가 있으면 0. RELEASE_TAG 에 최신 태그
    if [[ -n "${OMK_PIPELINE_RELEASE_SHA:-}" ]]; then
        [[ "$OMK_PIPELINE_RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]] || die 'Invalid captured pipeline release SHA'
        RELEASE_TAG="$(git -C "$1" rev-parse --verify "$OMK_PIPELINE_RELEASE_SHA^{commit}")" || die 'Captured release commit unavailable'
        [[ "$(git -C "$1" rev-parse HEAD)" != "$RELEASE_TAG" ]]; return
    fi
    git -C "$1" fetch -q --tags --prune 2>/dev/null || return 1
    RELEASE_TAG="$(latest_release_tag "$1")"; [[ -n "$RELEASE_TAG" ]] || return 1
    [[ "$(git -C "$1" rev-parse HEAD)" != "$(git -C "$1" rev-parse "$RELEASE_TAG^{commit}")" ]]
}
RELEASE_TAG=""
# 릴리스로 앞으로만 갈 수 있어야 갱신한다. 설치본이 릴리스보다 앞서거나 갈라졌으면(설치 폴더에서 직접 커밋한 경우)
# ff 병합은 아무것도 바꾸지 않고 성공한다 — 백업·빌드·재시작을 되풀이하기 전에 멈춘다. 되돌리는 일은 사람이 한다.
release_ff_guard() { # $1=dir $2=릴리스(태그·커밋)
    local head
    head="$(git -C "$1" rev-parse --verify -q 'HEAD^{commit}')" || die "설치본의 HEAD 를 읽을 수 없습니다: $1"
    if git -C "$1" merge-base --is-ancestor "$head" "$2" 2>/dev/null; then return 0; fi
    die "설치본 ${head:0:8} 이(가) 릴리스 $2 의 이전 커밋이 아닙니다 — 아무것도 바꾸지 않았습니다. $1 을(를) 릴리스 커밋으로 되돌린 뒤 다시 실행하세요 (앞선 커밋이 원격에 있는지 먼저 확인)"
}

# ── 릴리스 게이트 ────────────────────────────────────────────────────────────
# staging 에서 확인한 커밋만 online 에 올린다. `omk env verify <env>` 가 확인한 커밋을 origin 의
# refs/omk/verified/<sha> 로 남기고(환경들이 서로 다른 호스트에 있어도 읽힌다), 릴리스를 따르는 환경은 .env 의
# OMK_RELEASE_GATE=1 일 때 올리기 전에 그 기록을 본다. 릴리스 커밋은 확인한 커밋 "뒤에" 생기므로 같은 커밋을
# 요구할 수 없다 — 확인한 커밋이 태그의 조상이고, 그 사이에 바뀐 것이 릴리스 메타데이터(버전·CHANGELOG)뿐이면 통과.
readonly OMK_VERIFIED_REFS="refs/omk/verified"
OMK_VERIFY_PUSH_URL="${OMK_VERIFY_PUSH_URL:-origin}"   # 확인 기록을 push 할 원격 — 클론이 https 면 ssh 주소를 준다
# 허용 경로는 "확인한 커밋"의 설정에서 읽는다 — 확인하지 않은 커밋이 목록을 넓힐 수 없다.
release_meta_paths() { # $1=dir $2=커밋 → release-please 가 고치는 경로 (한 줄에 하나)
    printf '%s\n' package.json package-lock.json .release-please-manifest.json CHANGELOG.md
    git -C "$1" show "$2:release-please-config.json" 2>/dev/null \
        | grep -oE '"(path|changelog-path)"[[:space:]]*:[[:space:]]*"[^"]+"' | sed -E 's/.*:[[:space:]]*"([^"]+)"$/\1/' || true
}
# 경로만 보면 릴리스 커밋에 섞인 의존성 변경이 통과한다 — JSON 은 바뀐 줄이 버전뿐인지도 본다.
# GitHub 자동화와 같은 커밋별 규칙. 통과하면 0, 아니면 이유를 적고 1 — 출력이 비었다고 통과로 보지 않는다.
release_gate_offending() { # $1=dir $2=확인한 커밋(전체 SHA) $3=올릴 커밋
    local checker output rc=0
    checker="$SCRIPT_DIR/../pipeline/github.mjs"
    [[ -f "$checker" ]] || { printf '%s\n' 'Release metadata checker unavailable'; return 1; }
    output="$(cd "$1" && node "$checker" metadata-range "$2" "$3" 2>&1)" || rc=$?
    # 종료 코드 0 만으로는 검사가 돌았는지 알 수 없다 — 검사기가 이 범위를 통과했다고 적은 줄이 있어야 통과다.
    if [[ $rc -eq 0 ]] && grep -qxF "Metadata gate passed $2..$3" <<<"$output"; then return 0; fi
    printf '%s\n' "${output:-Release metadata check failed}"
    return 1
}
release_gate_fetch() { # $1=dir
    git -C "$1" fetch -q --prune origin "+$OMK_VERIFIED_REFS/*:$OMK_VERIFIED_REFS/*" 2>/dev/null
}
GATE_VERIFIED=""; GATE_REASON=""
release_gate_check() { # $1=dir $2=태그 → 0 통과(GATE_VERIFIED=근거 커밋) / 1 거부(GATE_REASON=이유)
    local t v n near="" nearn=-1 off
    GATE_VERIFIED=""; GATE_REASON=""
    t="$(git -C "$1" rev-parse -q --verify "$2^{commit}" 2>/dev/null)" || { GATE_REASON="  $2 을(를) 찾을 수 없습니다"; return 1; }
    for v in $(git -C "$1" for-each-ref --sort=-committerdate --format='%(objectname)' "$OMK_VERIFIED_REFS/"); do   # 최근 확인부터
        git -C "$1" merge-base --is-ancestor "$v" "$t" 2>/dev/null || continue
        if release_gate_offending "$1" "$v" "$t" >/dev/null; then GATE_VERIFIED="$v"; return 0; fi
        n="$(git -C "$1" rev-list --count "$v..$t")"
        if [[ $nearn -lt 0 || $n -lt $nearn ]]; then near="$v"; nearn="$n"; fi
    done
    if [[ -z "$near" ]]; then
        GATE_REASON="  $2 의 바탕이 되는 확인 기록이 없습니다 ($OMK_VERIFIED_REFS/*)"
    else
        off="$(release_gate_offending "$1" "$near" "$t" | sed 's/^/      /')" || true
        GATE_REASON="  마지막으로 확인한 $(git -C "$1" rev-parse --short "$near") 뒤에 확인하지 않은 변경이 있습니다:
$(git -C "$1" log --format='      %h %s' "$near..$t")
    릴리스 메타데이터가 아닌 변경:
$off"
    fi
    return 1
}
release_gate_enforce() { # $1=env $2=dir $3=태그 $4=force(1|0) — 거부면 아무것도 바꾸지 않고 끝낸다
    release_gate_fetch "$2" || log_warn "확인 기록을 받지 못했습니다 — 이 클론이 가진 기록으로 판정합니다"
    if release_gate_check "$2" "$3"; then
        log_ok "릴리스 게이트: $3 은 확인된 $(git -C "$2" rev-parse --short "$GATE_VERIFIED") 기반 — 진행"; return 0
    fi
    log_err "릴리스 게이트: $3 을 올리지 않습니다"; printf '%s\n' "$GATE_REASON" >&2
    if [[ "$4" -ne 1 ]]; then
        log_info "staging 에서 'omk env update' → 확인 → 'omk env verify' 한 뒤 새 릴리스를 내세요. 급하면 --force-unverified"
        exit 2
    fi
    confirm "확인하지 않은 $3 을 $1 에 올립니다. 계속할까요?" || exit 2
    mkdir -p "$(logs_dir "$1")"
    printf '%s force-unverified %s %s by %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$3" "$(git -C "$2" rev-parse --short "$3^{commit}")" "${USER:-?}" >> "$(logs_dir "$1")/release-gate.log"
    log_warn "게이트를 건너뜁니다 — $(logs_dir "$1")/release-gate.log 에 남겼습니다"
}
verified_push() { # $1=dir $2=원격 → HEAD 를 확인 기록으로 남긴다 (이미 있으면 그대로)
    local sha ref; sha="$(git -C "$1" rev-parse HEAD)"; ref="$OMK_VERIFIED_REFS/$sha"
    if [[ -n "$(git -C "$1" ls-remote "$2" "$ref" 2>/dev/null)" ]]; then log_info "이미 기록되어 있습니다: $ref"; return 0; fi
    git -C "$1" push -q "$2" "$sha:$ref"
}

# 이름 규칙은 install.sh / ecosystem.config.js / infra/docker-compose.yml 과 같다.
pm2_names() { # $1=env → llm next discord bench litellm updater backup
    local s; s="$(env_suffix "$1")"
    printf 'openmake-llm%s openmake-next%s openmake-discord%s openmake-bench%s openmake-litellm%s omk-updater-%s omk-backup-%s omk-pipeline-%s' "$s" "$s" "$s" "$s" "$s" "$1" "$1" "$1"
}
docker_containers() { local s; s="$(env_suffix "$1")"; printf 'openmake%s-postgres openmake%s-redis openmake%s-searxng' "$s" "$s" "$s"; }
searxng_name()      { printf 'openmake%s-searxng' "$(env_suffix "$1")"; }
docker_volumes()    { local s; s="$(env_suffix "$1")"; printf 'openmake%s_pgdata openmake%s_redisdata' "$s" "$s"; }

# ── 소유권 가드 ──────────────────────────────────────────────────────────────
# 이름은 환경 이름에서 파생되므로, omk 밖의 설치본이 같은 인스턴스 이름을 쓰고 있으면
# (예: 구 레이아웃 ~/.openmake/chat-staging 의 OMK_INSTANCE=staging) install 은 그 DB 컨테이너를
# 가로채고 reset 은 그 볼륨을 지운다. 컨테이너의 compose 라벨과 PM2 앱의 cwd 로 주인을 확인해,
# 이 환경 디렉터리 밖의 것이면 손대지 않는다. 주인을 알 수 없으면(라벨 없음) 통과시킨다.
is_foreign_path() { # $1=실제 소유 경로 $2=이 환경의 디렉터리 → 0 이면 남의 것
    [[ -n "$1" ]] || return 1
    case "$1" in "$2"|"$2"/*) return 1 ;; *) return 0 ;; esac
}
# compose 가 띄운 것은 compose 라벨로, omk 가 docker run 으로 띄운 것(SearXNG)은 omk.owner_dir 라벨로 주인을 안다.
container_workdir() { docker inspect -f '{{ or (index .Config.Labels "com.docker.compose.project.working_dir") (index .Config.Labels "omk.owner_dir") }}' "$1" 2>/dev/null || true; }
pm2_app_cwd() { # $1=name
    has pm2 && has node || return 0
    pm2 jlist 2>/dev/null | node -e '
        const n=process.argv[1]; let l=[]; try{l=(s=>JSON.parse(s.slice(Math.max(0,s.search(/^\[/m)))))(require("fs").readFileSync(0,"utf8"))}catch{}
        const p=l.find(x=>x.name===n); process.stdout.write(p?String(p.pm2_env.pm_cwd||""):"")' "$1" 2>/dev/null || true
}
pm2_dump_has_any() { # $1="name name …" → 0 이면 dump 에 그중 하나가 저장돼 있다
    local dump="${PM2_HOME:-$HOME/.pm2}/dump.pm2"
    [[ -f "$dump" ]] && has node || return 1
    node -e '
        const names=new Set(process.argv[2].split(/\s+/).filter(Boolean)); let l=[];
        try{l=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))}catch{}
        process.exit(l.some(p=>names.has(p.name))?0:1)' "$dump" "$1" 2>/dev/null
}
assert_env_owned() { # $1=env
    [[ "${OMK_FORCE_FOREIGN:-}" == "1" ]] && return 0
    local env="$1" edir c n owner; edir="$(env_dir "$1")"
    if has docker; then
        for c in $(docker_containers "$env"); do
            owner="$(container_workdir "$c")"
            is_foreign_path "$owner" "$edir" && die "컨테이너 $c 는 다른 설치본($owner)의 것입니다 — 환경 '$env' 와 인스턴스 이름이 겹칩니다. 다른 환경 이름을 쓰거나 그 설치본을 먼저 정리하세요(그 디렉터리에서 ./uninstall.sh). 그래도 진행하려면 OMK_FORCE_FOREIGN=1"
        done
    fi
    for n in $(pm2_names "$env"); do
        owner="$(pm2_app_cwd "$n")"
        is_foreign_path "$owner" "$edir" && die "PM2 앱 $n 은 다른 설치본($owner)의 것입니다 — 환경 '$env' 와 인스턴스 이름이 겹칩니다. OMK_FORCE_FOREIGN=1 로만 진행합니다."
    done
    return 0
}

# install.sh 가 홈에 설치한 Node/PM2 의 PATH 를 이어받는다 (시스템에 없어도 동작).
load_toolchain() { # $1=llm dir
    # shellcheck source=/dev/null
    [[ -f "$1/.openmake/toolchain.env" ]] && . "$1/.openmake/toolchain.env" || true
}
require_pm2() { has pm2 || die "pm2 를 찾을 수 없습니다 — 해당 환경의 llm 을 먼저 설치하세요 (install.sh 가 PM2 를 준비합니다)"; }

# ── Node 런타임 맞추기 (env update 가 소스를 바꾸기 전에) ──────────────────────────────
# openmake_llm.sh deploy 는 셸·PM2 데몬의 node 가 .node-version 과 정확히 같아야 빌드한다. 새 버전이 .node-version 을
# 올리면 자동 갱신이 그 검사에서 멈췄다 — 갱신할 ref 의 .node-version 을 먼저 읽어 node·pm2·toolchain.env·데몬을 맞춘다.
# 데몬 교체(pm2 update)는 PM2 가 관리하는 프로세스를 모두 다시 띄운다. 예약 실행(omk-pipeline·updater)은 그 자신이 PM2
# 자식이라 제자리에서 바꾸면 스스로 죽는다 — 프로세스 트리에서 떨어진 작업에 교체를 맡기고 소스를 바꾸기 전에 멈춘다(75).
# 실패 기록이 남아 다음 예약 실행이 같은 갱신을 처음부터 다시 한다.
NODE_SYNC_DEFERRED=75
TOOLCHAIN_NODE_MARK="# omk:node"
# toolchain.env 에서 node 경로를 이 한 줄로 고정한다 — 앞줄들이 옛 node 를 PATH 앞에 넣어도 마지막 줄이 이긴다.
toolchain_node_set() { # $1=llm dir $2=node bin 디렉터리
    local f="$1/.openmake/toolchain.env" tmp
    mkdir -p "$1/.openmake"; touch "$f"
    tmp="$(mktemp)"; grep -vF "$TOOLCHAIN_NODE_MARK" "$f" > "$tmp" || true
    printf 'export PATH="%s:$PATH"  %s (.node-version)\n' "$2" "$TOOLCHAIN_NODE_MARK" >> "$tmp"
    mv "$tmp" "$f"
}
# 갱신 뒤 소스가 될 ref — release 는 따라갈 태그, 그 밖에는 upstream(없으면 HEAD).
update_target_ref() { # $1=llm dir $2=track
    if [[ "$2" == "release" ]]; then
        if release_behind "$1"; then printf '%s' "$RELEASE_TAG"; else printf 'HEAD'; fi
        return 0
    fi
    git -C "$1" fetch -q 2>/dev/null || true
    git -C "$1" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || printf 'HEAD'
}
# mise 가 없는 호스트(Homebrew node@NN 만 쓰는 곳 — Homebrew 는 패치 판을 고를 수 없다)는 nodejs.org 공식 배포본을
# 판별 폴더에 푼다. 받은 파일은 같은 배포 폴더의 SHASUMS256.txt 로 확인한 뒤에만 푼다(install_linux.sh 와 같은 규칙).
node_dist_install() { # $1=판 → stdout 에 bin 디렉터리
    local v="$1" os arch name base dest tmp
    case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) log_err "Node 배포본을 고를 수 없는 OS: $(uname -s)"; return 1 ;; esac
    case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) log_err "Node 배포본을 고를 수 없는 CPU: $(uname -m)"; return 1 ;; esac
    name="node-v$v-$os-$arch"; base="${OMK_NODE_DIST_BASE:-https://nodejs.org/dist}/v$v"; dest="$OMK_ROOT/node-dist/v$v"
    if [[ "$("$dest/bin/node" -p 'process.versions.node' 2>/dev/null)" == "$v" ]]; then printf '%s' "$dest/bin"; return 0; fi
    has curl || { log_err "curl 이 필요합니다 (Node $v 배포본)"; return 1; }
    tmp="$(mktemp -d)" || return 1
    if ! curl -fsSL -o "$tmp/$name.tar.gz" "$base/$name.tar.gz" || ! curl -fsSL -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt"; then
        rm -rf "$tmp"; log_err "Node $v 다운로드 실패 ($base)"; return 1
    fi
    if ! ( cd "$tmp" && grep "  $name.tar.gz\$" SHASUMS256.txt | shasum -a 256 -c - ) >/dev/null 2>&1; then
        rm -rf "$tmp"; log_err "Node 배포본 체크섬 검증 실패 ($name.tar.gz) — 받은 파일을 쓰지 않습니다"; return 1
    fi
    rm -rf "$dest.new"; mkdir -p "$dest.new"
    if ! tar -xzf "$tmp/$name.tar.gz" -C "$dest.new" --strip-components=1; then
        rm -rf "$tmp" "$dest.new"; log_err "Node $v 압축해제 실패"; return 1
    fi
    rm -rf "$tmp" "$dest"; mv "$dest.new" "$dest"
    log_ok "node $v → $dest (nodejs.org 배포본)" >&2
    printf '%s' "$dest/bin"
}
# PM2 부팅 복구 등록(com.openmake.pm2 — mac-pm2-boot.sh)은 등록할 때의 node 경로를 박아 둔다. 데몬을 새 node 로
# 바꿔도 재부팅하면 옛 node 로 되살아나므로, 등록이 다른 node 를 가리키면 같은 옵션(--no-docker)으로 다시 등록한다.
# 다시 등록은 가드를 한 번 돌리고 실행 중인 앱은 건너뛴다. 실패해도 갱신은 멈추지 않는다(다음 실행이 다시 본다).
pm2_boot_agent_sync() { # $1=llm dir $2=node bin
    local plist="$HOME/Library/LaunchAgents/com.openmake.pm2.plist" script="$1/scripts/setup/mac-pm2-boot.sh" cur flag=() rc=0 log
    [[ "$(uname -s)" == Darwin && -f "$plist" && -f "$script" ]] || return 0
    cur="$(plutil -extract ProgramArguments.3 raw -o - "$plist" 2>/dev/null || true)"
    [[ -n "$cur" && "$cur" != "$2/node" ]] || return 0
    [[ "$(plutil -extract ProgramArguments.5 raw -o - "$plist" 2>/dev/null || true)" != "-" ]] || flag=(--no-docker)
    log="$1/logs/pm2-boot-resync.log"; mkdir -p "$1/logs"
    PATH="$2:$PATH" OMK_ROOT="$OMK_ROOT" bash "$script" --apply ${flag[@]+"${flag[@]}"} > "$log" 2>&1 || rc=$?
    case "$rc" in
        0) log_ok "PM2 부팅 복구 등록 node → $2/node" ;;
        1) log_warn "PM2 부팅 복구 등록을 새 node 로 썼습니다 — 남은 항목은 $log (SSH 만이면 다음 GUI 로그인 때 읽힘)" ;;
        *) log_warn "PM2 부팅 복구 등록을 새 node 로 바꾸지 못했습니다 — $log 확인 후 'bash $script --apply'" ;;
    esac
    return 0
}
pm2_daemon_pm2_version() { # 돌고 있는 데몬의 pm2 판(꺼져 있으면 빈값)
    local pid_file="${PM2_HOME:-$HOME/.pm2}/pm2.pid" pid
    [[ -f "$pid_file" ]] || return 0
    pid="$(tr -d '[:space:]' < "$pid_file" 2>/dev/null)"
    [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null || return 0
    pm2 report 2>/dev/null | sed 's/\x1b\[[0-9;]*m//g' | awk '
        /^--- Daemon -/ { d = 1; next }
        /^--- /         { d = 0 }
        d && /^pm2d version/ { sub(/^[^:]*:[[:space:]]*/, ""); gsub(/[[:space:]]/, ""); print; exit }' || true
}
pm2_daemon_outdated() { grep -q 'In-memory PM2 is out-of-date' <<<"$(pm2 ping 2>&1)"; }
pm2_daemon_switch_now() { # $1=node bin — 이 셸이 PM2 자식이 아닐 때
    PATH="$1:$PATH" "$1/pm2" update >/dev/null 2>&1
}
# 서브셸이 끝나 작업은 launchd/init 아래로 옮겨진다. 지금 실행이 잡은 파이프라인 잠금이 풀린 뒤에 바꾼다 — 실행 도중
# 데몬을 바꾸면 잠금 디렉터리가 남아 다음 주기가 'pipeline busy' 로 멈춘다. 잠금이 15분 넘게 남으면 그냥 바꾼다.
pm2_daemon_switch_detached() { # $1=node bin $2=로그 파일 $3=기다릴 잠금 디렉터리(없으면 빈값)
    ( nohup bash -c 'i=0; while [[ -n "$2" && -d "$2" && $i -lt 900 ]]; do sleep 1; i=$((i+1)); done; sleep 2
        PATH="$1:$PATH" "$1/pm2" update' _ "$1" "${3:-}" > "$2" 2>&1 < /dev/null & )
}
node_runtime_sync() { # $1=llm dir $2=ref → 0 준비됨 · 75 데몬 교체 예약 · 1 실패
    local ldir="$1" want cur bin pm2v pm2want npmwant daemon dpm2 log lock
    want="$(git -C "$ldir" show "$2:.node-version" 2>/dev/null | tr -d '[:space:]' || true)"; want="${want#v}"
    [[ "$want" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 0   # 고정값이 없는 소스 — 할 일 없음
    cur="$(node -p 'process.versions.node' 2>/dev/null || true)"
    pm2v="$(pm2 -v 2>/dev/null | tail -1 || true)"
    # pm2 판 — 갱신할 ref 의 .pm2-version(없으면 지금 쓰던 판). scripts/ci/toolchain-bump.mjs 가 올린다.
    pm2want="$(git -C "$ldir" show "$2:.pm2-version" 2>/dev/null | tr -d '[:space:]' || true)"
    [[ "$pm2want" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || pm2want="$pm2v"
    if [[ "$cur" != "$want" ]]; then
        log_step "Node ${cur:-없음} → $want (.node-version)"
        if has mise; then
            mise install "node@$want" >/dev/null 2>&1 || { log_err "mise install node@$want 실패"; return 1; }
            bin="$(mise where "node@$want" 2>/dev/null)/bin"
        else
            bin="$(node_dist_install "$want")" || return 1
        fi
        [[ -x "$bin/node" ]] || { log_err "node $want 를 찾지 못했습니다 ($bin)"; return 1; }
        toolchain_node_set "$ldir" "$bin"
        export PATH="$bin:$PATH"
        log_ok "node $want — $ldir/.openmake/toolchain.env"
    fi
    bin="$(dirname "$(command -v node)")"
    # npm 판 — 갱신할 ref 의 .npm-version(없으면 node 에 딸린 판 그대로). npm 도 node 마다 따로라 이 node 의 npm 을 맞춘다.
    npmwant="$(git -C "$ldir" show "$2:.npm-version" 2>/dev/null | tr -d '[:space:]' || true)"
    if [[ "$npmwant" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$("$bin/npm" -v 2>/dev/null)" != "$npmwant" ]]; then
        "$bin/npm" install -g --no-audit --no-fund "npm@$npmwant" >/dev/null 2>&1 || { log_err "npm@$npmwant 설치 실패 ($bin)"; return 1; }
        log_ok "npm $npmwant → $bin"
    fi
    # 전역 pm2 는 node 마다 따로다 — 이 node 에 없거나 판이 다르면 고정 판을 깐다.
    if [[ ! -x "$bin/pm2" || ( -n "$pm2want" && "$("$bin/pm2" -v 2>/dev/null | tail -1)" != "$pm2want" ) ]]; then
        "$bin/npm" install -g --no-audit --no-fund "pm2${pm2want:+@$pm2want}" >/dev/null 2>&1 || { log_err "pm2${pm2want:+@$pm2want} 설치 실패 ($bin)"; return 1; }
        log_ok "pm2 ${pm2want:-latest} → $bin"
    fi
    # shellcheck source=/dev/null
    [[ -f "$ldir/scripts/lib/node-version.sh" ]] && . "$ldir/scripts/lib/node-version.sh"
    daemon="$(PATH="$bin:$PATH" pm2_daemon_node_version 2>/dev/null || true)"
    dpm2="$(PATH="$bin:$PATH" pm2_daemon_pm2_version 2>/dev/null || true)"
    # 데몬이 꺼져 있으면 다음 기동이 새 node·pm2 로 뜬다. 데몬의 pm2 판이 CLI 와 다르면 그것도 pm2 update 로 맞춘다.
    # 판 숫자를 못 읽어도(staging 예약 실행에서 빈값이었다) CLI 가 내는 'out-of-date' 안내로 어긋남을 안다 — 그대로 두면
    # 모든 pm2 jlist 출력 앞에 안내가 붙어 JSON 을 읽는 곳(프록시 소유 판정 등)이 깨졌다.
    if [[ -n "$daemon" ]] && PATH="$bin:$PATH" pm2_daemon_outdated; then dpm2="${dpm2:-old}"; [[ "$dpm2" != "$pm2want" ]] || dpm2="old"; fi
    if [[ -z "$daemon" || ( "$daemon" == "$want" && ( -z "$pm2want" || -z "$dpm2" || "$dpm2" == "$pm2want" ) ) ]]; then
        pm2_boot_agent_sync "$ldir" "$bin"; return 0
    fi
    if [[ -n "${pm_id:-}" ]]; then
        log="$ldir/logs/pm2-node-switch.log"; mkdir -p "$ldir/logs"
        lock=""; [[ -n "${OMK_PIPELINE_LOCK_ENV:-}" ]] && declare -F pipeline_dir >/dev/null && lock="$(pipeline_dir "$OMK_PIPELINE_LOCK_ENV")/lock"
        pm2_daemon_switch_detached "$bin" "$log" "$lock"
        log_warn "PM2 데몬(node ${daemon}·pm2 ${dpm2:-?}) → node ${want}·pm2 ${pm2want:-?} 교체를 예약했습니다 (예약 실행은 PM2 자식이라 제자리에서 못 바꿉니다 · $log)"
        return "$NODE_SYNC_DEFERRED"
    fi
    log_step "PM2 데몬(node ${daemon}·pm2 ${dpm2:-?}) → node ${want}·pm2 ${pm2want:-?} (pm2 update — 관리 중인 프로세스가 다시 뜹니다)"
    pm2_daemon_switch_now "$bin" || { log_err "pm2 update 실패 — 'PATH=$bin:\$PATH pm2 update' 를 직접 실행하세요"; return 1; }
    log_ok "PM2 데몬 node $want"
    pm2_boot_agent_sync "$ldir" "$bin"
}

# ── 포트 ─────────────────────────────────────────────────────────────────────
port_in_use()   { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
find_free_port() { # $1=start
    local p="$1" i
    for ((i = 0; i < 200; i++)); do port_in_use "$p" || { printf '%s' "$p"; return 0; }; p=$((p + 1)); done
    return 1
}
# llm .env 에서 API/웹 포트. 웹 포트는 OMK_WEB_PORT 또는 OMK_APP_URL 의 authority 포트.
llm_api_port() { local v; v="$(dotenv_get "$1/.env" PORT)"; printf '%s' "${v:-52416}"; }
llm_web_port() {
    local v url lib="$1/scripts/lib/web-port.sh"
    v="$(dotenv_get "$1/.env" OMK_WEB_PORT)"
    url="$(dotenv_get "$1/.env" OMK_APP_URL)"
    [[ -z "$SCRIPT_DIR" || ! -f "$SCRIPT_DIR/../lib/web-port.sh" ]] || lib="$SCRIPT_DIR/../lib/web-port.sh"
    if [[ -f "$lib" ]]; then
        # shellcheck source=/dev/null
        . "$lib"
        omk_resolve_web_port "$v" "$url"
    else
        # 예전 설치본을 대상으로 curl | bash 에서 단독 실행한 경우.
        [[ -n "$v" ]] || v="$(printf '%s' "$url" | sed -nE 's|.*:([0-9]+)/?$|\1|p')"
        printf '%s' "${v:-3000}"
    fi
}

# ── git ──────────────────────────────────────────────────────────────────────
ensure_git() {
    has git && return 0
    log_warn "git 미설치 — 설치를 시도합니다"
    if has brew; then brew install git
    elif has apt-get; then sudo apt-get update -qq && sudo apt-get install -y git
    elif has dnf; then sudo dnf install -y git
    elif has yum; then sudo yum install -y git
    elif has pacman; then sudo pacman -Sy --noconfirm git
    elif has zypper; then sudo zypper install -y git
    else die "git 을 설치할 수 없습니다 — 직접 설치 후 재실행하세요."
    fi
    has git || die "git 설치 후에도 실행 파일을 찾을 수 없습니다."
}
# reset --keep-env 가 남긴 .env 를 **설치 전에** 되돌린다. 설치 뒤에 되돌리면 늦다 — install.sh 가 새
# POSTGRES_PASSWORD 로 DB 볼륨을 이미 초기화해서, 복원된 옛 비밀번호로는 다음 기동부터 인증이 실패한다
# (2026-09-18 검증에서 실제로 "password authentication failed" 로 깨졌다). 먼저 놓아 두면 gen-env 는
# 보수 모드로 기존 값을 지키고, 새 볼륨은 그 비밀번호로 만들어진다.
restore_env_backup() { # $1=대상 디렉터리 $2=llm|bench
    local src="${OMK_RESTORE_ENV_FROM:-}"
    [[ -n "$src" && -f "$src/$2.env" && ! -f "$1/.env" ]] || return 0
    cp "$src/$2.env" "$1/.env" && log_ok "$2 .env 복원 (설치 전) ← $src"
}
clone_or_keep() { # $1=url $2=ref $3=dir $4=label
    if [[ -f "$3/package.json" && -d "$3/.git" ]]; then
        log_ok "$4 소스 재사용: $3 ($(git -C "$3" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?'))"
    elif [[ -d "$3" ]] && [[ -n "$(ls -A "$3" 2>/dev/null)" ]]; then
        die "$3 이 비어있지 않은데 $4 소스가 아닙니다 — 'omk env reset' 으로 정리하거나 OMK_ROOT 를 바꾸세요."
    else
        log_info "git clone --branch $2 $1 → $3"
        git clone --branch "$2" "$1" "$3" || die "$4 clone 실패 ($1 @ $2)"
    fi
}
# npm install 이 다시 쓴 lock 을 되돌린다 — 그대로 두면 update 의 "미커밋 변경" 검사가 막는다.
# openmake_llm.sh update 도 같은 정리를 하지만, 그 수정 이전 ref 를 설치한 환경은 스스로 못 빠져나온다.
restore_lockfiles() { # $1=dir
    local f
    for f in $(git -C "$1" status --porcelain 2>/dev/null | awk '{print $2}'); do
        case "$f" in package-lock.json|*/package-lock.json) git -C "$1" checkout -- "$f" && log_info "lock 되돌림: $1/$f" ;; esac
    done
    return 0
}
# $2→$3 사이에 package-lock.json 이 바뀌었나 (0=바뀜). openmake_llm.sh deploy 는 의존성을 설치하지 않는다 — 비릴리스 track 은
# openmake_llm.sh update 가, 릴리스 track 은 cmd_env_update 가 이 판정으로 바뀐 lock 에 맞춰 먼저 설치한다
# (2026-10-20: staging 이 9-28 설치본 위에서 3주간 갱신돼 lock 과 다른 node_modules 로 스모크를 통과하고 있었다).
lockfile_changed() { # $1=dir $2=before $3=after
    ! git -C "$1" diff --quiet "$2" "$3" -- package-lock.json
}
# lock 에 맞는 버전으로 제자리 갱신 — npm ci 는 node_modules 를 비워 빌드가 도는 동안 실행 중 앱의 지연 로드가 깨진다.
deps_install() { # $1=dir
    log_step "의존성 설치 (package-lock.json 변경)"
    ( cd "$1" && npm install --no-audit --no-fund ) || die "npm install 실패 ($1) — 의존성을 맞추지 못해 중단합니다"
    restore_lockfiles "$1"
}
# 원격이 앞서 있는지 (fetch 포함). 0=뒤처짐(갱신 필요) 1=최신
repo_behind() { # $1=dir
    git -C "$1" fetch -q --prune 2>/dev/null || return 0
    local h u
    h="$(git -C "$1" rev-parse HEAD 2>/dev/null || echo a)"
    u="$(git -C "$1" rev-parse '@{u}' 2>/dev/null || echo b)"
    [[ "$h" != "$u" ]]
}

# ── health ───────────────────────────────────────────────────────────────────
wait_http() { # $1=url $2=label $3=retries(기본 45) — 2초 간격
    local url="$1" label="$2" n="${3:-45}" i
    for ((i = 1; i <= n; i++)); do
        if curl -fsS --max-time 3 "$url" >/dev/null 2>&1; then log_ok "$label health OK (~$((i * 2))s)"; return 0; fi
        sleep 2
    done
    log_err "$label health 실패: $url"; return 3
}

# ==============================================================================
# bench
# ==============================================================================
bench_pm2_name() { printf 'openmake-bench%s' "$(env_suffix "$1")"; }

# bench .env 를 만들거나 보수한다 — llm 과 짝이 맞는 값만 채우고, 있는 값은 건드리지 않는다.
# OMK_API_KEY 는 자동 발급이 불가(웹 UI 에서 chat 스코프 키 발급) → 비워 두고 summary 에서 안내.
bench_ensure_env() { # $1=bench dir $2=env $3=api port $4=web port $5=auth(1|0)
    local dir="$1" env="$2" api="$3" web="$4" auth="$5" envf="$1/.env" port
    port="$(dotenv_get "$envf" OMKB_PORT)"
    if [[ -z "$port" ]]; then
        port="$(find_free_port "$OMKB_PORT_BASE")" || die "bench 빈 포트 탐색 실패 ($OMKB_PORT_BASE~)"
    fi
    [[ -f "$envf" ]] || printf '# openmake_bench — omk 가 생성. 실값은 이 파일에만 둔다 (sources.yaml 은 ${VAR} 참조만).\n' > "$envf"
    dotenv_set    "$envf" OMK_BASE_URL   "http://localhost:$api/api/v1"
    dotenv_ensure "$envf" OMK_API_KEY    ""
    dotenv_set    "$envf" OMK_WEB_PORT   "$web"
    dotenv_set    "$envf" OMKB_PORT      "$port"
    dotenv_ensure "$envf" OMKB_DATA_DIR  "./data"
    dotenv_ensure "$envf" OMKB_LOG_DIR   "$(logs_dir "$env")"
    if [[ "$env" != "$OMK_DEFAULT_ENV" ]]; then dotenv_set "$envf" OMKB_INSTANCE "$env"; fi
    [[ "$auth" -eq 1 ]] && dotenv_ensure "$envf" OMKB_AUTH openmake
    printf '%s' "$port"
}

bench_build() { # $1=dir
    log_info "bench 의존성 설치 + 빌드"
    ( cd "$1" && npm ci --no-audit --no-fund && ( cd web && npm ci --no-audit --no-fund ) && npm run build ) \
        || die "bench 빌드 실패"
}

bench_pm2_start() { # $1=dir $2=env
    require_pm2
    local name; name="$(bench_pm2_name "$2")"
    # 등록된 앱에 `pm2 start ecosystem` 을 하면 PM2 는 저장해 둔 옛 exec_path·설정으로 재시작할 뿐
    # ecosystem 의 바뀐 script 를 반영하지 않는다(2026-09-18 검증: start.js 로 바꿨는데 server.js 가 계속 떴다).
    # 지우고 새로 등록해 ecosystem 이 언제나 진실이 되게 한다 — bench 는 무상태 API 라 잠깐의 공백은 무해하다.
    if [[ -f "$1/ecosystem.config.cjs" ]]; then
        pm2 describe "$name" >/dev/null 2>&1 && pm2 delete "$name" >/dev/null 2>&1 || true
        ( cd "$1" && pm2 start ecosystem.config.cjs --update-env >/dev/null ) || die "bench PM2 기동 실패"
    else
        # 구 브랜치(ecosystem 없음) 폴백 — `npm start` 를 거친다. dist/server.js 를 PM2 로 직접 띄우면
        # server.ts 의 직접 실행 판정(process.argv[1])이 PM2 컨테이너 스크립트를 보고 거짓이 되어,
        # 서버는 안 뜨고 프로세스만 online 으로 남는다. npm 의 자식 node 는 argv[1] 이 맞다.
        if pm2 describe "$name" >/dev/null 2>&1; then pm2 restart "$name" --update-env >/dev/null
        else ( cd "$1" && pm2 start npm --name "$name" --cwd "$1" --time -- start >/dev/null ); fi
    fi
    log_ok "PM2 $name"
}

bench_install() { # $1=env $2=ref $3=llm dir
    local env="$1" ref="$2" ldir="$3" bdir api web port
    bdir="$(bench_dir "$env")"
    log_step "bench 설치 ($env @ $ref)"
    clone_or_keep "$OMKB_REPO_URL" "$ref" "$bdir" "openmake_bench"
    restore_env_backup "$bdir" bench
    bench_build "$bdir"
    api="$(llm_api_port "$ldir")"; web="$(llm_web_port "$ldir")"
    mkdir -p "$(logs_dir "$env")"
    port="$(bench_ensure_env "$bdir" "$env" "$api" "$web" 1)"
    bench_pm2_start "$bdir" "$env"
    wait_http "http://localhost:$port/api/health" "bench" 30 || exit 3
}

# 마지막으로 빌드·기동에 성공한 커밋이 지금 HEAD 와 같고 PM2 앱이 떠 있으면 빌드·재시작을 건너뛴다 — 운영 파이프라인은
# 같은 릴리스로 10분마다 이 갱신을 끝까지 돌리므로, 건너뛰지 않으면 openmake-bench 가 10분마다 재시작된다.
# 기록은 .git 안에 둔다(작업 트리에 두면 위의 미커밋 변경 검사에 걸린다). 빌드가 실패하면 기록이 남지 않아 다음에 다시 빌드한다.
bench_update() { # $1=env [--force]  (--force: 그대로여도 다시 배포 — env update --redeploy)
    local env="$1" force="${2:-}" bdir name built head; bdir="$(bench_dir "$env")"; name="$(bench_pm2_name "$env")"
    [[ -d "$bdir/.git" ]] || { log_info "bench 없음 — 생략"; return 0; }
    log_step "bench 갱신 ($env)"
    if [[ -n "$(git -C "$bdir" status --porcelain 2>/dev/null)" ]]; then
        die "bench 에 미커밋 로컬 변경이 있어 갱신을 중단합니다: git -C \"$bdir\" status"
    fi
    git -C "$bdir" fetch --prune -q && git -C "$bdir" pull --ff-only || die "bench git pull(ff-only) 실패"
    built="$(git -C "$bdir" rev-parse --absolute-git-dir)/omk-built-sha"; head="$(git -C "$bdir" rev-parse HEAD)"
    if [[ "$force" != --force && -f "$built" && "$(cat "$built")" == "$head" && "$(pm2_status_of "$name")" == online ]]; then
        log_info "bench 최신(${head:0:9})·실행 중 — 빌드·재시작 생략"
        return 0
    fi
    bench_build "$bdir"
    bench_pm2_start "$bdir" "$env"
    wait_http "http://localhost:$(dotenv_get "$bdir/.env" OMKB_PORT)/api/health" "bench" 30 || exit 3
    printf '%s\n' "$head" > "$built"
}

# ==============================================================================
# proxy (Caddy under PM2)
# ==============================================================================
CADDY_BIN=""
caddy_platform() { # → "<os> <arch>" (caddy 릴리스 파일명 규칙)
    local os arch
    case "$(uname -s)" in Darwin) os=mac ;; Linux) os=linux ;; *) return 1 ;; esac
    case "$(uname -m)" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; armv7l) arch=armv7 ;; *) return 1 ;; esac
    printf '%s %s' "$os" "$arch"
}
caddy_version() { local v="${OMK_CADDY_VERSION:-$CADDY_PINNED_VERSION}"; printf '%s' "${v#v}"; }
# 이미 PATH 에 caddy(brew 등)가 있으면 그것을 쓴다 — 판은 그 패키지 관리자가 맞춘다. omk 가 받은 것($OMK_ROOT/bin/caddy)은
# 고정 판과 다르면 다시 받는다(CADDY_REPLACED=1 → 돌고 있는 프록시는 reload 대신 재시작해 새 바이너리로 뜬다).
CADDY_REPLACED=0
proxy_ensure_binary() {
    if has caddy; then CADDY_BIN="$(command -v caddy)"; return 0; fi
    CADDY_BIN="$OMK_ROOT/bin/caddy"
    local plat os arch ver url tmp have
    ver="$(caddy_version)"
    if [[ -x "$CADDY_BIN" ]]; then
        have="$("$CADDY_BIN" version 2>/dev/null | awk '{print $1}')"; have="${have#v}"
        [[ "$have" == "$ver" ]] && return 0
        log_info "caddy ${have:-?} → $ver"
    fi
    plat="$(caddy_platform)" || die "이 플랫폼용 caddy 바이너리를 자동으로 받을 수 없습니다 — caddy 를 직접 설치해 PATH 에 두세요."
    os="${plat% *}"; arch="${plat#* }"
    url="https://github.com/caddyserver/caddy/releases/download/v${ver}/caddy_${ver}_${os}_${arch}.tar.gz"
    log_info "caddy $ver 다운로드 ($os/$arch) → $CADDY_BIN"
    mkdir -p "$OMK_ROOT/bin"; tmp="$(mktemp -d)"
    curl -fsSL "$url" -o "$tmp/caddy.tgz" || { rm -rf "$tmp"; die "caddy 다운로드 실패: $url (OMK_CADDY_VERSION 으로 버전 지정 가능)"; }
    tar -xzf "$tmp/caddy.tgz" -C "$tmp" caddy && chmod +x "$tmp/caddy" && mv "$tmp/caddy" "$CADDY_BIN" \
        || { rm -rf "$tmp"; die "caddy 설치 실패: $CADDY_BIN"; }
    rm -rf "$tmp"; CADDY_REPLACED=1
}
proxy_template() {
    # 레포 안의 템플릿이 SoT. 레포 밖(curl 실행)이면 설치된 llm 의 것을 쓴다.
    local cand
    for cand in "${SCRIPT_DIR:+$SCRIPT_DIR/../caddy/instance.caddy.tmpl}" "$1/scripts/caddy/instance.caddy.tmpl"; do
        [[ -n "$cand" && -f "$cand" ]] && { printf '%s' "$cand"; return 0; }
    done
    return 1
}
proxy_root_caddyfile() {
    local dir; dir="$(proxy_dir)"; mkdir -p "$dir/caddy.d"
    # 이미 있으면 그대로 — 단 omk 가 만든 옛 파일에 skip_install_trust 가 없으면 다시 쓴다(내부 HTTPS 의
    # tls internal 이 PM2 아래에서 시스템 신뢰 저장소 설치를 시도하지 않게. 신뢰 등록은 설치 스크립트가 한다).
    if [[ -f "$dir/Caddyfile" ]]; then
        grep -q 'skip_install_trust' "$dir/Caddyfile" && return 0
        head -1 "$dir/Caddyfile" | grep -q '^# omk 가 생성' || return 0
    fi
    cat > "$dir/Caddyfile" <<EOF
# omk 가 생성 — 환경별 블록은 caddy.d/<env>.caddy (omk proxy render <env>). 이 파일은 손대지 않는다.
{
	admin $OMK_CADDY_ADMIN
	skip_install_trust
}
import $dir/caddy.d/*.caddy
EOF
}
# llm/bench .env 의 포트로 caddy.d/<env>.caddy 를 만든다. 프록시 포트는 .env(OMK_PROXY_PORT)가 진실.
proxy_render() { # $1=env
    local env="$1" ldir tmpl dir out pport api web bench_port
    ldir="$(llm_dir "$env")"; dir="$(proxy_dir)"
    [[ -f "$ldir/.env" ]] || die "$ldir/.env 없음 — llm 이 설치되지 않았습니다"
    tmpl="$(proxy_template "$ldir")" || die "instance.caddy.tmpl 을 찾을 수 없습니다"
    proxy_root_caddyfile
    pport="$(dotenv_get "$ldir/.env" OMK_PROXY_PORT)"
    if [[ -z "$pport" ]]; then
        pport="$(find_free_port "$OMK_PROXY_PORT_BASE")" || die "프록시 빈 포트 탐색 실패 ($OMK_PROXY_PORT_BASE~)"
        dotenv_set "$ldir/.env" OMK_PROXY_PORT "$pport"
    fi
    dotenv_set "$ldir/.env" OMK_PROXY_DIR "$dir"        # openmake_llm.sh sync_caddyfile 이 이 키를 보고 호스트 Caddyfile 복사를 건너뛴다
    api="$(llm_api_port "$ldir")"; web="$(llm_web_port "$ldir")"
    bench_port="$(dotenv_get "$(bench_dir "$env")/.env" OMKB_PORT)"
    out="$dir/caddy.d/$env.caddy"
    sed -e "s|{{ENV}}|$env|g" -e "s|{{PROXY_PORT}}|$pport|g" -e "s|{{API_PORT}}|$api|g" \
        -e "s|{{WEB_PORT}}|$web|g" -e "s|{{BENCH_PORT}}|${bench_port:-0}|g" "$tmpl" > "$out"
    log_ok "프록시 설정 → $out (:$pport → api :$api / web :$web)"
    env_apply_origins "$ldir"
    https_render "$env"
}
# 프록시 포트로 접속하면 브라우저의 Origin 은 http://<호스트>:<프록시포트> 이고 채팅 소켓도 그 주소로 붙는다
# (use-chat-socket.ts). 서버는 CORS_ORIGINS 와 정확히 일치하는 Origin 만 받으므로 그 주소를 넣어 둔다 —
# localhost 는 항상, 다른 기기용 호스트는 .env 의 OMK_ENV_HOSTS(CSV · `omk env expose`)에서.
ORIGINS_CHANGED=0
env_apply_origins() { # $1=llm dir
    local envf="$1/.env" pport hosts h add before after
    ORIGINS_CHANGED=0
    pport="$(dotenv_get "$envf" OMK_PROXY_PORT)"; [[ -n "$pport" ]] || return 0
    hosts="$(csv_union "localhost,127.0.0.1" "$(dotenv_get "$envf" OMK_ENV_HOSTS)")"
    add=""; for h in $(printf '%s' "$hosts" | tr ',' ' '); do add="${add:+$add,}http://$h:$pport"; done
    before="$(dotenv_get "$envf" CORS_ORIGINS)"; after="$(csv_union "$before" "$add")"
    [[ "$before" == "$after" ]] || { dotenv_set "$envf" CORS_ORIGINS "$after"; ORIGINS_CHANGED=1; }
    return 0
}
proxy_running() { has pm2 && pm2 describe "$OMK_PROXY_APP" >/dev/null 2>&1; }
# 프록시는 호스트당 하나(PM2 앱 이름·admin 포트가 고정)다. 다른 OMK_ROOT 에서 띄운 것에 이쪽 설정을 reload 하면
# 그쪽 환경들의 라우팅이 통째로 사라진다 — PM2 앱의 cwd 가 이 OMK_ROOT 의 caddy 디렉터리일 때만 우리 것이다.
proxy_is_ours() { proxy_running && [[ "$(pm2_app_cwd "$OMK_PROXY_APP")" == "$(proxy_dir)" ]]; }
proxy_start_or_reload() {
    require_pm2; proxy_ensure_binary
    local dir; dir="$(proxy_dir)"
    "$CADDY_BIN" validate --config "$dir/Caddyfile" --adapter caddyfile >/dev/null 2>&1 \
        || die "Caddyfile 검증 실패: $dir/Caddyfile"
    if proxy_running && ! proxy_is_ours; then
        die "프록시($OMK_PROXY_APP)가 다른 OMK_ROOT($(pm2_app_cwd "$OMK_PROXY_APP"))에서 돌고 있습니다 — 이쪽 설정으로 덮어쓰지 않습니다."
    fi
    if proxy_is_ours && [[ $CADDY_REPLACED -eq 1 ]]; then
        pm2 restart "$OMK_PROXY_APP" >/dev/null && { log_ok "프록시 재시작 (caddy $(caddy_version))"; return 0; }
    fi
    if proxy_is_ours; then
        "$CADDY_BIN" reload --config "$dir/Caddyfile" --adapter caddyfile --address "$OMK_CADDY_ADMIN" >/dev/null 2>&1 \
            && { log_ok "프록시 reload"; return 0; }
        log_warn "reload 실패 — PM2 재시작으로 대체"; pm2 restart "$OMK_PROXY_APP" >/dev/null; return 0
    fi
    # 다른 caddy(brew services 등)가 같은 admin 포트를 쥐고 있으면 우리 프록시가 못 뜬다 — 먼저 알린다.
    local aport="${OMK_CADDY_ADMIN##*:}"
    if port_in_use "$aport"; then
        die "caddy admin 포트 $aport 를 다른 프로세스가 사용 중 — 기존 caddy 를 멈추거나(brew services stop caddy) OMK_CADDY_ADMIN 을 바꾸세요."
    fi
    ( cd "$dir" && pm2 start "$CADDY_BIN" --name "$OMK_PROXY_APP" --interpreter none --time \
        -- run --config "$dir/Caddyfile" --adapter caddyfile >/dev/null ) || die "프록시 PM2 기동 실패"
    log_ok "PM2 $OMK_PROXY_APP (caddy)"
}
proxy_remove() { # $1=env
    local f; f="$(proxy_dir)/caddy.d/$1.caddy"
    rm -f "$(proxy_dir)/caddy.d/$1-https.caddy"
    [[ -f "$f" ]] || return 0
    rm -f "$f"; log_ok "프록시 설정 제거: $f"
    proxy_is_ours && { proxy_ensure_binary; "$CADDY_BIN" reload --config "$(proxy_dir)/Caddyfile" --adapter caddyfile --address "$OMK_CADDY_ADMIN" >/dev/null 2>&1 || true; }
    return 0
}
cmd_proxy() {
    local sub="${1:-}"; shift || true
    case "$sub" in
        render) [[ -n "${1:-}" ]] || usage_die "omk proxy render <env>"; validate_env "$1"; load_toolchain "$(llm_dir "$1")"; proxy_render "$1"; proxy_start_or_reload ;;
        reload) load_toolchain "$(llm_dir "$OMK_DEFAULT_ENV")"; proxy_start_or_reload ;;
        status) has pm2 && pm2 describe "$OMK_PROXY_APP" 2>/dev/null | grep -E 'status|uptime' || log_info "프록시 PM2 앱 없음"
                ls -1 "$(proxy_dir)/caddy.d/" 2>/dev/null || true ;;
        *) usage_die "omk proxy render <env> | reload | status" ;;
    esac
}

# ==============================================================================
# omk 래퍼 — $OMK_ROOT/bin/omk 가 설치된 환경 중 하나의 omk.sh 로 exec 한다
# ==============================================================================
install_wrapper() {
    mkdir -p "$OMK_ROOT/bin"
    cat > "$OMK_ROOT/bin/omk" <<'EOF'
#!/usr/bin/env bash
# omk 래퍼 — 설치된 환경(online → staging → 그 외)의 scripts/env/omk.sh 로 넘긴다. omk 가 생성.
# 'omk dev …' 만은 작업 클론을 다루므로, openmake_llm 작업 클론 안(~/.openmake 밖)에서 치면 그 클론의 omk.sh 를 쓴다.
root="${OMK_ROOT:-$HOME/.openmake}"
if [[ "${1:-}" == dev ]]; then
    top="$(git rev-parse --show-toplevel 2>/dev/null || true)"
    real="$(cd "$root" 2>/dev/null && pwd -P || true)"   # git 은 실제 경로를 준다(/tmp → /private/tmp 등)
    case "$top/" in
        /|"$root"/*|"${real:-$root}"/*) ;;
        *) [[ -f "$top/openmake_llm.sh" && -f "$top/scripts/env/omk.sh" ]] && exec bash "$top/scripts/env/omk.sh" "$@" ;;
    esac
fi
for e in online staging $(ls -1 "$root" 2>/dev/null); do
    s="$root/$e/llm/scripts/env/omk.sh"
    [[ -f "$s" ]] && exec bash "$s" "$@"
done
echo "omk.sh 를 찾을 수 없습니다 — 먼저 환경을 설치하세요: curl -fsSL https://raw.githubusercontent.com/openmake/openmake_llm/main/scripts/env/omk.sh | bash -s -- env install <env>" >&2
exit 1
EOF
    chmod +x "$OMK_ROOT/bin/omk"
    case ":$PATH:" in *":$OMK_ROOT/bin:"*) ;; *) log_info "PATH 에 추가하면 어디서나 'omk' 로 실행: export PATH=\"$OMK_ROOT/bin:\$PATH\"" ;; esac
}

# ==============================================================================
# env autoupdate — PM2 cron 앱 (OS 스케줄러 대신 PM2 로 3 OS 동일)
# ==============================================================================
updater_name() { printf 'omk-updater-%s' "$1"; }
# ── DB 백업 ───────────────────────────────────────────────────────────────────
# 기준은 레포의 scripts/backups/db-backup.sh 다(pg_dump -Fc · 보존기간 정리 · 무결성 확인 · --dry-run). omk 는 "어느 환경의
# 것을 어디에"만 정한다: 기본 위치는 **환경 디렉터리 밖** $OMK_ROOT/backups/<env> — `env reset` 으로 환경을 지워도 남는다.
# 그 환경의 .env 에 BACKUP_DIR 이 있으면 그쪽을 따른다. 매일 돌리려면 --schedule(PM2 cron 앱 omk-backup-<env>).
backup_dir()  { local v; v="$(dotenv_get "$(llm_dir "$1")/.env" BACKUP_DIR)"; printf '%s' "${v:-$OMK_ROOT/backups/$1}"; }
backup_name() { printf 'omk-backup-%s' "$1"; }
env_backup_run() { # $1=env [추가 인자…]
    local env="$1" ldir; shift; ldir="$(llm_dir "$env")"
    [[ -x "$ldir/scripts/backups/db-backup.sh" ]] || { log_warn "$ldir 에 db-backup.sh 가 없습니다"; return 1; }
    ( cd "$ldir" && BACKUP_DIR="${BACKUP_FIXED_DIR:-$(backup_dir "$env")}" ./scripts/backups/db-backup.sh "$@" )
}
# 올리는 동안 쓸 백업 폴더의 물리 경로 — 한 번 정해 백업과 정리에 같은 값을 넘긴다. 상대 경로는 설치 폴더에서 푼다(백업이 도는 곳).
# 줄바꿈 같은 제어 문자가 든 경로는 값으로 넘기다 달라질 수 있어 받지 않는다.
# CDPATH 가 있으면 cd 가 다른 곳의 같은 이름 폴더로 가므로 지우고, 상대 경로는 ./ 로 못박는다.
env_backup_fixed_dir() {
    local dir; dir="$(backup_dir "$1")"; [[ "$dir" == /* ]] || dir="./$dir"
    unset CDPATH; cd "$(llm_dir "$1")" >/dev/null && mkdir -p "$dir" && cd -P "$dir" >/dev/null && [[ "$PWD" != *[[:cntrl:]]* ]] && printf '%s' "$PWD"
}
env_backup_inside() { # 확정한 폴더가 $OMK_ROOT 안인가 — 밖(.env 의 BACKUP_DIR 로 옮긴 곳)에서는 개수로 세지 않고 보존 기간만 쓴다
    local root; root="$(unset CDPATH; cd -P "$OMK_ROOT" && pwd -P)" && [[ "$1" == "$root"/* ]]
}
# 새 판을 올리기 전의 백업: env, 확정한 폴더. 이때는 아무것도 지우지 않는다. $OMK_ROOT 안에서만 올리기 전 백업으로 이름 지어 개수로 센다.
# 환경 변수로 전하는 것은 설치본이 옛 db-backup.sh 여도 그대로 돌게 하려는 것이다.
env_backup_pre_update() {
    local mark=""; ! env_backup_inside "$2" || mark=1
    ( export BACKUP_SKIP_PRUNE=1 BACKUP_PRE_UPDATE="$mark" BACKUP_FIXED_DIR="$2"; env_backup_run "$1" )
}
# 올리기가 성공한 뒤의 정리: env, 확정한 폴더. 지금 도는 서버가 올린 커밋이라고 답한 뒤에만 지운다. 정리하지 못해도 올리기는 성공이다.
env_backup_prune() {
    local env="$1" dir="$2" ldir i; ldir="$(llm_dir "$env")"
    [[ -f "$ldir/scripts/backups/prune-update-backups.sh" ]] || return 0
    for i in 1 2 3 4 5 6; do
        if declare -F pipeline_identity >/dev/null && ( pipeline_identity "$env" "$(git -C "$ldir" rev-parse HEAD)" ) >/dev/null 2>&1; then
            ( env_backup_inside "$dir" || export BACKUP_KEEP_PRE_UPDATE=0
              unset CDPATH; cd "$ldir" && BACKUP_DIR="$dir" bash scripts/backups/prune-update-backups.sh ) || log_warn "오래된 백업을 정리하지 못했습니다 ($env)"
            return 0
        fi
        [[ $i -eq 6 ]] || sleep "${OMK_BACKUP_PRUNE_INTERVAL:-5}"
    done
    log_warn "지금 도는 서버가 올린 판인지 확인하지 못해 오래된 백업을 지우지 않았습니다 ($env)"
}
cmd_env_backup() { # env [--schedule ['CRON']] [--off] [--list] [--dry-run]
    local env="$1"; shift; local mode="run" cron="$OMK_BACKUP_CRON" ldir name
    ldir="$(llm_dir "$env")"; name="$(backup_name "$env")"
    [[ -f "$ldir/.env" ]] || die "$ldir/.env 없음 — 'omk env install $env' 먼저"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --schedule) mode="schedule"; if [[ -n "${2:-}" && "${2:-}" != --* ]]; then cron="$2"; shift; fi ;;
            --off) mode="off" ;; --list) mode="list" ;; --dry-run) mode="dry" ;;
            *) usage_die "알 수 없는 옵션: $1" ;;
        esac; shift
    done
    load_toolchain "$ldir"
    case "$mode" in
        run)  env_backup_run "$env" || die "백업 실패 ($env)"; log_ok "백업 위치: $(backup_dir "$env")" ;;
        dry)  env_backup_run "$env" --dry-run ;;
        list) ls -lh "$(backup_dir "$env")" 2>/dev/null || log_info "백업 없음: $(backup_dir "$env")" ;;
        off)  require_pm2; pm2 describe "$name" >/dev/null 2>&1 && pm2 delete "$name" >/dev/null && log_ok "$name 제거" || log_info "$name 없음" ;;
        schedule)
            require_pm2
            [[ -f "$ldir/scripts/env/omk.sh" ]] || die "$ldir 에 omk.sh 가 없습니다 (브랜치가 오래됐을 수 있음)"
            pm2 describe "$name" >/dev/null 2>&1 && pm2 delete "$name" >/dev/null 2>&1 || true
            ( cd "$ldir" && pm2 start "$ldir/scripts/env/omk.sh" --name "$name" --interpreter bash --no-autorestart \
                --cron-restart "$cron" --time -- env backup "$env" >/dev/null ) || die "$name 등록 실패"
            log_ok "$name 등록 — '$cron' 마다 백업 → $(backup_dir "$env") (pm2 logs $name)" ;;
    esac
}

cmd_env_verify_unlocked() { # env [--list] [--sha FULL_SHA]
    local env="$1"; shift; local list=0 requested_sha=""
    OMK_VERIFY_COMPLETED_SHA=""
    while [[ $# -gt 0 ]]; do case "$1" in --sha) requested_sha="${2:-}"; shift ;; --list) list=1 ;; -y|--yes) ASSUME_YES=1 ;; *) usage_die "알 수 없는 옵션: $1" ;; esac; shift; done
    local ldir v; ldir="$(llm_dir "$env")"
    [[ -d "$ldir/.git" ]] || die "$ldir 가 없습니다 — 'omk env install $env' 먼저"
    if [[ $list -eq 1 ]]; then
        release_gate_fetch "$ldir" || log_warn "확인 기록을 받지 못했습니다 — 이 클론이 가진 기록만 보여 줍니다"
        for v in $(git -C "$ldir" for-each-ref --sort=-committerdate --format='%(objectname)' "$OMK_VERIFIED_REFS/"); do git -C "$ldir" log -1 --format='%h  %cs  %s' "$v"; done
        return 0
    fi
    [[ "$(dotenv_get "$ldir/.env" OMK_TRACK)" != "release" ]] || die "$env 는 릴리스를 따르는 환경입니다 — 확인은 main 을 따르는 환경(staging)에서 합니다"
    log_step "확인 기록: $env"
    [[ -z "$(git -C "$ldir" status --porcelain)" ]] || die "$ldir 에 커밋되지 않은 변경이 있습니다 — 확인한 것이 이 커밋이라고 할 수 없습니다"
    git -C "$ldir" fetch -q origin || die "origin 을 받을 수 없습니다 ($ldir)"
    git -C "$ldir" merge-base --is-ancestor HEAD refs/remotes/origin/main 2>/dev/null || die "HEAD 가 origin/main 에 없습니다 — 머지된 main 만 확인 대상입니다"
    local sha; sha="$(git -C "$ldir" rev-parse HEAD)"
    [[ -z "$requested_sha" ]] || [[ "$requested_sha" == "$sha" ]] || die "Requested SHA differs from HEAD"
    [[ "$sha" == "$(git -C "$ldir" rev-parse refs/remotes/origin/main)" ]] || die "Verify requires current origin/main SHA"
    pipeline_verify_proof "$env" "$sha"
    confirm "$env 의 $(git -C "$ldir" log -1 --format='%h %s') 을(를) 확인 완료로 기록합니다. 계속할까요?" || return 0
    verified_push "$ldir" "$OMK_VERIFY_PUSH_URL" || die "기록을 push 하지 못했습니다 ($OMK_VERIFY_PUSH_URL) — 쓰기 권한이 필요합니다 (README 의 '릴리스 게이트')"
    # shellcheck disable=SC2034 # Consumed by pipeline_approve in pipeline.sh.
    OMK_VERIFY_COMPLETED_SHA="$sha"
    log_ok "$(git -C "$ldir" rev-parse --short HEAD) 확인 완료 — 이 커밋에서 나온 릴리스만 게이트를 통과합니다"
}

cmd_env_autoupdate() { # env [--every CRON] [--off]
    local env="$1"; shift; local cron="$OMK_AUTOUPDATE_CRON" off=0
    while [[ $# -gt 0 ]]; do case "$1" in --every) cron="${2:-}"; shift ;; --off) off=1 ;; *) usage_die "알 수 없는 옵션: $1" ;; esac; shift; done
    local ldir name; ldir="$(llm_dir "$env")"; name="$(updater_name "$env")"
    load_toolchain "$ldir"; require_pm2
    if [[ $off -eq 1 ]]; then
        pm2 describe "$name" >/dev/null 2>&1 && pm2 delete "$name" >/dev/null && log_ok "$name 제거" || log_info "$name 없음"
        return 0
    fi
    [[ -f "$ldir/scripts/env/omk.sh" ]] || die "$ldir 에 omk.sh 가 없습니다 (브랜치가 오래됐을 수 있음)"
    pm2 describe "$name" >/dev/null 2>&1 && pm2 delete "$name" >/dev/null 2>&1 || true
    # 표지 토큰을 넣은 환경만 갱신 뒤 스모크·결과 표지까지 간다 — 토큰이 없으면 갱신만 한다.
    local report=""; [[ -z "$(dotenv_get "$ldir/.env" OMK_STATUS_TOKEN)" ]] || report="--report"
    # autorestart 끄고 cron 으로만 깨운다 — 한 번 돌고 종료하는 one-shot 잡.
    # shellcheck disable=SC2086  # $report 는 비어 있으면 인자가 되지 않아야 한다
    ( cd "$ldir" && pm2 start "$ldir/scripts/env/omk.sh" --name "$name" --interpreter bash --no-autorestart \
        --cron-restart "$cron" --time -- env update "$env" --if-behind --yes $report >/dev/null ) || die "$name 등록 실패"
    log_ok "$name 등록 — '$cron' 마다 원격이 앞서면 갱신${report:+ → 스모크 → 결과 표지 $(status_context "$env")} (pm2 logs $name)"
}

# ==============================================================================
# 스모크 · 결과 표지 — 갱신한 설치본이 실제로 도는지 사람 없이 보고, 그 커밋에 결과를 붙인다
# ==============================================================================
# 스스로 갱신하는 환경은 "누가 확인했는가"가 비므로, 갱신 뒤 스모크를 돌려 그 커밋에 GitHub 커밋 상태
# omk/env-<env> 를 남긴다. dev → main 자동 머지는 이 표지를 필수 체크로 읽는다 — 표지는 확인한 커밋에 붙으므로
# 환경이 아직 받지 않은 커밋은 저절로 기다린다.
#   .env 키:  OMK_SMOKE_EMAIL / OMK_SMOKE_PASSWORD   스모크가 로그인할 그 환경의 계정
#            OMK_STATUS_TOKEN                        커밋 상태 쓰기 권한만 있는 토큰
#            OMK_DISPATCH_TOKEN                      Actions 쓰기 권한만 있는 토큰 — approve 직후 release-verified 를 깨운다
SMOKE_WHY=""     # 방금 실패한 항목의 이유
SMOKE_COOKIE_JAR=""   # 로그인이 받은 쿠키 jar(인증·CSRF 쿠키) — 채팅이 쓰고, 스모크가 끝나면(중단돼도) 지운다
smoke_cleanup_jar() { [[ -z "$SMOKE_COOKIE_JAR" ]] || rm -f "$SMOKE_COOKIE_JAR"; SMOKE_COOKIE_JAR=""; }
json_str() { local s="$1"; s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; printf '"%s"' "$s"; }
smoke_code() { # $1=본문을 받을 파일 $2=url [curl 인자…] → HTTP 코드 (연결 실패 000)
    local out="$1" url="$2" c; shift 2
    c="$(curl -sS -o "$out" -w '%{http_code}' --max-time "$OMK_SMOKE_TIMEOUT" "$@" "$url" 2>/dev/null)" || c=000
    printf '%s' "${c:-000}"
}
# Next 는 rewrites(/api · /generated)의 대상을 빌드 때 굳힌다 — 빌드본이 본 포트가 지금 .env 의 API 포트여야 한다.
web_manifest_api_port() { # $1=llm dir → 빌드본이 가리키는 API 포트 (빌드본이 없으면 빈 값)
    grep -o 'localhost:[0-9]*/generated/' "$1/apps/web/.next/routes-manifest.json" 2>/dev/null | head -1 | tr -cd '0-9' || true
}
smoke_check_health() { # $1=llm dir
    local c; c="$(smoke_code /dev/null "http://localhost:$(llm_api_port "$1")/health")"
    [[ "$c" == 200 ]] || { SMOKE_WHY="/health → $c"; return 1; }
}
smoke_check_manifest() {
    local built api; built="$(web_manifest_api_port "$1")"; api="$(llm_api_port "$1")"
    [[ "$built" == "$api" ]] || { SMOKE_WHY="빌드본은 API 포트 ${built:-없음} 을 보는데 .env 는 $api 입니다 — 다시 빌드해야 합니다"; return 1; }
}
smoke_check_generated() { # 웹 포트로 묻는다 — API 까지 닿으면 없는 파일은 404 다
    local c; c="$(smoke_code /dev/null "http://localhost:$(llm_web_port "$1")/generated/omk-smoke-none.png")"
    [[ "$c" == 404 ]] || { SMOKE_WHY="웹의 /generated → $c (API 에 닿으면 404)"; return 1; }
}
smoke_jar_cookie() { awk -v n="$2" '$6==n{print $7}' "$1" 2>/dev/null | tail -1; } # $1=jar $2=쿠키 이름 → 값
smoke_check_login() {
    local email pass c jar csrf
    email="$(dotenv_get "$1/.env" OMK_SMOKE_EMAIL)"; pass="$(dotenv_get "$1/.env" OMK_SMOKE_PASSWORD)"
    [[ -n "$email" && -n "$pass" ]] || { SMOKE_WHY=".env 에 OMK_SMOKE_EMAIL / OMK_SMOKE_PASSWORD 가 없습니다"; return 1; }
    # 브라우저처럼 쿠키로 로그인한다 — 토큰을 본문에서 읽어 헤더로 넘기지 않는다(인증 쿠키는 jar 에만 남는다).
    # 로그인은 CSRF 검사를 받는다(쿠키와 헤더의 토큰이 같아야 한다) — 먼저 발급받아 jar 의 쿠키와 헤더 둘 다에 싣는다.
    jar="$(mktemp)"
    smoke_code /dev/null "http://localhost:$(llm_api_port "$1")/api/csrf-token" -c "$jar" >/dev/null
    csrf="$(smoke_jar_cookie "$jar" csrf_token)"
    [[ -n "$csrf" ]] || { rm -f "$jar"; SMOKE_WHY="CSRF 토큰을 받지 못함"; return 1; }
    c="$(smoke_code /dev/null "http://localhost:$(llm_api_port "$1")/api/auth/login" -b "$jar" -c "$jar" \
        -H 'Content-Type: application/json' -H "X-CSRF-Token: $csrf" \
        -d "{\"email\":$(json_str "$email"),\"password\":$(json_str "$pass")}")"
    if [[ "$c" == 200 && -n "$(smoke_jar_cookie "$jar" auth_token)" ]]; then SMOKE_COOKIE_JAR="$jar"; return 0; fi
    rm -f "$jar"; SMOKE_WHY="로그인 → $c"; return 1
}
# /ready 본문의 멈춘 백그라운드 루프 → "이름 마지막 실행 시각" 을 쉼표로 (#1478). node 가 없거나 본문을 읽지 못하면 빈 값.
ready_background_failures() { # $1=/ready 본문 파일
    has node || return 0
    node -e '
        let d = {}; try { const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); d = (j && j.data) || j || {}; } catch {}
        const b = d.background; if (!b || b.ok !== false) process.exit(0);
        const bad = Object.entries(b.loops || {}).filter(([, v]) => v && v.enabled && v.ok === false);
        process.stdout.write(bad.map(([k, v]) => `${k} 마지막 실행 ${v.lastRunAt || "없음"}`).join(", "));' "$1" 2>/dev/null || true
}
# 쓰기 없는 준비 확인 — LLM 노드 연결·DB·기본 모델이 노드 목록에 있는지·백그라운드 루프가 도는지(apps/api health.controller 의 GET /ready).
# 재기동 직후에는 노드 첫 확인 전이라 잠깐 503 일 수 있어 OMK_SMOKE_READY_WAIT 까지 기다린다.
smoke_check_ready() {
    local body c waited=0 why=""; body="$(mktemp)"
    while :; do
        c="$(smoke_code "$body" "http://localhost:$(llm_api_port "$1")/ready")"
        [[ "$c" != 200 && $waited -lt $OMK_SMOKE_READY_WAIT ]] || break
        sleep 3; waited=$((waited + 3))
    done
    grep -q '"dbConnected":false' "$body" 2>/dev/null && why="$why DB 연결 안 됨"
    grep -q '"onlineNodes":0' "$body" 2>/dev/null && why="$why LLM 노드 없음"
    grep -q '"listed":false' "$body" 2>/dev/null && why="$why 기본 모델이 LLM 노드 목록에 없음(LLM_DEFAULT_MODEL·게이트웨이 확인)"
    local bg; bg="$(ready_background_failures "$body")"
    [[ -n "$bg" ]] && why="$why 백그라운드 루프 멈춤($bg)"
    rm -f "$body"
    [[ "$c" == 200 ]] || { SMOKE_WHY="/ready → $c${why:+ —$why}"; return 1; }
}
smoke_check_chat() {
    [[ -n "$SMOKE_COOKIE_JAR" && -s "$SMOKE_COOKIE_JAR" ]] || { SMOKE_WHY="로그인하지 못해 건너뜀"; return 1; }
    # 쿠키 인증 요청은 CSRF 검사를 받는다(Bearer 만 면제) — jar 의 csrf_token 을 헤더에도 싣는다.
    local body c good=0; body="$(mktemp)"
    # jar 는 http://localhost 로 보낸다 — Secure 쿠키는 curl 의 localhost 예외(curl ≥ 7.79)로만 실린다.
    c="$(smoke_code "$body" "http://localhost:$(llm_api_port "$1")/api/chat" -b "$SMOKE_COOKIE_JAR" -H 'Content-Type: application/json' \
        -H "X-CSRF-Token: $(smoke_jar_cookie "$SMOKE_COOKIE_JAR" csrf_token)" -d '{"message":"ping"}')"
    grep -q '"success":true' "$body" 2>/dev/null && good=1; rm -f "$body"
    [[ "$c" == 200 && $good -eq 1 ]] || { SMOKE_WHY="채팅 1회 → $c"; return 1; }
}
# 릴리스를 따르는 환경(OMK_TRACK=release — 기본 online)은 쓰기 없는 검사만 한다. 그 커밋의 코드 동작은 같은 커밋으로 staging 에서
# 이미 확인했고(omk env verify 가 릴리스 조건), 운영에서 새로 생길 수 있는 고장은 연결·설정이라 /ready 가 본다. 채팅 1회는 대화
# 기록·모델 호출·사용량을 남긴다. 그 밖의 환경(dev·staging)은 코드 동작 확인이 몫이라 채팅까지 본다.
smoke_checks_for() { # $1=llm dir → 공백 구분 검사 이름
    if [[ "$(dotenv_get "$1/.env" OMK_TRACK)" == release ]]; then printf 'health manifest generated login ready'
    else printf 'health manifest generated login ready chat'; fi
}
cmd_env_smoke() { # env [--report]
    local env="$1"; shift; local report=0
    while [[ $# -gt 0 ]]; do case "$1" in --report) report=1 ;; *) usage_die "알 수 없는 옵션: $1" ;; esac; shift; done
    local ldir c failed=""; ldir="$(llm_dir "$env")"
    [[ -d "$ldir/.git" ]] || die "$ldir 가 없습니다 — 'omk env install $env' 먼저"
    log_step "스모크: $env"
    local checks; checks="$(smoke_checks_for "$ldir")"
    [[ " $checks " == *" chat "* ]] || log_info "릴리스를 따르는 환경 — 쓰기 없는 검사만(채팅 제외)"
    # 검사는 subshell 에서 돈다 — 인증 쿠키가 든 jar 를 그 subshell 의 trap 이 지운다(정상 종료·die·Ctrl-C·TERM 모두).
    # 호출한 쪽의 trap(예: pipeline_locked 의 lock 해제)은 읽지도 바꾸지도 않는다.
    (
        trap smoke_cleanup_jar EXIT; trap 'exit 130' INT; trap 'exit 143' TERM
        SMOKE_COOKIE_JAR=""
        for c in $checks; do
            SMOKE_WHY=""
            if "smoke_check_$c" "$ldir"; then log_ok "$c"; else log_err "$c — $SMOKE_WHY"; failed="$failed $c"; fi
        done
        smoke_cleanup_jar
        if [[ $report -eq 1 ]]; then
            state=success desc="스모크 통과"; [[ -z "$failed" ]] || { state=failure; desc="스모크 실패:$failed"; }
            status_report "$env" "$(git -C "$ldir" rev-parse HEAD)" "$state" "$desc" || log_warn "결과 표지를 붙이지 못했습니다"
        fi
        [[ -z "$failed" ]] || { log_err "$env 스모크 실패:$failed"; exit 3; }
        log_ok "$env 스모크 통과"
    )
}

status_context()   { printf 'omk/env-%s' "$1"; }
status_marker()    { printf '%s/.omk-status' "$(env_dir "$1")"; }   # 마지막으로 붙인 "<커밋> <결과>"
update_failed_marker() { printf '%s/.omk-update-failed' "$(env_dir "$1")"; }   # 지난 갱신이 실패했다는 표시
update_retry_pending() { [[ -f "$(update_failed_marker "$1")" ]]; }   # 지난 갱신이 실패했나 — 그러면 --redeploy 로 다시 갱신
update_failed_record() { # $1=env $2=갱신 종료 코드 — 실패면 기억하고, 성공이면 지운다(env_update_report·파이프라인 공용)
    if [[ $2 -ne 0 ]]; then : > "$(update_failed_marker "$1")"; else rm -f "$(update_failed_marker "$1")"; fi
}
status_repo_slug() { # $1=dir → owner/repo
    git -C "$1" remote get-url origin 2>/dev/null | sed -E 's#^(https?://[^/]+/|ssh://[^/]+/|[^@/]+@[^:/]+:)##; s#\.git$##'
}
status_post() { # $1=llm dir $2=env $3=커밋 $4=success|failure $5=설명
    local token slug c
    token="$(dotenv_get "$1/.env" OMK_STATUS_TOKEN)"; slug="$(status_repo_slug "$1")"
    [[ -n "$token" && -n "$slug" ]] || { log_warn ".env 에 OMK_STATUS_TOKEN 이 없어 결과 표지를 붙이지 않습니다"; return 1; }
    c="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -X POST "$OMK_GITHUB_API/repos/$slug/statuses/$3" \
        -H "Authorization: Bearer $token" -H 'Accept: application/vnd.github+json' \
        -d "{\"state\":\"$4\",\"context\":\"$(status_context "$2")\",\"description\":$(json_str "$5")}" 2>/dev/null)" || c=000
    [[ "$c" == 201 ]] || { log_warn "결과 표지 실패 ($c) — 토큰의 커밋 상태 쓰기 권한을 확인하세요"; return 1; }
    log_ok "결과 표지 $(status_context "$2")=$4 → ${3:0:8}"
}
release_verified_dispatch() { # $1=llm dir — 사람 확인을 기록한 뒤 release-verified 워크플로를 바로 깨운다
    local token slug c
    token="$(dotenv_get "$1/.env" OMK_DISPATCH_TOKEN)"; slug="$(status_repo_slug "$1")"
    [[ -n "$token" && -n "$slug" ]] || { log_warn ".env 에 OMK_DISPATCH_TOKEN 이 없어 release-verified 를 깨우지 않습니다 — 예약 실행을 기다립니다"; return 1; }
    c="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -X POST "$OMK_GITHUB_API/repos/$slug/actions/workflows/release-verified.yml/dispatches" \
        -H "Authorization: Bearer $token" -H 'Accept: application/vnd.github+json' \
        -d '{"ref":"main"}' 2>/dev/null)" || c=000
    [[ "$c" == 204 ]] || { log_warn "release-verified 깨우기 실패 ($c) — 토큰의 Actions 쓰기 권한을 확인하세요 · 예약 실행을 기다립니다"; return 1; }
    log_ok "release-verified 워크플로를 깨웠습니다 — 릴리스 PR 자동 병합"
}
status_report() { # $1=env $2=커밋 $3=결과 $4=설명 — 같은 커밋·같은 결과는 다시 올리지 않는다
    local m; m="$(status_marker "$1")"
    [[ "$(cat "$m" 2>/dev/null)" != "$2 $3" ]] || return 0
    status_post "$(llm_dir "$1")" "$1" "$2" "$3" "$4" || return 1
    printf '%s %s' "$2" "$3" > "$m"
}
# 갱신 → 스모크 → 그 커밋에 결과 표지. 갱신이 실패하면 받으려던 커밋에 실패를 붙인다.
env_update_report() { # env [update 인자…]
    local env="$1"; shift; local ldir sha a rc=0 had_e=0 retry=0 args=(); ldir="$(llm_dir "$env")"
    # pull 은 됐는데 빌드가 실패한 커밋은 HEAD 가 이미 원격과 같다 — 다음 주기에 --if-behind 를 그대로 두면 갱신 없이
    # 예전 빌드본을 스모크해 그 커밋에 통과를 붙인다. 지난 갱신이 실패했으면 건너뛰지 않고 다시 갱신하고,
    # --redeploy 로 "이미 최신이라 deploy 생략" 도 막는다(빼면 하위 update 가 HEAD 가 같다며 0 을 돌려 예전 빌드가 통과로 기록된다).
    ! update_retry_pending "$env" || retry=1
    for a in "$@"; do
        if [[ "$a" == --report ]] || [[ $retry -eq 1 && "$a" == --if-behind ]]; then continue; fi
        args+=("$a")
    done
    [[ $retry -eq 0 ]] || args+=(--redeploy)
    # 갱신은 errexit 아래에서 돌아야 한다 — `||` 뒤에 두면 안쪽 실패가 묻힌다.
    [[ $- != *e* ]] || had_e=1; set +e
    ( set -e; cmd_env_update "$env" ${args[@]+"${args[@]}"} ); rc=$?
    [[ $had_e -eq 0 ]] || set -e
    sha="$(git -C "$ldir" rev-parse HEAD)"
    update_failed_record "$env" "$rc"
    if [[ $rc -ne 0 ]]; then
        status_report "$env" "$(git -C "$ldir" rev-parse --verify -q '@{u}' || printf '%s' "$sha")" failure "update 실패 (종료 코드 $rc)" || true
        return "$rc"
    fi
    [[ "$(cat "$(status_marker "$env")" 2>/dev/null)" != "$sha success" ]] || return 0   # 이미 통과를 기록한 커밋
    cmd_env_smoke "$env" --report
}

# ==============================================================================
# 웹 검색 (SearXNG) — 설치하면 바로 검색이 되게, 외부 연결이 없으면 조용히 꺼 둔다
# ==============================================================================
# 키 없는 기본 제공자(Wikipedia·뉴스·DDG)만으로는 일반 웹 검색이 거의 0건이다. 그래서 SearXNG 를
# Postgres·Redis 와 같은 급의 환경 인프라로 기본 설치한다. Base 는 .env 의 SEARXNG_URL 만 본다
# (mcp/web-search/providers.ts) — omk 는 컨테이너를 띄우고 그 한 줄을 적는다.
#   .env 키:  SEARXNG_URL            Base 가 읽는 값
#            OMK_SEARXNG_PORT       omk 가 띄웠다는 표시 겸 포트 (없는데 SEARXNG_URL 이 있으면 사용자 것 — 손대지 않음)
#            OMK_SEARXNG=off        --no-searxng 로 뺀 환경 (update 때도 다시 켜지 않음)
#            OMK_SEARCH_OFFLINE=1   외부 연결이 없어 꺼 둔 상태 (WEB_SEARCH_FETCH_TIMEOUT_MS 를 omk 가 낮춰 둠)
SEARCH_CHANGED=0   # searxng_ensure 가 .env 를 바꿨으면 1 — 호출자가 API 를 재시작한다
net_online() { local u; for u in $OMK_NET_PROBE_URLS; do curl -fsS --max-time 6 -o /dev/null "$u" 2>/dev/null && return 0; done; return 1; }
searxng_count() { # $1=url → 실제 검색 결과 건수 (실패 0)
    local n; n="$(curl -fsS --max-time 20 "$1/search?q=$OMK_SEARCH_PROBE_QUERY&format=json" 2>/dev/null | grep -o '"url": *"' | wc -l | tr -d ' ' || true)"
    printf '%s' "${n:-0}"
}
searxng_write_settings() { # $1=settings.yml — 기본 설정 위에 필요한 것만 덮는다
    local key
    key="$(gen_secret 32)" || return 1
    # formats 에 json 이 없으면 Base 의 호출(/search?format=json)이 403 이다. limiter 는 loopback 전용이라 끈다.
    cat > "$1" <<EOF
use_default_settings: true
server:
  secret_key: "$key"
  limiter: false
  image_proxy: false
search:
  formats:
    - html
    - json
engines:
  # 응답이 불안정해 결과 지연만 만드는 엔진 (운영 실측) — brave 는 2026-12-15 에도 결과 주소가 http:///go/v1/… 로 깨진다
  - name: brave
    disabled: true
  - name: startpage
    disabled: true
  - name: mojeek
    disabled: true
  # 기본값으로는 꺼져 있어 general 이 google cse·duckduckgo(CAPTCHA 잦음) 둘에만 기대던 것을 보탠다
  # (2026-12-15 운영 실측: 한·영 질문 모두 관련 결과 7건·0.9초)
  - name: yahoo
    disabled: false
EOF
    chmod 644 "$1"   # 컨테이너 안의 비루트 사용자가 읽어야 한다
}
search_mark_offline() { # $1=.env — Base 에는 웹 검색 스위치가 없다. 제공자별 대기(기본 12초)만이라도 줄인다.
    [[ "$(dotenv_get "$1" OMK_SEARCH_OFFLINE)" == "1" ]] && return 0          # 이미 꺼 둔 상태 — 매번 경고하지 않는다
    log_warn "외부 연결이 없습니다 — 웹 검색을 꺼 둡니다 (연결되면 'omk env update' 가 다시 켭니다)"
    dotenv_set "$1" OMK_SEARCH_OFFLINE 1; SEARCH_CHANGED=1
    [[ -n "$(dotenv_get "$1" WEB_SEARCH_FETCH_TIMEOUT_MS)" ]] || dotenv_set "$1" WEB_SEARCH_FETCH_TIMEOUT_MS 2000   # 사용자가 정한 값은 존중
}
search_forget() { # $1=.env — omk 가 적은 주소를 걷어낸다. 컨테이너가 없는데 주소만 남으면 Base 가 죽은 주소를 두드린다.
    [[ -n "$(dotenv_get "$1" OMK_SEARXNG_PORT)" ]] || return 0
    dotenv_unset "$1" SEARXNG_URL; dotenv_unset "$1" OMK_SEARXNG_PORT; SEARCH_CHANGED=1
}
# SearXNG 컨테이너는 omk 만 만든다 — omk.owner_dir 라벨이 이 설치본을 가리킬 때만 우리 것(라벨 없음 = 남의 것).
searxng_owned() { # $1=name $2=소유 디렉터리
    local own; own="$(container_workdir "$1")"
    [[ -n "$own" ]] && ! is_foreign_path "$own" "$2"
}
searxng_wait() { # $1=url → 0 이면 응답
    local i; for ((i = 0; i < 30; i++)); do curl -fsS --max-time 2 -o /dev/null "$1/healthz" 2>/dev/null && return 0; sleep 2; done; return 1
}
# 검색 기능의 실패는 설치를 멈추지 않는다 — 이 함수의 모든 실패 경로는 경고 후 return 0 이다.
searxng_ensure() { # $1=llm dir $2=env $3=설정 디렉터리 $4=소유 디렉터리(가드 라벨)
    local envf="$1/.env" env="$2" conf="$3" owner="$4" name port="" url="" murl mport
    SEARCH_CHANGED=0
    name="$(searxng_name "$env")"
    if [[ "$(dotenv_get "$envf" OMK_SEARXNG)" == "off" ]]; then            # 뺀 환경 — 전에 띄운 것이 있으면 치운다
        if has docker && docker inspect "$name" >/dev/null 2>&1 && searxng_owned "$name" "$owner"; then docker rm -f "$name" >/dev/null 2>&1 || true; fi
        search_forget "$envf"; return 0
    fi
    # omk 것인 주소는 "비어 있거나 http://127.0.0.1:<OMK_SEARXNG_PORT>" 뿐이다. 그 밖은 사용자가 넣은 것 — 손대지 않는다.
    murl="$(dotenv_get "$envf" SEARXNG_URL)"; mport="$(dotenv_get "$envf" OMK_SEARXNG_PORT)"
    if [[ -n "$murl" && "$murl" != "http://127.0.0.1:$mport" ]]; then
        [[ -z "$mport" ]] || dotenv_unset "$envf" OMK_SEARXNG_PORT
        log_info "SEARXNG_URL 이 직접 지정돼 있습니다 ($murl) — 그대로 씁니다"; return 0
    fi
    has docker || { log_warn "docker 가 없어 SearXNG 를 띄우지 못했습니다 — 웹 검색 제한"; search_forget "$envf"; return 0; }

    if docker inspect "$name" >/dev/null 2>&1; then
        searxng_owned "$name" "$owner" || { log_warn "컨테이너 $name 은 다른 설치본의 것입니다 — 손대지 않습니다 (웹 검색 제한)"; search_forget "$envf"; return 0; }
        docker start "$name" >/dev/null 2>&1 || true
        # 정지·재시작 루프 중인 컨테이너에는 docker port 가 실패한다 — pipefail 로 설치가 죽지 않게 한다.
        port="$(docker port "$name" 8080/tcp 2>/dev/null | head -1 | sed -E 's/.*:([0-9]+)$/\1/' || true)"
        if [[ -z "$port" ]] || ! searxng_wait "http://127.0.0.1:$port"; then
            log_warn "기존 SearXNG 컨테이너가 응답하지 않습니다 — 지우고 새로 만듭니다"
            docker rm -f "$name" >/dev/null 2>&1 || true; port=""
        fi
    fi
    if [[ -z "$port" ]]; then
        net_online || { search_mark_offline "$envf"; search_forget "$envf"; return 0; }
        # 심볼릭 링크를 푼 실제 경로로 마운트한다 (macOS 의 /var→/private/var 처럼 docker 가 공유하지 않는 별칭 회피)
        { mkdir -p "$conf" && conf="$( cd "$conf" && pwd -P )"; } || { log_warn "SearXNG 설정 디렉터리를 만들지 못했습니다: $conf"; search_forget "$envf"; return 0; }
        [[ -f "$conf/settings.yml" ]] || searxng_write_settings "$conf/settings.yml" || { log_warn "SearXNG 설정을 쓰지 못했습니다"; search_forget "$envf"; return 0; }
        port="$mport"
        { [[ -n "$port" ]] && ! port_in_use "$port"; } || port="$(find_free_port "$OMK_SEARXNG_PORT_BASE")" \
            || { log_warn "SearXNG 용 빈 포트를 찾지 못했습니다 — 웹 검색 없이 계속합니다"; search_forget "$envf"; return 0; }
        log_info "SearXNG 기동: $name → 127.0.0.1:$port  ($OMK_SEARXNG_IMAGE)"
        docker image inspect "$OMK_SEARXNG_IMAGE" >/dev/null 2>&1 || docker pull -q "$OMK_SEARXNG_IMAGE" >/dev/null \
            || { log_warn "SearXNG 이미지를 받지 못했습니다 — 웹 검색 없이 계속합니다"; search_forget "$envf"; return 0; }
        # :z — SELinux(Fedora·RHEL) 에서 컨테이너가 설정 파일을 읽게 한다. 다른 플랫폼에서는 무해.
        docker run -d --name "$name" --restart unless-stopped -p "127.0.0.1:$port:8080" \
            -v "$conf/settings.yml:/etc/searxng/settings.yml:ro,z" --label "omk.owner_dir=$owner" \
            "$OMK_SEARXNG_IMAGE" >/dev/null || { log_warn "SearXNG 기동 실패 — 웹 검색 없이 계속합니다"; docker rm -f "$name" >/dev/null 2>&1 || true; search_forget "$envf"; return 0; }
        if ! searxng_wait "http://127.0.0.1:$port"; then
            log_warn "SearXNG 가 응답하지 않습니다 ($name) — 웹 검색 없이 계속합니다. 마지막 로그:"
            docker logs --tail 5 "$name" 2>&1 | sed 's/^/         /' || true
            docker rm -f "$name" >/dev/null 2>&1 || true; search_forget "$envf"; return 0
        fi
    fi
    url="http://127.0.0.1:$port"
    if [[ "$murl" != "$url" || "$mport" != "$port" ]]; then
        dotenv_set "$envf" SEARXNG_URL "$url"; dotenv_set "$envf" OMK_SEARXNG_PORT "$port"; SEARCH_CHANGED=1
    fi
    if [[ "$(dotenv_get "$envf" OMK_SEARCH_OFFLINE)" == "1" ]]; then       # 연결 복구 — omk 가 낮춘 값(2000)일 때만 걷어낸다
        dotenv_unset "$envf" OMK_SEARCH_OFFLINE; SEARCH_CHANGED=1
        [[ "$(dotenv_get "$envf" WEB_SEARCH_FETCH_TIMEOUT_MS)" != "2000" ]] || dotenv_unset "$envf" WEB_SEARCH_FETCH_TIMEOUT_MS
    fi
    return 0
}
search_line() { # $1=llm dir → 상태 한 줄 (실제로 검색을 한 번 돌려 본다)
    local envf="$1/.env" url n
    url="$(dotenv_get "$envf" SEARXNG_URL)"
    if   [[ "$(dotenv_get "$envf" OMK_SEARXNG)" == "off" ]];        then printf '꺼짐 (--no-searxng — 키 없는 기본 제공자만)'
    elif [[ "$(dotenv_get "$envf" OMK_SEARCH_OFFLINE)" == "1" ]];   then printf '꺼짐 (외부 연결 없음 — 연결 후 omk env update)'
    elif [[ -z "$url" ]];                                           then printf 'SearXNG 없음 (키 없는 기본 제공자만 — 일반 웹 검색은 거의 0건)'
    else n="$(searxng_count "$url")"
        if [[ "$n" -gt 0 ]]; then printf '동작 확인 (SearXNG %s · %s건)' "$url" "$n"
        else printf '결과 0건 (SearXNG %s) — 컨테이너·외부 연결 확인: docker logs …-searxng' "$url"; fi
    fi
}

# ==============================================================================
# env install / update / reset / status / start / stop / logs
# ==============================================================================
# ── 기본 모델 (llama.cpp) ─────────────────────────────────────────────────────
# 업스트림(--llm-base-url·--qwen-vllm-base)을 주지 않아도 앱 → 게이트웨이 → 모델이 끝까지 돌게 한다. vLLM 은 GPU 가 필요하므로
# 저사양·macOS 에서도 도는 llama.cpp 의 llama-server(OpenAI 호환)를 쓴다 — 게이트웨이 입장에서는 vLLM 과 같은 종류의 업스트림이다.
# 호스트당 하나(PM2 omk-llamacpp, 127.0.0.1 전용), $OMK_ROOT/llamacpp/{bin,models,start.sh,port}. 환경을 reset 해도 남는다.
# 작은 모델이다 — 배선 확인·가벼운 대화용. 에이전트 작업·검색 품질은 더 큰 업스트림을 지정해야 한다.
llamacpp_dir() { printf '%s/llamacpp' "$OMK_ROOT"; }
llamacpp_platform() {
    case "$(uname -s)/$(uname -m)" in
        Darwin/arm64) printf 'macos-arm64' ;; Darwin/x86_64) printf 'macos-x64' ;;
        Linux/x86_64|Linux/amd64) printf 'ubuntu-x64' ;; Linux/aarch64|Linux/arm64) printf 'ubuntu-arm64' ;; *) return 1 ;;
    esac
}
LLAMA_SERVER_BIN=""
llamacpp_ensure_binary() {
    if has llama-server; then LLAMA_SERVER_BIN="$(command -v llama-server)"; return 0; fi
    local d plat url tmp; d="$(llamacpp_dir)/bin/$OMK_LLAMACPP_TAG"
    LLAMA_SERVER_BIN="$d/llama-server"; [[ -x "$LLAMA_SERVER_BIN" ]] && return 0
    plat="$(llamacpp_platform)" || { log_warn "이 플랫폼용 llama.cpp 바이너리가 없습니다 — llama-server 를 PATH 에 두세요"; return 1; }
    url="https://github.com/ggml-org/llama.cpp/releases/download/$OMK_LLAMACPP_TAG/llama-$OMK_LLAMACPP_TAG-bin-$plat.tar.gz"
    log_info "llama.cpp $OMK_LLAMACPP_TAG 다운로드 ($plat)"
    tmp="$(mktemp -d)"; mkdir -p "$d"
    curl -fsSL "$url" | tar -xz -C "$tmp" || { rm -rf "$tmp"; log_warn "llama.cpp 다운로드 실패: $url"; return 1; }
    # 아카이브는 llama-<tag>/ 한 디렉터리 — 공유 라이브러리가 실행 파일 옆에 있어야 하므로 통째로 옮긴다.
    cp -R "$tmp"/*/. "$d/" && rm -rf "$tmp"
    [[ -x "$LLAMA_SERVER_BIN" ]] || { log_warn "llama-server 를 찾을 수 없습니다: $d"; return 1; }
}
default_model_resolve() { # 호스트에 하나뿐인 서버라 선택을 기억한다 — 옵션 없이 다시 설치해도 고른 모델이 유지된다
    local conf; conf="$(llamacpp_dir)/model.conf"
    [[ -n "$OMK_DEFAULT_MODEL_HF" ]]   || OMK_DEFAULT_MODEL_HF="$(dotenv_get "$conf" HF)"
    [[ -n "$OMK_DEFAULT_MODEL_NAME" ]] || OMK_DEFAULT_MODEL_NAME="$(dotenv_get "$conf" NAME)"
    [[ -n "$OMK_DEFAULT_MODEL_CTX" ]]  || OMK_DEFAULT_MODEL_CTX="$(dotenv_get "$conf" CTX)"
    OMK_DEFAULT_MODEL_HF="${OMK_DEFAULT_MODEL_HF:-Qwen/Qwen3-1.7B-GGUF:Q8_0}"
    OMK_DEFAULT_MODEL_NAME="${OMK_DEFAULT_MODEL_NAME:-qwen3-1.7b}"
    OMK_DEFAULT_MODEL_CTX="${OMK_DEFAULT_MODEL_CTX:-16384}"
}
default_model_base() { local p; p="$(cat "$(llamacpp_dir)/port" 2>/dev/null || true)"; [[ -z "$p" ]] || printf 'http://127.0.0.1:%s/v1' "$p"; }
DEFAULT_MODEL_BASE=""
default_model_ensure() { # 성공하면 DEFAULT_MODEL_BASE 에 OpenAI 호환 주소(/v1)
    local d port i before; d="$(llamacpp_dir)"; DEFAULT_MODEL_BASE=""
    default_model_resolve
    require_pm2
    if pm2 describe "$OMK_LLAMACPP_APP" >/dev/null 2>&1 && [[ "$(pm2_app_cwd "$OMK_LLAMACPP_APP")" != "$d" ]]; then
        log_warn "기본 모델 서버($OMK_LLAMACPP_APP)가 다른 OMK_ROOT 에서 돌고 있습니다 — 건드리지 않습니다"; return 1
    fi
    log_step "기본 모델: $OMK_DEFAULT_MODEL_NAME ($OMK_DEFAULT_MODEL_HF · llama.cpp)"
    llamacpp_ensure_binary || return 1
    mkdir -p "$d/models"
    port="$(cat "$d/port" 2>/dev/null || true)"
    if [[ -z "$port" ]]; then port="$(find_free_port "$OMK_LLAMACPP_PORT_BASE")" || return 1; printf '%s' "$port" > "$d/port"; fi
    printf 'HF=%s\nNAME=%s\nCTX=%s\n' "$OMK_DEFAULT_MODEL_HF" "$OMK_DEFAULT_MODEL_NAME" "$OMK_DEFAULT_MODEL_CTX" > "$d/model.conf"
    before="$(cat "$d/start.sh" 2>/dev/null || true)"
    cat > "$d/start.sh" <<LLAMA_START
#!/usr/bin/env bash
# omk 가 만든 파일 — 모델·컨텍스트는 OMK_DEFAULT_MODEL_* 로 바꾸고 다시 설치한다.
export LLAMA_CACHE="$d/models"
exec "$LLAMA_SERVER_BIN" -hf "$OMK_DEFAULT_MODEL_HF" --alias "$OMK_DEFAULT_MODEL_NAME" --jinja \\
    --host 127.0.0.1 --port $port -c $OMK_DEFAULT_MODEL_CTX
LLAMA_START
    chmod 700 "$d/start.sh"
    # 떠 있어도 모델·옵션이 바뀌었으면 다시 띄운다 — 같은 서버를 쓰는 다른 환경의 게이트웨이는 'omk env install <env>' 로 이름을 맞춘다.
    if [[ "$before" != "$(cat "$d/start.sh")" || "$(curl -s -m 3 "http://127.0.0.1:$port/health" 2>/dev/null)" != *'"ok"'* ]]; then
        pm2 describe "$OMK_LLAMACPP_APP" >/dev/null 2>&1 && pm2 delete "$OMK_LLAMACPP_APP" >/dev/null 2>&1 || true
        pm2 start "$d/start.sh" --name "$OMK_LLAMACPP_APP" --cwd "$d" --interpreter bash --time >/dev/null || { log_warn "PM2 $OMK_LLAMACPP_APP 기동 실패"; return 1; }
        log_info "모델을 받는 중일 수 있습니다 (첫 실행 · 수 GB) — 최대 20분 기다립니다"
        for ((i = 0; i < 400; i++)); do
            [[ "$(curl -s -m 3 "http://127.0.0.1:$port/health" 2>/dev/null)" == *'"ok"'* ]] && break; sleep 3
        done
        [[ $i -lt 400 ]] || { log_warn "기본 모델 서버가 응답하지 않습니다 — 'pm2 logs $OMK_LLAMACPP_APP'"; return 1; }
    fi
    DEFAULT_MODEL_BASE="http://127.0.0.1:$port/v1"
    log_ok "기본 모델 준비: $OMK_DEFAULT_MODEL_NAME → $DEFAULT_MODEL_BASE (PM2 $OMK_LLAMACPP_APP)"
}

# ── LiteLLM 게이트웨이 (환경별) ──────────────────────────────────────────────
# 앱은 LLM_BASE_URL 하나만 본다. 그 뒤에서 로컬 vLLM·BYOK 업스트림을 묶는 게이트웨이를 환경마다 따로 띄운다 —
# <env>/litellm/{venv,litellm.config.yaml,litellm.env,start_litellm.sh}, PM2 openmake-litellm[-env], 127.0.0.1 전용.
# config 는 레포의 scripts/vllm/litellm.config.yaml 그대로다(호스트별 값은 전부 os.environ) — 호스트마다 다른 것은
# litellm.env(600) 뿐이다: QWEN_VLLM_API_BASE · BGE_VLLM_API_BASE(예비 BGE_STANDBY_API_BASE·BGE_STANDBY_API_KEY) · VLLM_API_KEY · LITELLM_MASTER_KEY(=앱의 LLM_API_KEY).
# --llm-base-url/--llm-api-key/--llm-model 은 "게이트웨이 뒤의 업스트림"이다 — 앱은 언제나 자기 환경의 게이트웨이만 본다.
# 빼려면 --no-litellm. 실패는 설치를 멈추지 않는다.
litellm_dir()      { printf '%s/%s/litellm' "$OMK_ROOT" "$1"; }
litellm_pm2_name() { printf 'openmake-litellm%s' "$(env_suffix "$1")"; }
litellm_pm2_start() { # $1=env
    local d n; d="$(litellm_dir "$1")"; n="$(litellm_pm2_name "$1")"
    [[ -x "$d/start_litellm.sh" ]] || return 0
    require_pm2
    pm2 describe "$n" >/dev/null 2>&1 && pm2 delete "$n" >/dev/null 2>&1 || true
    pm2 start "$d/start_litellm.sh" --name "$n" --cwd "$d" --interpreter bash --time \
        -o "$(logs_dir "$1")/$n-out.log" -e "$(logs_dir "$1")/$n-error.log" >/dev/null || { log_warn "PM2 $n 기동 실패"; return 1; }
    log_ok "PM2 $n"
}
# 환경의 config = 레포 config 그대로 + (litellm.env 에 OMK_UPSTREAM_MODEL 이 있으면) 그 모델 한 항목.
# vLLM 이 없는 호스트(예: Ollama 만 있는 개발 PC)도 자기 게이트웨이를 거쳐 쓰게 한다. 주소·키는 os.environ 참조라 config 에 값이 남지 않는다.
# litellm.env 의 OMK_DGX_MODEL 이 기본값과 다르면(DGX 채팅 모델 전환) 그 이름의 정식 항목을 더하고, 옛 이름·gpt-3.5-turbo 항목의
# upstream 을 새 이름으로 바꾼다 — 옛 대화는 옛 이름으로 계속 불리고, 앱 발견은 같은 upstream 을 정식 이름 하나로 접는다.
# `# omk:only-if-env <이름>` 줄이 붙은 항목(빈 줄까지)은 그 값이 litellm.env 에 있을 때만 넣는다 — 주소가 없는 모델을 목록에 올리지 않는다.
litellm_absent_envs() { # $1=레포 config $2=litellm.env → 조건에 쓰였는데 값이 없는 이름 — 앞뒤로 빈칸
    # 값은 시작 스크립트처럼 셸로 읽는다 — 손으로 적은 `KEY= # 메모` 는 빈 값이고 `export KEY=…` 는 있는 값이다.
    # shellcheck disable=SC2016,SC2046  # 안쪽 셸이 푼다 · 이름에는 빈칸이 없다
    env -i PATH="$PATH" HOME="$HOME" bash -c 'set -a; . "$1" >/dev/null 2>&1; shift; printf " "; for n; do [[ -n "${!n:-}" ]] || printf "%s " "$n"; done' _ "$2" \
        $(sed -nE 's/^[[:space:]]*# omk:only-if-env ([A-Z][A-Z0-9_]*)[[:space:]]*$/\1/p' "$1")
}
# 임베딩 주·예비가 다른 모델이면 벡터가 한 색인에 섞인다 — 둘 다 있으면 같은 글의 벡터를 견주고(scripts/vllm/embed-pair-check.mjs),
# 어긋나면 예비의 이름을 낸다(렌더가 그 항목을 뺀다). 답하지 않는 서버가 있으면 알리기만 하고 넣는다 — 예비는 잠들 수 있는 기기다.
# 어긋난 결과는 standby-mismatch 에 남긴다 — 뺀 예비가 잠든 채 다시 켜면 견주지 못했다는 이유로 되살아나기 때문이다. 주소가 바뀌면 옛 결과를 쓰지 않는다.
litellm_standby_mismatch() { # $1=레포 config $2=litellm.env → 뺄 이름(없으면 빈 글). 경고는 stderr
    local check model why pair mark rc=0; check="$(dirname "$1")/embed-pair-check.mjs"; mark="$(dirname "$2")/standby-mismatch"
    [[ "$(litellm_absent_envs "$1" "$2")" != *" BGE_"* ]] || return 0
    model="$(awk '$2 == "omk:only-if-env" { on = $3 == "BGE_STANDBY_API_BASE" } on && $1 == "model:" { sub(/^openai\//, "", $2); print $2; exit }' "$1")"
    [[ -n "$model" ]] || return 0
    # 어느 두 서버의 결과인지 — 주소는 적지 않고 지문만 남긴다. 값은 시작 스크립트처럼 셸로 읽는다.
    # shellcheck disable=SC2016  # 안쪽 셸이 푼다
    pair="$(env -i PATH="$PATH" HOME="$HOME" bash -c '. "$1" >/dev/null 2>&1; printf "%s\n" "$BGE_VLLM_API_BASE" "$BGE_STANDBY_API_BASE" "$2"' _ "$2" "$model" | cksum)"
    if ! has node; then why="node 없음"; rc=4
    else
        # 키는 환경으로만 넘긴다 — 프로세스 목록이나 화면에 보이지 않게
        # shellcheck disable=SC2016  # 안쪽 셸이 푼다
        why="$(env -i PATH="$PATH" HOME="$HOME" bash -c 'set -a; . "$1" >/dev/null 2>&1; exec node "$2" "$3" 2>/dev/null' _ "$2" "$check" "$model")" || rc=$?
        [[ -n "$why" ]] || rc=4   # 까닭이 없으면 견주지 않은 것이다 — 같다고 보지 않는다
    fi
    case "$rc" in
        0) rm -f "$mark"; log_info "임베딩 주·예비 서버가 같은 모델입니다 ($why)" >&2 ;;
        3) printf '%s\n' "$pair" > "$mark" || true
           log_warn "임베딩 주·예비 서버의 벡터가 다릅니다 ($why) — 예비를 게이트웨이에 넣지 않습니다. 두 서버가 같은 모델($model)인지 확인하고 다시 실행하세요" >&2
           printf 'BGE_STANDBY_API_BASE' ;;
        *) if [[ "$(cat "$mark" 2>/dev/null)" == "$pair" ]]; then
               log_warn "임베딩 주·예비 서버를 견주지 못했습니다 (${why:-실행 실패}) — 앞서 벡터가 달라 뺀 예비라 계속 빼 둡니다. 두 서버가 모두 답할 때 'omk env start' 로 다시 견주세요" >&2
               printf 'BGE_STANDBY_API_BASE'
           else
               log_warn "임베딩 주·예비 서버를 견주지 못했습니다 (${why:-실행 실패}) — 예비를 그대로 넣습니다. 두 서버가 모두 답할 때 'omk env start' 로 다시 견주세요" >&2
           fi ;;
    esac
}
litellm_render_config() { # $1=레포 config $2=litellm.env $3=출력 [$4=값이 있어도 뺄 이름]
    local model dgx why; model="$(dotenv_get "$2" OMK_UPSTREAM_MODEL)"; dgx="$(dotenv_get "$2" OMK_DGX_MODEL)"
    # 잘못된 값이면 출력 파일을 건드리지 않고 실패한다 — 레포 것을 복사해 성공 처리하면 앱 기본 모델과 게이트웨이가 어긋난다.
    # 기본값(retired-chat-model)도 업스트림과 겹치는지는 본다. 기본값이면 레포 config 의 정적 항목을 그대로 쓴다.
    if [[ -n "$dgx" ]] && ! why="$(dgx_model_check "$dgx" "$1" "$model")"; then
        log_err "OMK_DGX_MODEL 을 게이트웨이에 반영할 수 없습니다 — $why ($2)"; return 1
    fi
    if ! why="$(upstream_model_check "$model" "$1" "$dgx")"; then
        log_err "OMK_UPSTREAM_MODEL 을 게이트웨이에 반영할 수 없습니다 — $why ($2)"; return 1
    fi
    [[ "$dgx" != "$OMK_DGX_LEGACY_MODEL" ]] || dgx=""
    # 만들다 멈추거나 끊겨도 쓰던 config 는 그대로고 임시 파일도 남지 않는다 — 이름은 실행마다 다르다(동시에 만들어도 섞이지 않는다)
    ( tmp="$(mktemp "$3.XXXXXX")" || exit 1
      trap 'rm -f "$tmp"' EXIT; trap 'exit 130' INT; trap 'exit 143' TERM
      awk -v m="$model" -v d="$dgx" -v legacy="$OMK_DGX_LEGACY_MODEL" -v absent="$(litellm_absent_envs "$1" "$2")${4:+$4 }" '
        $1 == "#" && $2 == "omk:only-if-env" { drop = index(absent, " " $3 " ") > 0 }
        /^[[:space:]]*$/ { drop = 0 }
        drop { next }
        d != "" && NF == 2 && $1 == "model:" && $2 == "openai/" legacy { sub(/openai\/.*/, "\"openai/" d "\""); print; next }
        { print }
        /^model_list:[[:space:]]*$/ && !done {
            if (m != "") {
                print "  # ── omk: 이 환경의 업스트림 (litellm.env 의 OMK_UPSTREAM_*) ──"
                print "  - model_name: \"" m "\""
                print "    litellm_params:"
                print "      model: \"openai/" m "\""
                print "      api_base: os.environ/OMK_UPSTREAM_API_BASE"
                print "      api_key: os.environ/OMK_UPSTREAM_API_KEY"
            }
            if (d != "") {
                print "  # ── omk: DGX 채팅 모델 정식 이름 (litellm.env 의 OMK_DGX_MODEL) — " legacy "·gpt-3.5-turbo 는 같은 upstream 호환 라우트 ──"
                print "  - model_name: \"" d "\""
                print "    litellm_params:"
                print "      model: \"openai/" d "\""
                print "      api_base: os.environ/QWEN_VLLM_API_BASE"
                print "      api_key: os.environ/VLLM_API_KEY"
            }
            done = 1 }' "$1" > "$tmp" && mv "$tmp" "$3" )
}
# 손으로 고친 litellm.env 를 config 사본에 반영한다('env start') — 넣는 항목이 값의 유무에 달렸다. 실패하면 기존 사본을 그대로 쓴다.
litellm_rerender() { # $1=env $2=llm dir
    local d src; d="$(litellm_dir "$1")"; src="$2/scripts/vllm/litellm.config.yaml"
    [[ -x "$d/start_litellm.sh" && -f "$d/litellm.env" && -f "$src" ]] || return 0
    # 앱은 이미 떠 있다 — 라이브러리가 없어도(die) 여기서 끝내지 않고 게이트웨이를 기존 config 로 띄운다
    ( dgx_lib_require "$2"; litellm_render_config "$src" "$d/litellm.env" "$d/litellm.config.yaml" "$(litellm_standby_mismatch "$src" "$d/litellm.env")" ) || log_warn "LiteLLM config 를 다시 만들지 못했습니다 — 기존 것을 그대로 씁니다"
}
# LiteLLM 은 python >= 3.10 이 필요하다. 예약 실행(PM2)의 PATH 에는 ~/.local/bin 이 없어 uv 를 못 찾고 macOS 의
# /usr/bin/python3(3.9)로 venv 를 만들어 설치가 실패했다 — uv 는 흔한 위치까지 찾고, 없으면 3.10 이상인 python 만 쓴다.
litellm_uv() {
    local c
    for c in "$(command -v uv 2>/dev/null)" "$HOME/.local/bin/uv" "$HOME/.cargo/bin/uv" /opt/homebrew/bin/uv /usr/local/bin/uv; do
        [[ -n "$c" && -x "$c" ]] && { printf '%s' "$c"; return 0; }
    done
    return 1
}
litellm_python() { # → 3.10 이상인 python 경로
    local c
    for c in python3.13 python3.12 python3.11 python3.10 python3 "$HOME/.local/bin/python3.13" "$HOME/.local/bin/python3.12" "$HOME/.local/bin/python3.11" "$HOME/.local/bin/python3.10"; do
        c="$(command -v "$c" 2>/dev/null)" || continue
        "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null && { printf '%s' "$c"; return 0; }
    done
    return 1
}
litellm_venv_install() { # $1=venv 경로 — OMK_LITELLM_SPEC 를 새 venv 에 설치
    local uv py
    if uv="$(litellm_uv)"; then "$uv" venv -q --python 3.12 "$1" && "$uv" pip install -q --python "$1/bin/python" "$OMK_LITELLM_SPEC"
    elif py="$(litellm_python)"; then "$py" -m venv "$1" && "$1/bin/pip" install -q --upgrade pip "$OMK_LITELLM_SPEC"
    else log_warn "LiteLLM 에는 python 3.10 이상이 필요합니다 — uv(https://docs.astral.sh/uv/) 또는 python3.12 를 설치하세요"; return 1; fi
}
litellm_pinned_version() { [[ "$OMK_LITELLM_SPEC" =~ ==([0-9A-Za-z.+-]+)$ ]] && printf '%s' "${BASH_REMATCH[1]}"; }
litellm_installed_version() { # $1=venv 경로
    "$1/bin/python" -c 'import importlib.metadata as m; print(m.version("litellm"))' 2>/dev/null
}
# 이미 있는 venv 가 고정 버전과 다르면 옆에 새 venv 를 만들어 성공했을 때만 바꿔 끼운다 — 실패하면 기존 venv 로 계속 돈다.
# 제자리 업그레이드는 하지 않는다: 옛 venv 의 python 이 새 버전 요구(>=3.10)보다 낮을 수 있다. 옛 것은 venv.prev 에 하나만 남긴다.
litellm_venv_sync() { # $1=litellm dir
    local want have; want="$(litellm_pinned_version)" || return 0
    have="$(litellm_installed_version "$1/venv")"
    [[ "$have" != "$want" ]] || return 0
    log_info "LiteLLM ${have:-?} → $want"
    rm -rf "$1/venv.new"
    if ! litellm_venv_install "$1/venv.new" || [[ "$(litellm_installed_version "$1/venv.new")" != "$want" ]]; then
        rm -rf "$1/venv.new"; log_warn "LiteLLM $want 설치 실패 — ${have:-기존} 버전으로 계속합니다"; return 1
    fi
    rm -rf "$1/venv.prev"; mv "$1/venv" "$1/venv.prev" && mv "$1/venv.new" "$1/venv"
    litellm_venv_relink "$1/venv" \
        || { rm -rf "$1/venv"; mv "$1/venv.prev" "$1/venv"; log_warn "LiteLLM $want 전환 실패 — ${have:-기존} 버전으로 되돌렸습니다"; return 1; }
    log_ok "LiteLLM $want (이전 venv: $1/venv.prev)"
}
# venv 안의 스크립트는 만든 경로(venv.new)를 shebang 에 박는다 — 옮긴 뒤 litellm 실행 파일을 다시 만든다
litellm_venv_relink() { # $1=venv 경로 — uv 가 만든 venv 에는 pip 이 없다: 만들 때와 같은 방법(litellm_uv)으로 다시 깐다
    local uv
    if uv="$(litellm_uv)"; then "$uv" pip install -q --python "$1/bin/python" --reinstall-package litellm "$OMK_LITELLM_SPEC"
    else "$1/bin/pip" install -q --force-reinstall --no-deps "$OMK_LITELLM_SPEC"; fi
    [[ -x "$1/bin/litellm" ]] && head -1 "$1/bin/litellm" | grep -qF "$1/bin/"
}
LITELLM_CHANGED=0
litellm_ensure() { # $1=llm dir $2=env [$3=QWEN base $4=BGE base $5=vLLM key $6=업스트림 base $7=업스트림 key $8=업스트림 model]
    local ldir="$1" env="$2" envf="$1/.env" d lenv port key url i dgx why skip
    LITELLM_CHANGED=0
    [[ "$(dotenv_get "$envf" OMK_LITELLM)" != "off" ]] || { log_info "LiteLLM 생략 (OMK_LITELLM=off)"; return 0; }
    [[ -f "$ldir/scripts/vllm/litellm.config.yaml" ]] || { log_warn "litellm.config.yaml 없음 — LiteLLM 을 건너뜁니다"; return 0; }
    d="$(litellm_dir "$env")"; lenv="$d/litellm.env"
    # 새 업스트림 모델이 기억된 DGX 모델·config 의 정적 항목과 겹치면 litellm.env 를 바꾸기 전에 멈춘다(설치 경로는 dgx_preflight 가 먼저 거른다).
    if [[ -n "${6:-}" && -n "${8:-}" ]]; then
        dgx="$(dotenv_get "$lenv" OMK_DGX_MODEL)"
        [[ -z "$dgx" ]] || why="$(dgx_model_check "$dgx" "$ldir/scripts/vllm/litellm.config.yaml" "$8")" || die "OMK_DGX_MODEL — $why"
        why="$(upstream_model_check "$8" "$ldir/scripts/vllm/litellm.config.yaml" "$dgx")" || die "OMK_UPSTREAM_MODEL — $why"
    fi
    mkdir -p "$d"; chmod 700 "$d"
    log_step "LiteLLM 게이트웨이: $d"
    if [[ ! -x "$d/venv/bin/litellm" ]]; then
        litellm_venv_install "$d/venv" \
            || { log_warn "LiteLLM 설치 실패 — 건너뜁니다 (나중에 'omk env update $env')"; rm -rf "$d/venv"; return 0; }
    else
        litellm_venv_sync "$d" || true
    fi
    [[ -f "$lenv" ]] || { : > "$lenv"; }
    chmod 600 "$lenv"
    dotenv_ensure_secret "$lenv" LITELLM_MASTER_KEY sk- \
        || { log_warn "LiteLLM 키를 만들지 못했습니다 — 건너뜁니다 (나중에 'omk env update $env')"; return 0; }
    dotenv_ensure "$lenv" DUMMY_UPSTREAM_KEY "sk-byok-forwarded-per-request"
    # 게이트웨이 안 OpenAI SDK 재시도 끄기 — 임베딩은 요청의 max_retries 0 을 기본값(2)으로 되돌려 이 환경 변수만 통한다
    # (LiteLLM 1.100.1~1.110.2 소스 `max_retries or DEFAULT_MAX_RETRIES`). Router 재시도는 앱의 x-litellm-num-retries: 0 이 끈다.
    dotenv_ensure "$lenv" DEFAULT_MAX_RETRIES 0
    [[ -z "${3:-}" ]] || dotenv_set "$lenv" QWEN_VLLM_API_BASE "$3"
    [[ -z "${4:-}" ]] || dotenv_set "$lenv" BGE_VLLM_API_BASE "$4"
    [[ -z "${5:-}" ]] || dotenv_set "$lenv" VLLM_API_KEY "$5"
    if [[ -n "${6:-}" && -n "${8:-}" ]]; then
        dotenv_set "$lenv" OMK_UPSTREAM_API_BASE "$6"; dotenv_set "$lenv" OMK_UPSTREAM_API_KEY "${7:-none}"; dotenv_set "$lenv" OMK_UPSTREAM_MODEL "$8"
    fi
    skip="$(litellm_standby_mismatch "$ldir/scripts/vllm/litellm.config.yaml" "$lenv")"
    litellm_render_config "$ldir/scripts/vllm/litellm.config.yaml" "$lenv" "$d/litellm.config.yaml" "$skip" \
        || die "LiteLLM config 를 만들지 못했습니다 — $lenv 의 OMK_DGX_MODEL·OMK_UPSTREAM_MODEL 을 고친 뒤 다시 실행하세요 (기존 config·게이트웨이는 그대로)"
    port="$(dotenv_get "$envf" OMK_LITELLM_PORT)"
    # .env 에 없으면 이미 준비된 게이트웨이의 포트를 이어 쓴다 — 같은 게이트웨이를 쓰는 다른 설치본(작업 클론이 둘일 때)의 주소가 바뀌지 않게.
    [[ -n "$port" ]] || port="$(sed -nE 's/.*--port ([0-9]+)$/\1/p' "$d/start_litellm.sh" 2>/dev/null | tail -1 || true)"
    if [[ -z "$port" ]]; then port="$(find_free_port "$OMK_LITELLM_PORT_BASE")" || { log_warn "LiteLLM 빈 포트 탐색 실패"; return 0; }; fi
    cat > "$d/start_litellm.sh" <<LITELLM_START
#!/usr/bin/env bash
# omk 가 만든 파일 — 직접 고치지 말 것 ('omk env update $env' 가 다시 쓴다). 값은 litellm.env 에.
set -euo pipefail
set -a; . "$lenv"; set +a
: "\${QWEN_VLLM_API_BASE:=http://127.0.0.1:9/v1}" "\${BGE_VLLM_API_BASE:=http://127.0.0.1:9/v1}" "\${VLLM_API_KEY:=unset}"
: "\${BGE_STANDBY_API_BASE:=http://127.0.0.1:9/v1}" "\${BGE_STANDBY_API_KEY:=unset}"
: "\${ACESTEP_API_BASE:=http://127.0.0.1:9/v1}" "\${ACESTEP_CHAT_URL:=http://127.0.0.1:9/v1/chat/completions}"
export QWEN_VLLM_API_BASE BGE_VLLM_API_BASE BGE_STANDBY_API_BASE BGE_STANDBY_API_KEY VLLM_API_KEY ACESTEP_API_BASE ACESTEP_CHAT_URL
exec "$d/venv/bin/litellm" --config "$d/litellm.config.yaml" --host 127.0.0.1 --port $port
LITELLM_START
    chmod 700 "$d/start_litellm.sh"
    litellm_pm2_start "$env" || return 0
    for ((i = 0; i < 45; i++)); do
        [[ "$(curl -s -o /dev/null -w '%{http_code}' -m 3 "http://127.0.0.1:$port/health/liveliness" 2>/dev/null)" == "200" ]] && break; sleep 2
    done
    [[ $i -lt 45 ]] && log_ok "LiteLLM liveliness 200 (:$port)" || log_warn "LiteLLM 이 응답하지 않습니다 — 'omk env logs $env'"
    key="$(dotenv_get "$lenv" LITELLM_MASTER_KEY)"; url="http://127.0.0.1:$port"
    if [[ "$(dotenv_get "$envf" LLM_BASE_URL)|$(dotenv_get "$envf" LLM_API_KEY)|$(dotenv_get "$envf" OMK_LITELLM_PORT)" != "$url|$key|$port" ]]; then
        dotenv_set "$envf" LLM_BASE_URL "$url"; dotenv_set "$envf" LLM_API_KEY "$key"; dotenv_set "$envf" OMK_LITELLM_PORT "$port"; LITELLM_CHANGED=1
    fi
    # 앱은 LLM_GATEWAY_PROVIDERS 에 없는 BYOK provider 를 게이트웨이 미편입으로 거절한다(capability 호출·배정).
    # --ops-profile 없이 설치해도 게이트웨이 config 의 wildcard 와 맞도록, 키가 없을 때만 채운다.
    # 적힌 값은 빈값(= 전부 direct, 롤백 수단)이라도 존중한다.
    local gw; gw="$(litellm_gateway_providers "$d/litellm.config.yaml")"
    if [[ -n "$gw" ]] && ! grep -qE '^LLM_GATEWAY_PROVIDERS=' "$envf" 2>/dev/null; then
        dotenv_set "$envf" LLM_GATEWAY_PROVIDERS "$gw"; LITELLM_CHANGED=1
    fi
}
# config 의 wildcard 항목(model_name: <provider>/*) → 쉼표 목록. 순서는 config 순서.
litellm_gateway_providers() { # $1=litellm.config.yaml
    sed -nE 's/^[[:space:]]*-[[:space:]]*model_name:[[:space:]]*"?([a-z0-9][a-z0-9-]*)\/\*"?[[:space:]]*(#.*)?$/\1/p' "$1" 2>/dev/null | paste -sd, -
}
litellm_line() { # $1=env $2=llm dir
    local port lenv; port="$(dotenv_get "$2/.env" OMK_LITELLM_PORT)"; lenv="$(litellm_dir "$1")/litellm.env"
    [[ -n "$port" ]] || return 0
    printf 'http://127.0.0.1:%s  (%s)' "$port" "$(litellm_dir "$1")"
    [[ -n "$(dotenv_get "$lenv" QWEN_VLLM_API_BASE)$(dotenv_get "$lenv" OMK_UPSTREAM_MODEL)" ]] || printf '  ※ 업스트림 미설정'
}

# ── 런타임 이미지 (외부 MCP 격리 · 에이전트 작업 · 아티팩트 실행/내보내기) ─────────────
# 레포에는 Dockerfile 만 있고 빌드는 "사용자 직접"이라, 설치 직후에는 에이전트 작업과 아티팩트 내보내기가
# 동작하지 않는다. omk 가 환경별 태그로 빌드하고 .env 에 이미지 이름을 적는다 — 같은 호스트의 dev·staging 이
# 서로의 이미지를 덮어쓰지 않는다. 기본 인스턴스(online)는 소스의 기본 태그 :latest 를 그대로 쓴다.
# 크다(mcp ~2.3GB, task ~7GB · 첫 빌드 수 분) — --no-runtime-images 로 뺀다(.env 의 OMK_RUNTIME_IMAGES=off 로 기억).
# 빌드 실패는 설치를 멈추지 않는다. 켜기/끄기 스위치(*_ENABLED)는 이미 값이 있으면 존중한다.
runtime_image_tag()   { [[ "$1" == "$OMK_DEFAULT_ENV" ]] && printf 'latest' || printf '%s' "$1"; }
runtime_image_names() { local t; t="$(runtime_image_tag "$1")"; printf 'openmake-mcp-runtime:%s openmake-task-runtime:%s' "$t" "$t"; }
# 작업 workspace 는 컨테이너에 bind mount 된다. 기본값(/tmp)은 재부팅 때 사라지고, macOS 의 Colima 는
# 홈 디렉터리만 VM 에 공유해 /tmp 가 컨테이너에서 보이지 않는다 — 환경 디렉터리 안에 둔다.
uses_colima() { [[ "${DOCKER_CONTEXT:-}" == colima-openmake || "${DOCKER_HOST:-}" == "unix://${COLIMA_HOME:-$HOME/.colima}/openmake/docker.sock" ]]; }
sandbox_root_ensure() { # $1=.env $2=env
    dotenv_ensure "$1" TASK_SANDBOX_ROOT "$(env_dir "$2")/task-workspaces"
    mkdir -p "$(dotenv_get "$1" TASK_SANDBOX_ROOT)"
}
# egress 프록시 이미지(수십 MB) — 브라우저 컨테이너의 네트워크 레벨 allowlist(TASK_SANDBOX_EGRESS_PROXY_ENABLED, 운영 기본 켬(W3)).
# 운영은 .env 에 값이 없어도 켜지므로 스위치와 무관하게 docker 가 있으면 빌드한다(실패는 경고만).
# 태그·컨테이너 이름은 .env 값(없으면 소스 기본값)을 그대로 쓴다 — .env 는 고치지 않는다. API 는 떠 있는 프록시
# 컨테이너를 재사용하므로, 옛 이미지로 떠 있으면 지운다 — 다음 브라우저 작업 때 API 가 새 이미지로 다시 띄운다.
egress_proxy_src_hash() { cat "$1"/infra/egress-proxy/* 2>/dev/null | cksum | tr ' ' '-'; }   # $1=llm dir
egress_proxy_image_ensure() { # $1=llm dir
    local envf="$1/.env" img ctr src cur
    img="$(dotenv_get "$envf" TASK_SANDBOX_EGRESS_PROXY_IMAGE)"; img="${img:-openmake-egress-proxy:latest}"
    ctr="$(dotenv_get "$envf" TASK_SANDBOX_EGRESS_PROXY_CONTAINER)"; ctr="${ctr:-omk-egress-proxy}"
    # 옛 이미지인지는 소스 해시 라벨로 가린다(컨테이너는 이미지의 라벨을 물려받는다). 이미지 ID 로는 못 가린다 —
    # containerd 이미지 저장소에서는 같은 내용도 빌드마다 ID 가 바뀌고, 태그를 빼앗긴 옛 ID 는 조회도 되지 않는다.
    src="$(egress_proxy_src_hash "$1")"
    docker build -q -t "$img" --label "omk.src=$src" "$1/infra/egress-proxy" >/dev/null \
        || { log_warn "$img 빌드 실패 — 건너뜁니다 (egress 프록시를 켠 환경이면 고친 뒤 'omk env update')"; return 0; }
    cur="$(docker container inspect -f '{{index .Config.Labels "omk.src"}}' "$ctr" 2>/dev/null)" || return 0   # 컨테이너 없음
    [[ "$cur" != "$src" ]] || return 0
    docker rm -f "$ctr" >/dev/null 2>&1 && log_ok "옛 이미지의 egress 프록시 컨테이너 $ctr 제거 (다음 작업 때 새 이미지로 뜬다)" || true
}
# MCP 샌드박스 — 앱이 auto_spawn 서버 컨테이너를 기동 시점의 이미지로 띄우고 재시작 전까지 그대로 쓴다. 이미지를 앱보다
# 늦게 빌드하면 서버가 옛 이미지에 남는다(2026-12-07 v1.164.0: Xvfb 없는 옛 이미지로 떠 playwright MCP 실패). 릴리스 track 은
# deploy 전에 빌드하고(cmd_env_update_unlocked), 그럴 수 없는 경로(openmake_llm.sh update 는 pull·빌드·재시작을 한 번에 한다)는
# 떠 있는 컨테이너가 옛 소스면 RUNTIME_CHANGED 로 재시작한다. 옛/새는 egress 프록시처럼 소스 해시 라벨로 가린다.
# 라벨 값은 apps/api/src/addons/mcp-runtime/sandbox-docker.ts 의 MCP_SANDBOX_ROLE_LABEL 과 같아야 한다(omk.test.sh 가 대조).
MCP_SANDBOX_ROLE_LABEL='openmake.role=mcp-sandbox'
mcp_runtime_src_hash() { # $1=llm dir — 빌드 컨텍스트의 파일 전부(하위 폴더 포함, 경로 이름 순)
    ( cd "$1/infra/mcp-runtime" 2>/dev/null && find . -type f | LC_ALL=C sort | while IFS= read -r f; do printf '%s\n' "$f"; cat "$f"; done ) | cksum | tr ' ' '-'
}
# 이 환경의 MCP 이미지($1)로 떠 있는 샌드박스 컨테이너 가운데 소스 해시가 $2 가 아닌 것(라벨 없는 것 포함)이 있으면 0.
# 이미지 이름은 컨테이너 설정(.Config.Image — run 에 넘긴 이름 그대로)으로 가린다. docker ps 의 IMAGE 칸과 ancestor 필터는
# 지금 그 태그가 가리키는 이미지로 풀려, 태그를 새 이미지에 빼앗긴 옛 컨테이너를 그 이름으로 찾지 못한다.
# 같은 호스트의 다른 환경(dev·staging — 태그가 다르다) 컨테이너는 보지 않는다.
mcp_sandbox_stale() { # $1=이미지 $2=소스 해시
    local ids info line
    ids="$(docker ps -q --filter "label=$MCP_SANDBOX_ROLE_LABEL" 2>/dev/null)" || return 1
    [[ -n "$ids" ]] || return 1
    # 그사이 내려간 컨테이너가 있으면 inspect 는 실패로 끝나지만 남은 것은 출력한다.
    # shellcheck disable=SC2086  # ids 는 줄바꿈으로 나뉜 컨테이너 ID 목록 — 낱낱의 인자로 넘긴다
    info="$(docker container inspect -f '{{.Config.Image}}|{{index .Config.Labels "omk.src"}}' $ids 2>/dev/null)" || true
    while IFS= read -r line; do
        [[ "${line%%|*}" == "$1" && "${line#*|}" != "$2" ]] && return 0
    done <<< "$info"
    return 1
}
RUNTIME_CHANGED=0
runtime_images_ensure() { # $1=llm dir $2=env
    local ldir="$1" env="$2" envf="$1/.env" mcp task src before after
    RUNTIME_CHANGED=0
    [[ "$(dotenv_get "$envf" OMK_RUNTIME_IMAGES)" != "off" ]] || { log_info "런타임 이미지 생략 (OMK_RUNTIME_IMAGES=off)"; return 0; }
    has docker && docker info >/dev/null 2>&1 || { log_warn "docker 를 쓸 수 없어 런타임 이미지를 건너뜁니다"; return 0; }
    egress_proxy_image_ensure "$ldir"   # 작고 독립적 — 아래 큰 이미지 빌드가 실패해도 프록시 이미지는 만든다
    mcp="openmake-mcp-runtime:$(runtime_image_tag "$env")"; task="openmake-task-runtime:$(runtime_image_tag "$env")"
    log_step "런타임 이미지 빌드: $mcp · $task (첫 빌드는 수 분)"
    src="$(mcp_runtime_src_hash "$ldir")"
    docker build -q -t "$mcp" --label "omk.src=$src" "$ldir/infra/mcp-runtime" >/dev/null \
        || { log_warn "$mcp 빌드 실패 — 건너뜁니다 (나중에 'omk env update $env')"; return 0; }
    # 이미 옛 이미지로 떠 있는 MCP 서버는 앱을 재시작해야 새 이미지로 다시 뜬다 — 아래 task 빌드가 실패해도 재시작은 한다.
    if mcp_sandbox_stale "$mcp" "$src"; then
        RUNTIME_CHANGED=1; log_info "옛 $mcp 로 떠 있는 MCP 서버가 있어 앱 재시작 대상입니다 (새 이미지로 다시 뜬다)"
    fi
    docker build -q -t "$task" --build-arg "BASE_IMAGE=$mcp" "$ldir/infra/task-runtime" >/dev/null \
        || { log_warn "$task 빌드 실패 — 건너뜁니다 (나중에 'omk env update $env')"; return 0; }
    before="$(grep -E '^(MCP_SANDBOX|TASK_SANDBOX|ARTIFACT_EXEC|ARTIFACT_EXPORT)_(IMAGE|ENABLED|ROOT)=' "$envf" 2>/dev/null | sort || true)"
    dotenv_set "$envf" MCP_SANDBOX_IMAGE "$mcp";    dotenv_set "$envf" ARTIFACT_EXEC_IMAGE "$mcp"
    dotenv_set "$envf" TASK_SANDBOX_IMAGE "$task";  dotenv_set "$envf" ARTIFACT_EXPORT_IMAGE "$task"
    dotenv_ensure "$envf" MCP_SANDBOX_ENABLED true; dotenv_ensure "$envf" TASK_SANDBOX_ENABLED true
    # 전용 Colima 를 쓰는 호스트만 — Linux·기존 설치본의 workspace 는 옮기지 않는다(진행 중인 작업 파일이 안 보이게 된다).
    if uses_colima; then sandbox_root_ensure "$envf" "$env"; fi
    dotenv_ensure "$envf" ARTIFACT_EXPORT_ENABLED true   # 내보내기(PDF·DOCX 등)는 task-runtime 이미지에서 돈다 — 이미지가 있어야 켤 수 있다
    after="$(grep -E '^(MCP_SANDBOX|TASK_SANDBOX|ARTIFACT_EXEC|ARTIFACT_EXPORT)_(IMAGE|ENABLED|ROOT)=' "$envf" | sort)"
    [[ "$before" == "$after" ]] || RUNTIME_CHANGED=1
    log_ok "런타임 이미지 준비: $mcp · $task"
}
runtime_images_remove() { # $1=env — 환경별 태그만 지운다. :latest 는 omk 밖에서도 쓰므로 남긴다.
    [[ "$1" != "$OMK_DEFAULT_ENV" ]] && has docker || return 0
    local i; for i in $(runtime_image_names "$1"); do docker rmi "$i" >/dev/null 2>&1 && log_ok "이미지 $i 삭제" || true; done
}

# ==============================================================================
# 운영 구성 옵션 — install_mac.sh 가 켠다. 주지 않으면 기존 동작 그대로다.
# ==============================================================================
# 운영 서버와 같은 구성을 새 호스트에 만들 때 필요한 것들이다. 전부 멱등이고, 실패는 설치를 멈추지 않는다.
#   .env 키:  OMK_OPS_PROFILE=1      --ops-profile 로 설치한 환경 (update 때 프로필의 새 키를 덧붙인다)
#            OMK_HTTPS_HOST=<host>   --https-host 로 켠 내부망 HTTPS (proxy_render 가 caddy.d/<env>-https.caddy 를 쓴다)
#            OMK_ARTIFACT_VIEWER=1   --artifact-viewer 로 켠 환경 (update 때 뷰어 vendor 를 새 소스에 맞춘다 — omk 밖에서
#                                    띄운 뷰어도 ARTIFACT_VIEWER_ENABLED=true 이고 vendor 폴더가 있으면 맞춘다, viewer_vendor_refresh.
#                                    컨테이너 설정이 바뀌었으면 이 키의 뷰어만 다시 올린다, viewer_container_refresh)
readonly OPS_PROFILE_REL="scripts/setup/profiles/ops-features.env"
readonly DGX_CHAT_PORT=8002 DGX_EMBED_PORT=8003 DGX_MUSIC_PORT=8005
# DGX 감지 라이브러리 — OMK_DGX_LEGACY_MODEL(옛 기본 served-model-name)·dgx_model_check·dgx_served_models·dgx_resolve_model.
# openmake_llm.sh deploy 도 같은 파일을 쓴다. curl|bash 부트스트랩(레포 밖)은 클론을 만든 뒤 dgx_lib_require 로 불러온다.
# shellcheck source=/dev/null
[[ -z "$SCRIPT_DIR" || ! -f "$SCRIPT_DIR/../lib/dgx-model.sh" ]] || . "$SCRIPT_DIR/../lib/dgx-model.sh"
dgx_lib_require() { # $1=llm dir — 이미 불러왔으면 그대로, 아니면 설치된 클론의 것
    declare -F dgx_resolve_model >/dev/null 2>&1 && return 0
    [[ -f "$1/scripts/lib/dgx-model.sh" ]] || die "DGX 감지 라이브러리가 없습니다: $1/scripts/lib/dgx-model.sh"
    # shellcheck source=/dev/null
    . "$1/scripts/lib/dgx-model.sh"
}
# DGX 채팅 vLLM 의 정식 served-model-name — 비우면 vLLM /models 에서 감지(dgx_resolve_model), 못 읽으면 litellm.env 에 기억된 값, 그것도 없으면 OMK_DGX_LEGACY_MODEL.
# 이름은 ID 일 뿐이다 — 실제 가중치와의 관계는 운영자가 vLLM 쪽에서 정하고, 능력은 모델 프로필·eval 로 따로 확인한다.
OMK_DGX_MODEL="${OMK_DGX_MODEL:-}"
readonly VIEWER_PORT=8088 VIEWER_HTTPS_PORT=8443
readonly VIEWER_API_PORT=52416   # infra/artifact-viewer/nginx.conf 의 인가 호출 대상 — 기본 인스턴스만 맞는다
# omk 가 띄우는 뷰어의 compose 프로젝트와 컨테이너 이름(docker-compose.yml 의 container_name)
readonly VIEWER_PROJECT=openmake-artifact-viewer VIEWER_CONTAINER=openmake-artifact-viewer
readonly HTTPS_PORT=443
OPS_CHANGED=0

# 웹 푸시 VAPID 키 쌍 (P-256, base64url) — 없을 때만 만든다.
vapid_ensure() { # $1=.env
    [[ -n "$(dotenv_get "$1" VAPID_PUBLIC_KEY)" && -n "$(dotenv_get "$1" VAPID_PRIVATE_KEY)" ]] && return 0
    has node || { log_warn "node 가 없어 웹 푸시 키를 만들지 못했습니다"; return 0; }
    local pair
    pair="$(node -e '
        const c = require("crypto"); const e = c.createECDH("prime256v1"); e.generateKeys();
        const priv = Buffer.alloc(32); const raw = e.getPrivateKey(); raw.copy(priv, 32 - raw.length);
        console.log(e.getPublicKey().toString("base64url") + " " + priv.toString("base64url"));' 2>/dev/null)" \
        || { log_warn "웹 푸시 키 생성 실패"; return 0; }
    dotenv_set "$1" VAPID_PUBLIC_KEY "${pair%% *}"
    dotenv_set "$1" VAPID_PRIVATE_KEY "${pair##* }"
    dotenv_ensure "$1" VAPID_SUBJECT "mailto:$(dotenv_get "$1" DEFAULT_ADMIN_EMAIL)"
    log_ok "웹 푸시 VAPID 키 생성"
}

# 차단 우회 스크래핑(curl_cffi) 전용 파이썬 — SCRAPER_PYTHON_BIN
scraper_venv_ensure() { # $1=.env $2=env
    local d py; d="$(env_dir "$2")/venvs/scraper"; py="$d/bin/python3"
    if ! "$py" -c 'import curl_cffi' >/dev/null 2>&1; then
        if has uv; then uv venv -q --python 3.12 "$d" && uv pip install -q --python "$d/bin/python" curl_cffi
        elif has python3; then python3 -m venv "$d" && "$d/bin/pip" install -q curl_cffi
        else false; fi || { log_warn "스크래퍼 파이썬(curl_cffi) 설치 실패 — 차단 우회 스크래핑 없이 계속합니다"; return 0; }
    fi
    dotenv_set "$1" SCRAPER_PYTHON_BIN "$py"
}

# 운영 기능 프로필 — .env 에 없는 키만 덧붙인다(사용자가 고친 값은 건드리지 않는다).
ops_profile_apply() { # $1=llm dir $2=env
    local ldir="$1" env="$2" envf="$1/.env" prof line key added=0 before
    prof="$ldir/$OPS_PROFILE_REL"
    [[ -f "$prof" ]] || { log_warn "운영 기능 프로필이 없습니다: $prof — 건너뜁니다"; return 0; }
    log_step "운영 기능 프로필"
    before="$(cksum < "$envf")"
    while IFS= read -r line || [[ -n "$line" ]]; do
        [[ -z "$line" || "$line" == \#* ]] && continue
        key="${line%%=*}"
        grep -qE "^${key}=" "$envf" || { printf '%s\n' "$line" >> "$envf"; added=$((added + 1)); }
    done < "$prof"
    dotenv_set "$envf" OMK_OPS_PROFILE 1
    sandbox_root_ensure "$envf" "$env"
    vapid_ensure "$envf"
    scraper_venv_ensure "$envf" "$env"
    [[ "$before" == "$(cksum < "$envf")" ]] || OPS_CHANGED=1
    log_ok "운영 기능 프로필 적용 ($added 개 키 추가)"
}

# 프로필이 켠 샌드박스 스위치를, 런타임 이미지가 없으면 끈다 — 켜진 채 이미지가 없으면 호출마다 실패한다.
ops_sandbox_guard() { # $1=llm dir
    local envf="$1/.env" img k
    [[ "$(dotenv_get "$envf" OMK_OPS_PROFILE)" == "1" ]] || return 0
    img="$(dotenv_get "$envf" TASK_SANDBOX_IMAGE)"
    if [[ "$(dotenv_get "$envf" OMK_RUNTIME_IMAGES)" == "off" ]] || ! { has docker && docker image inspect "$img" >/dev/null 2>&1; }; then
        for k in MCP_SANDBOX_ENABLED TASK_SANDBOX_ENABLED ARTIFACT_EXEC_ENABLED ARTIFACT_EXPORT_ENABLED; do
            [[ "$(dotenv_get "$envf" "$k")" == "false" ]] || { dotenv_set "$envf" "$k" false; OPS_CHANGED=1; }
        done
        log_warn "런타임 이미지($img)가 없어 샌드박스 기능을 껐습니다 — 이미지를 빌드한 뒤('omk env update') .env 에서 다시 켜세요"
    fi
    return 0
}

# ── DGX vLLM ─────────────────────────────────────────────────────────────────
DGX_LINE=""
dgx_http_code() { # $1=host $2=port $3=path $4=key → HTTP 코드 (000 = 연결 불가)
    local a=(); [[ -n "${4:-}" ]] && a=(-H "Authorization: Bearer $4")
    curl -s -m 6 -o /dev/null -w '%{http_code}' ${a[@]+"${a[@]}"} "http://$1:$2$3" 2>/dev/null || true
}
# 게이트웨이의 음악 주소 · 앱의 DGX 파생값(정확 토큰 재계산·GPU 지표·SSRF 허용) · 연결 확인.
# 채팅·임베딩 주소는 호출자가 litellm_ensure 에 넘긴다(--qwen-vllm-base/--bge-vllm-base 와 같은 경로).
# DGX 모델 ID 검사·vLLM 서빙 이름 감지(dgx_model_check·dgx_served_models·dgx_resolve_model)는 scripts/lib/dgx-model.sh 에 있다.
# 업스트림 모델 이름은 DGX 기록 유무와 무관하게 레포 config 의 정적 항목 이름과 겹치면 안 된다 — 같은 model_name 의 두 배포가 렌더된다.
# 자동으로 고치지 않는다. 기록이 없으면 DGX 를 쓰는 환경인지 알 수 없으므로 원인과 두 선택지를 알린다.
upstream_model_check() { # $1=업스트림 모델 $2=레포 litellm config $3=기억된(또는 이번) DGX 모델 → 0=쓸 수 있음, 아니면 사유를 출력
    [[ -n "$1" && -f "${2:-}" ]] || return 0
    grep -qxF -e "  - model_name: $1" -e "  - model_name: \"$1\"" "$2" || return 0
    if [[ -z "${3:-}" ]]; then
        printf '이 환경에 OMK_DGX_MODEL 기록이 없어 DGX 사용 여부를 알 수 없습니다 — 업스트림 모델 %s 가 게이트웨이 config 항목과 같은 이름입니다. DGX 를 쓰는 환경이면 OMK_DGX_MODEL=<정식 ID> omk env install <env> --dgx-host <호스트> 로 기록하고, 아니면 --llm-model 을 다른 이름으로 주십시오' "$1"
    else
        printf '업스트림 모델 %s 가 게이트웨이 config 항목과 같은 이름입니다 — --llm-model 을 다른 이름으로 주십시오' "$1"
    fi
    return 1
}
DGX_SYNC_CHANGED=0 DGX_SYNC_TARGET="" DGX_SYNC_PIN=""
# 설치·dev setup 이 사용자 설정(.env·litellm.env)을 바꾸기 전에 DGX 모델과 업스트림 모델의 충돌을 거른다 — 뒤 단계(dgx_apply·
# litellm_ensure)가 앱 기본 모델만 바꾼 채 렌더에서 멈추지 않게. 이번 실행에 준 값이 있으면 그것, 없으면 litellm.env 에 기억된 값으로 본다.
# --dgx-host 를 준 실행은 vLLM 이 서빙하는 이름으로 OMK_DGX_MODEL 을 확정한다(뒤의 dgx_apply 가 그 값을 두 파일에 쓴다).
dgx_preflight() { # $1=llm dir $2=env $3=--dgx-host 를 줬나(1|0) $4=새 업스트림 base $5=새 업스트림 model [$6=vLLM 채팅 base — 비면 감지 생략 $7=vLLM key]
    local lenv model up why r exp="$OMK_DGX_MODEL"; lenv="$(litellm_dir "$2")/litellm.env"
    if [[ "$3" == 1 && -n "${6:-}" ]]; then
        r="$(dgx_resolve_model "$6" "${7:-}" "$OMK_DGX_MODEL" "$(dotenv_get "$lenv" OMK_DGX_MODEL)" \
            "$(dotenv_get "$lenv" OMK_DGX_MODEL_PINNED)" "$1/scripts/vllm/litellm.config.yaml")" || exit 2
        OMK_DGX_MODEL="${r% *}"; DGX_RESOLVE_SOURCE="${r##* }"
        # vLLM 에 닿지 못해도 명시로 준 값은 고정한다(update 와 같다) — 다음 update 가 감지값으로 되돌리지 않게.
        [[ "$DGX_RESOLVE_SOURCE" != fallback || -z "$exp" || "$exp" == auto ]] || DGX_RESOLVE_SOURCE=explicit
    fi
    model="$(dotenv_get "$lenv" OMK_DGX_MODEL)"; [[ "$3" != 1 ]] || model="${OMK_DGX_MODEL:-$model}"
    up="$(dotenv_get "$lenv" OMK_UPSTREAM_MODEL)"; [[ -z "${4:-}" || -z "${5:-}" ]] || up="$5"
    if [[ "$3" == 1 || -n "$model" ]]; then
        model="${model:-$OMK_DGX_LEGACY_MODEL}"
        why="$(dgx_model_check "$model" "$1/scripts/vllm/litellm.config.yaml" "$up")" || die "OMK_DGX_MODEL — $why"
    fi
    # DGX 를 쓰지 않거나 기록이 없는 환경도 업스트림이 정적 항목과 겹치면 멈춘다.
    why="$(upstream_model_check "$up" "$1/scripts/vllm/litellm.config.yaml" "$model")" || die "OMK_UPSTREAM_MODEL — $why"
}
# 'omk env update' — DGX 를 쓰는 환경(litellm.env 에 QWEN_VLLM_API_BASE)이면 vLLM 이 지금 서빙하는 이름으로 앱 기본 모델과 게이트웨이
# 기억값을 같은 값으로 함께 맞춘다. 판정(dgx_update_sync)은 첫 부작용 전에, 쓰기(dgx_update_apply)는 배포 뒤 게이트웨이를 다시 그리기
# 직전에 한다 — 배포 중 재시작된 API 는 옛 이름(게이트웨이에 그대로 있는 라우트)을 쓰고, 게이트웨이가 새 config 로 뜬 뒤 API 가 새 이름으로
# 재시작돼 채팅이 끊기는 구간이 없다. 앱 기본값이 DGX 이름이 아니면(운영자가 일부러 둔 값) 바꾸지 않고 멈춘다.
# vLLM 에 닿지 못하면 경고만 하고 그대로 둔다 — 뒤의 dgx_update_guard 가 종전대로 판정한다. 명시값(OMK_DGX_MODEL, auto)도 받는다.
dgx_update_sync() { # $1=llm dir $2=env → DGX_SYNC_TARGET(바꿀 값, 비면 그대로)·DGX_SYNC_PIN(1|0)
    local envf="$1/.env" lenv cfg base key app dgx pin up r model src served list is_dgx=0 why newpin exp="$OMK_DGX_MODEL"
    DGX_SYNC_CHANGED=0; DGX_SYNC_TARGET=""; DGX_SYNC_PIN=""
    [[ "$exp" != auto ]] || exp=""   # auto 는 고정 해제일 뿐 명시값이 아니다
    [[ "$(dotenv_get "$envf" OMK_LITELLM)" != "off" ]] || return 0
    lenv="$(litellm_dir "$2")/litellm.env"; [[ -f "$lenv" ]] || return 0
    base="$(dotenv_get "$lenv" QWEN_VLLM_API_BASE)"; [[ -n "$base" ]] || return 0
    cfg="$1/scripts/vllm/litellm.config.yaml"; [[ -f "$cfg" ]] || return 0
    key="$(dotenv_get "$lenv" VLLM_API_KEY)"; dgx="$(dotenv_get "$lenv" OMK_DGX_MODEL)"; up="$(dotenv_get "$lenv" OMK_UPSTREAM_MODEL)"
    pin="$(dotenv_get "$lenv" OMK_DGX_MODEL_PINNED)"; pin="${pin:-0}"
    app="$(dotenv_get "$envf" LLM_DEFAULT_MODEL)"; app="${app:-$OMK_DGX_LEGACY_MODEL}"   # 비면 앱 스키마 기본값
    r="$(dgx_resolve_model "$base" "$key" "$OMK_DGX_MODEL" "$dgx" "$pin" "$cfg")" || exit 2
    model="${r% *}"; src="${r##* }"
    [[ "$src" != fallback || -n "$exp" ]] || return 0
    case "$src" in explicit) newpin=1 ;; pinned) newpin="$pin" ;; fallback) newpin=1 ;; *) newpin=0 ;; esac
    [[ "$app" != "$model" || "$dgx" != "$model" || "$pin" != "$newpin" ]] || return 0
    # 옛 이름만 서빙하는 무기록 설치 — 기록할 것도 재시작할 것도 없다.
    [[ "$app" != "$OMK_DGX_LEGACY_MODEL" || "$model" != "$OMK_DGX_LEGACY_MODEL" || -n "$dgx" || "$newpin" == 1 ]] || return 0
    served="$(dgx_served_models "$base" "$key")" || served=""
    [[ "$app" == "$OMK_DGX_LEGACY_MODEL" || "$app" == "$dgx" ]] && is_dgx=1
    grep -qxF -e "$app" <<<"$served" && is_dgx=1
    list="$(printf '%s' "$served" | tr '\n' ',' | sed -e 's/,$//' -e 's/,/, /g')"
    [[ $is_dgx -eq 1 || -n "$exp" ]] \
        || die "앱 기본 모델(LLM_DEFAULT_MODEL=$app)이 vLLM 서빙 이름(${list:-확인 불가})이 아니라 자동으로 바꾸지 않습니다 — 아무것도 바꾸지 않았습니다. DGX 모델로 쓰려면 'OMK_DGX_MODEL=$model omk env update $2', 아니면 ${envf} 를 확인한 뒤 다시 실행하십시오"
    why="$(dgx_model_check "$model" "$cfg" "$up")" || die "OMK_DGX_MODEL — $why ($lenv) — 아무것도 바꾸지 않았습니다"
    # 맞출 값이 있으면 뒤의 dgx_update_guard 를 건너뛰므로 그 안의 업스트림 검사를 여기서 한다.
    why="$(upstream_model_check "$up" "$cfg" "$model")" || die "OMK_UPSTREAM_MODEL — $why ($lenv) — 아무것도 바꾸지 않았습니다"
    DGX_SYNC_TARGET="$model"; DGX_SYNC_PIN="$newpin"
    log_info "DGX 모델 이름 맞춤 예정: 앱 $app / 게이트웨이 ${dgx:-기록 없음} → $model (출처 $src) — 배포 뒤 게이트웨이를 다시 그릴 때 함께 바꿉니다"
}
dgx_update_apply() { # $1=llm dir $2=env — dgx_update_sync 가 정한 값을 앱·게이트웨이에 함께 쓴다(게이트웨이 재렌더 직전)
    local envf="$1/.env" lenv cfg up why app t
    [[ -n "$DGX_SYNC_TARGET" ]] || return 0
    lenv="$(litellm_dir "$2")/litellm.env"; cfg="$1/scripts/vllm/litellm.config.yaml"; up="$(dotenv_get "$lenv" OMK_UPSTREAM_MODEL)"
    # 새 버전의 레포 config 로 한 번 더 보고, 바뀐 값으로 config 를 임시로 그려 본다 — 배포로 config 가 바뀌었을 수 있고,
    # 앱만 새 이름이 된 채 게이트웨이 렌더가 실패하면 다음 재시작에서 기본 모델 호출이 끊긴다. 실패하면 아무것도 쓰지 않는다.
    why="$(dgx_model_check "$DGX_SYNC_TARGET" "$cfg" "$up")" || die "OMK_DGX_MODEL — $why ($lenv) — 모델 이름은 바꾸지 않았습니다(코드 갱신은 끝남)"
    why="$(upstream_model_check "$up" "$cfg" "$DGX_SYNC_TARGET")" || die "OMK_UPSTREAM_MODEL — $why ($lenv) — 모델 이름은 바꾸지 않았습니다(코드 갱신은 끝남)"
    t="$(mktemp -d)"; cp "$lenv" "$t/l.env"; dotenv_set "$t/l.env" OMK_DGX_MODEL "$DGX_SYNC_TARGET"
    if ! litellm_render_config "$cfg" "$t/l.env" "$t/out.yaml" >/dev/null 2>&1; then
        rm -rf "$t"; die "새 모델 이름($DGX_SYNC_TARGET)으로 게이트웨이 config 를 만들 수 없습니다 — 모델 이름은 바꾸지 않았습니다(코드 갱신은 끝남). $lenv 를 확인하세요"
    fi
    rm -rf "$t"
    app="$(dotenv_get "$envf" LLM_DEFAULT_MODEL)"
    # 게이트웨이 쪽을 먼저 — 앱만 새 이름인 상태가 생기지 않게.
    dotenv_set "$lenv" OMK_DGX_MODEL "$DGX_SYNC_TARGET"; dotenv_set "$lenv" OMK_DGX_MODEL_PINNED "$DGX_SYNC_PIN"
    dotenv_set "$envf" LLM_DEFAULT_MODEL "$DGX_SYNC_TARGET"
    log_info "DGX 모델 이름 맞춤: 앱 ${app:-기본값} → $DGX_SYNC_TARGET (게이트웨이 같은 값$([[ "$DGX_SYNC_PIN" != 1 ]] || printf ', 고정'))"
    [[ "$app" == "$DGX_SYNC_TARGET" ]] || DGX_SYNC_CHANGED=1   # 앱 .env 가 바뀐 경우만 API 재시작
}
# 'omk env update' 는 앱 .env 를 그대로 두고 게이트웨이 config 만 litellm.env 로 다시 그린다 — 두 쪽 모델 이름이 어긋난 채 올리면
# 앱 기본 모델이 게이트웨이에 없는 이름이 된다. 첫 부작용 전에 멈추고 확인을 요청한다(자동으로 고치지 않는다).
dgx_update_guard() { # $1=llm dir $2=env
    local envf="$1/.env" lenv cfg app dgx up p
    [[ "$(dotenv_get "$envf" OMK_LITELLM)" != "off" ]] || return 0
    lenv="$(litellm_dir "$2")/litellm.env"; [[ -f "$lenv" ]] || return 0
    cfg="$1/scripts/vllm/litellm.config.yaml"
    dgx="$(dotenv_get "$lenv" OMK_DGX_MODEL)"; up="$(dotenv_get "$lenv" OMK_UPSTREAM_MODEL)"
    # 기록된 값끼리 충돌하면 뒤의 litellm_ensure 렌더가 앱을 갱신한 뒤에 멈춘다 — 여기서 먼저 거른다.
    [[ -z "$dgx" ]] || p="$(dgx_model_check "$dgx" "$cfg" "$up")" || die "OMK_DGX_MODEL — $p ($lenv) — 아무것도 바꾸지 않았습니다"
    p="$(upstream_model_check "$up" "$cfg" "$dgx")" || die "OMK_UPSTREAM_MODEL — $p ($lenv) — 아무것도 바꾸지 않았습니다"
    app="$(dotenv_get "$envf" LLM_DEFAULT_MODEL)"; [[ -n "$app" ]] || return 0   # 비면 앱 스키마 기본값(qwen3.8-flash-next)
    if [[ -n "$dgx" ]]; then
        [[ "$app" == "$dgx" ]] || die "앱 기본 모델(LLM_DEFAULT_MODEL=$app)과 게이트웨이 DGX 모델(OMK_DGX_MODEL=$dgx)이 다릅니다 — 아무것도 바꾸지 않았습니다. 같은 값으로 맞추려면 'OMK_DGX_MODEL=<값> omk env install $2 --dgx-host <호스트>'(기억된 값 갱신) 또는 ${envf}·${lenv} 를 확인한 뒤 다시 실행하십시오"
        return 0
    fi
    [[ -z "$up" || "$app" != "$up" ]] || return 0
    [[ -f "$cfg" ]] || return 0   # config 가 없으면 litellm_ensure 도 건너뛴다
    grep -qxF -e "  - model_name: $app" -e "  - model_name: \"$app\"" "$cfg" && return 0
    # 와일드카드 라우트(openrouter/* 등)도 게이트웨이가 받는 이름이다.
    while IFS= read -r p; do [[ -z "$p" || "$app" != "$p"* ]] || return 0; done < <(sed -nE 's#^  - model_name: "?([^"*]*/)\*"?$#\1#p' "$cfg")
    die "이 환경에 OMK_DGX_MODEL 기록이 없고 앱 기본 모델(LLM_DEFAULT_MODEL=$app)이 게이트웨이가 만들 이름(레포 config 항목${up:+, 업스트림 $up})에 없습니다 — 아무것도 바꾸지 않았습니다. DGX 를 쓰는 환경이면 'OMK_DGX_MODEL=$app omk env install $2 --dgx-host <호스트>' 로 기록하고, 아니면 $envf 의 LLM_DEFAULT_MODEL 을 확인한 뒤 다시 실행하십시오"
}
dgx_apply() { # $1=llm dir $2=env $3=host $4=vLLM key [$5=이번 실행의 업스트림 model — 없으면 litellm.env 에 기억된 값]
    local envf="$1/.env" host="$3" key="${4:-}" d lenv chat embed music model why up
    d="$(litellm_dir "$2")"; lenv="$d/litellm.env"
    model="${OMK_DGX_MODEL:-$(dotenv_get "$lenv" OMK_DGX_MODEL)}"; model="${model:-$OMK_DGX_LEGACY_MODEL}"
    up="${5:-$(dotenv_get "$lenv" OMK_UPSTREAM_MODEL)}"
    why="$(dgx_model_check "$model" "$1/scripts/vllm/litellm.config.yaml" "$up")" || die "OMK_DGX_MODEL — $why"
    log_step "DGX vLLM: $host (모델 $model${DGX_RESOLVE_SOURCE:+, 출처 $DGX_RESOLVE_SOURCE})"
    mkdir -p "$d"; chmod 700 "$d"; [[ -f "$lenv" ]] || : > "$lenv"; chmod 600 "$lenv"
    dotenv_set "$lenv" ACESTEP_API_BASE "http://$host:$DGX_MUSIC_PORT/v1"
    dotenv_set "$lenv" ACESTEP_CHAT_URL "http://$host:$DGX_MUSIC_PORT/v1/chat/completions"
    # 앱 기본 모델과 게이트웨이 정식 항목이 같은 값을 받는다 — 'omk env update' 는 litellm.env 의 값으로 config 를 다시 그린다.
    dotenv_set "$lenv" OMK_DGX_MODEL "$model"
    # 명시로 준 값(또는 고정해 둔 값)은 다음 감지가 덮어쓰지 않게 고정한다 — OMK_DGX_MODEL=auto 로 감지로 돌아간다.
    case "$DGX_RESOLVE_SOURCE" in explicit|pinned) dotenv_set "$lenv" OMK_DGX_MODEL_PINNED 1 ;; served) dotenv_set "$lenv" OMK_DGX_MODEL_PINNED 0 ;; esac
    dotenv_set "$envf" LLM_DEFAULT_MODEL "$model"
    dotenv_set "$envf" LLM_TOKENIZE_URL "http://$host:$DGX_CHAT_PORT/tokenize"
    [[ -z "$key" ]] || dotenv_set "$envf" LLM_TOKENIZE_API_KEY "$key"
    dotenv_set "$envf" VLLM_METRICS_URLS "http://$host:$DGX_CHAT_PORT/metrics,http://$host:$DGX_EMBED_PORT/metrics"
    dotenv_set "$envf" SSRF_ALLOWED_HOSTS "$(csv_union "$(dotenv_get "$envf" SSRF_ALLOWED_HOSTS)" "$host")"
    chat="$(dgx_http_code "$host" "$DGX_CHAT_PORT" /v1/models "$key")"
    embed="$(dgx_http_code "$host" "$DGX_EMBED_PORT" /v1/models "$key")"
    # ACE-Step 은 루트(/)에 핸들러가 없어 404 를 준다 — 살아 있어도 "음악 :8005=404" 로 찍혔다. /health 로 본다.
    music="$(dgx_http_code "$host" "$DGX_MUSIC_PORT" /health "")"
    DGX_LINE="채팅 :$DGX_CHAT_PORT=$chat · 임베딩 :$DGX_EMBED_PORT=$embed · 음악 :$DGX_MUSIC_PORT=$music"
    case "$chat" in
        200) log_ok "DGX 연결 확인 ($DGX_LINE)" ;;
        401) log_warn "DGX vLLM 키 불일치(401) — --vllm-api-key 를 확인하세요 ($DGX_LINE)" ;;
        *)   log_warn "DGX 채팅 모델에 연결하지 못했습니다 ($DGX_LINE) — LAN 이면 DGX vLLM 바인딩·방화벽, Tailscale 이면 ACL 을 확인하세요" ;;
    esac
    return 0
}

# ── 내부망 HTTPS (Caddy tls internal) ────────────────────────────────────────
# 사내망에는 공인 인증서를 받을 도메인이 없다 — Caddy 의 내부 인증기관이 발급하고, 사용자 기기는 그 루트를
# 한 번 신뢰 등록한다. 프록시(omk-proxy)가 :443 에서 같은 라우팅(웹·REST·WebSocket 한 origin)을 한다.
https_template() { # $1=llm dir
    local cand
    for cand in "${SCRIPT_DIR:+$SCRIPT_DIR/../caddy/internal.caddy.tmpl}" "$1/scripts/caddy/internal.caddy.tmpl"; do
        [[ -n "$cand" && -f "$cand" ]] && { printf '%s' "$cand"; return 0; }
    done
    return 1
}
caddy_root_ca() { # Caddy 가 사용자 권한(PM2)으로 돌 때 내부 인증기관 루트 위치
    case "$(uname -s)" in
        Darwin) printf '%s' "$HOME/Library/Application Support/Caddy/pki/authorities/local/root.crt" ;;
        *)      printf '%s' "${XDG_DATA_HOME:-$HOME/.local/share}/caddy/pki/authorities/local/root.crt" ;;
    esac
}
https_root_ca_out() { printf '%s/https/openmake-internal-root.crt' "$OMK_ROOT"; }
https_render() { # $1=env — .env 의 OMK_HTTPS_HOST 가 있을 때만 caddy.d/<env>-https.caddy
    local env="$1" ldir envf host tmpl out api web url
    ldir="$(llm_dir "$env")"; envf="$ldir/.env"; out="$(proxy_dir)/caddy.d/$env-https.caddy"
    host="$(dotenv_get "$envf" OMK_HTTPS_HOST)"
    [[ -n "$host" ]] || { rm -f "$out"; return 0; }
    tmpl="$(https_template "$ldir")" || { log_warn "internal.caddy.tmpl 을 찾을 수 없어 HTTPS 를 건너뜁니다"; return 0; }
    if port_in_use "$HTTPS_PORT" && [[ ! -f "$out" ]] && ! proxy_is_ours; then
        log_warn "포트 $HTTPS_PORT 을 다른 프로세스가 쓰고 있어 내부망 HTTPS 를 건너뜁니다 (brew services 의 caddy 등)"
        return 0
    fi
    api="$(llm_api_port "$ldir")"; web="$(llm_web_port "$ldir")"
    sed -e "s|{{HOST}}|$host|g" -e "s|{{API_PORT}}|$api|g" -e "s|{{WEB_PORT}}|$web|g" "$tmpl" > "$out"
    if [[ "$(dotenv_get "$envf" OMK_ARTIFACT_VIEWER)" == "1" ]]; then
        printf '\n# artifact-viewer — 별도 origin(포트)\n%s:%s {\n\ttls internal\n\treverse_proxy localhost:%s\n}\n' \
            "$host" "$VIEWER_HTTPS_PORT" "$VIEWER_PORT" >> "$out"
    fi
    url="https://$host"
    dotenv_set "$envf" OMK_APP_URL "$url"
    dotenv_set "$envf" SWAGGER_BASE_URL "$url"
    dotenv_set "$envf" CORS_ORIGINS "$(csv_union "$(dotenv_get "$envf" CORS_ORIGINS)" "$url")"
    dotenv_set "$envf" COOKIE_SECURE true
    dotenv_set "$envf" ALLOW_INSECURE_COOKIES false
    log_ok "내부망 HTTPS 설정 → $out ($url → api :$api / web :$web)"
}
# 프록시가 인증서를 발급한 뒤 루트를 꺼내 둔다 — 사용자 기기에 나눠 줄 파일.
https_export_root_ca() {
    ls "$(proxy_dir)"/caddy.d/*-https.caddy >/dev/null 2>&1 || return 0
    local src out i; src="$(caddy_root_ca)"; out="$(https_root_ca_out)"
    for ((i = 0; i < 20; i++)); do [[ -f "$src" ]] && break; sleep 1; done
    [[ -f "$src" ]] || { log_warn "Caddy 내부 인증기관 루트를 찾지 못했습니다: $src"; return 0; }
    mkdir -p "$(dirname "$out")"; cp "$src" "$out"; chmod 644 "$out"
    log_ok "내부 루트 인증서 → $out (사용자 기기마다 한 번 신뢰 등록)"
}

# ── artifact-viewer (선택) ───────────────────────────────────────────────────
# 백엔드·compose 와 같은 데이터 경로 — 셸 env(빈 값이면 기본) → .env → <llm>/data/artifact-viewer, 상대 경로는 llm 폴더 기준.
viewer_data_dir() { # $1=llm dir
    local ldir="$1" data="${ARTIFACT_VIEWER_DATA_DIR:-}"
    if [[ -z "${ARTIFACT_VIEWER_DATA_DIR+x}" ]]; then
        data="$(node -e 'const fs = require("node:fs"); const { parseEnv } = require("node:util"); process.stdout.write(parseEnv(fs.readFileSync(process.argv[1], "utf8")).ARTIFACT_VIEWER_DATA_DIR || "")' "$ldir/.env")" || return 1
    fi
    [[ -n "$data" ]] || data="data/artifact-viewer"
    case "$data" in /*) ;; *) data="$ldir/$data" ;; esac
    printf '%s' "$data"
}
# 라이브러리(판·sha256 고정 — 이미 맞으면 받지 않는다)와 bootstrap.js 를 <data>/vendor 에. 실패의 자세한 내용은 stderr 로 나온다.
viewer_vendor_sync() { # $1=llm dir $2=data dir
    ( cd "$1" && ARTIFACT_VIEWER_DATA_DIR="$2" bash infra/artifact-viewer/fetch-vendor.sh >/dev/null )
}
# 뷰어 컨테이너 설정의 cksum — docker-compose.yml·nginx.conf. 올릴 때 omk.src 라벨로 남겨 update 가 바뀌었는지 가린다.
viewer_src_hash() { cat "$1/infra/artifact-viewer/docker-compose.yml" "$1/infra/artifact-viewer/nginx.conf" 2>/dev/null | cksum | tr ' ' '-' || true; }   # $1=llm dir
# 뷰어 compose — 데이터 경로·포트·설정 cksum(OMK_VIEWER_SRC → omk.src 라벨)을 넘긴다. compose 의 변수 치환은 셸 환경이 --env-file 보다 앞선다.
viewer_compose() { # $1=llm dir $2=data dir $3..=compose 하위 명령
    local ldir="$1" data="$2" src; shift 2
    src="$(viewer_src_hash "$ldir")"
    ( cd "$ldir" && ARTIFACT_VIEWER_DATA_DIR="$data" ARTIFACT_VIEWER_PORT="$VIEWER_PORT" OMK_VIEWER_SRC="$src" \
        docker compose --env-file "$ldir/.env" -p "$VIEWER_PROJECT" -f infra/artifact-viewer/docker-compose.yml "$@" )
}
# 새 nginx.conf 가 그 이미지에서 뜨는지 — 컨테이너와 같은 인가 대상 이름(host.docker.internal)을 붙여 nginx -t 만 돌린다. 이미지는 이때 받는다.
viewer_nginx_check() { # $1=llm dir $2=이미지 → 실패면 nginx 출력
    local conf; conf="$(cd "$1/infra/artifact-viewer" && pwd -P)/nginx.conf" || return 1
    docker run --rm --add-host host.docker.internal:host-gateway -v "$conf:/etc/nginx/conf.d/default.conf:ro" "$2" nginx -t 2>&1
}
viewer_ensure() { # $1=llm dir
    local ldir="$1" envf="$1/.env" host origin data
    [[ "$(dotenv_get "$envf" OMK_ARTIFACT_VIEWER)" == "1" ]] || return 0
    if [[ "$(llm_api_port "$ldir")" != "$VIEWER_API_PORT" ]]; then
        log_warn "artifact-viewer 는 백엔드 :$VIEWER_API_PORT 를 전제로 합니다(nginx.conf) — API :$(llm_api_port "$ldir") 인 이 환경은 건너뜁니다"
        return 0
    fi
    has docker && docker info >/dev/null 2>&1 || { log_warn "docker 를 쓸 수 없어 artifact-viewer 를 건너뜁니다"; return 0; }
    log_step "artifact-viewer"
    data="$(viewer_data_dir "$ldir")" || return 1
    viewer_vendor_sync "$ldir" "$data" || { log_warn "artifact-viewer 라이브러리 준비 실패 — 건너뜁니다"; return 0; }
    dotenv_ensure_secret "$envf" ARTIFACT_VIEWER_SIGNING_KEY || { log_warn "artifact-viewer 서명 키를 만들지 못했습니다 — 건너뜁니다"; return 0; }
    viewer_compose "$ldir" "$data" up -d >/dev/null || { log_warn "artifact-viewer 기동 실패 — 건너뜁니다"; return 0; }
    host="$(dotenv_get "$envf" OMK_HTTPS_HOST)"
    if [[ -n "$host" ]]; then
        origin="https://$host:$VIEWER_HTTPS_PORT"
    else
        host="$(dotenv_get "$envf" OMK_ENV_HOSTS | cut -d, -f1)"
        origin="http://${host:-localhost}:$VIEWER_PORT"
    fi
    dotenv_set "$envf" ARTIFACT_VIEWER_ENABLED true
    dotenv_set "$envf" ARTIFACT_VIEWER_ORIGIN "$origin"
    log_ok "artifact-viewer → $origin"
}
# 'omk env update' — 뷰어 환경은 배포마다 vendor 를 새 소스에 맞춘다. 라이브러리는 fetch-vendor.sh 의 고정 판이고
# bootstrap.js 는 저장소 파일에 그 캐시 키(?v=)를 채운 것이다 — 이미 맞으면 받지 않는다(네트워크 없음). 백엔드는 게시할 때
# 서빙 중인 bootstrap.js 의 sha256 으로 그 주소의 ?v= 를 만든다. 뷰어 환경은 API 가 :52416 이고
#   OMK_ARTIFACT_VIEWER=1          --artifact-viewer 로 설치한 환경(viewer_ensure 와 같은 판정) — vendor 가 없으면 만든다
#   ARTIFACT_VIEWER_ENABLED=true   omk 밖에서 뷰어를 띄운 환경(운영 등) — <data>/vendor 가 이미 있을 때만. 없으면 뷰어가
#                                  다른 경로를 쓰거나 없는 것이므로 새로 깔지 않고 경고만 한다.
# :52416 이 아닌 환경은 nginx.conf 의 인가 대상이 아니라 뷰어를 쓸 수 없다 — 데이터 경로를 함께 쓰는 다른 환경이
# bootstrap.js 를 제 판으로 덮지 않게 건너뛴다(omk 설치는 경고를 설치 때 했다).
# 실패는 다른 선택 기능처럼 경고만 하고 갱신을 계속한다: 앱은 이미 새 판으로 떴고, 받지 못한 라이브러리는 있던 파일이 남는다.
# 컨테이너는 데이터 디렉토리를 그대로 읽으므로 재기동하지 않는다.
viewer_vendor_refresh() { # $1=llm dir
    local ldir="$1" envf="$1/.env" data manual=0
    if [[ "$(dotenv_get "$envf" OMK_ARTIFACT_VIEWER)" != "1" ]]; then
        [[ "$(dotenv_get "$envf" ARTIFACT_VIEWER_ENABLED)" == "true" ]] || return 0   # 백엔드와 같은 판정(=== 'true')
        manual=1
    fi
    [[ "$(llm_api_port "$ldir")" == "$VIEWER_API_PORT" ]] || return 0
    data="$(viewer_data_dir "$ldir")" || { log_warn "artifact-viewer 데이터 경로를 읽지 못해 vendor 를 맞추지 않았습니다 ($envf)"; return 0; }
    if [[ $manual -eq 1 && ! -d "$data/vendor" ]]; then
        log_warn "ARTIFACT_VIEWER_ENABLED=true 인데 $data/vendor 가 없어 vendor 를 맞추지 않았습니다 — 뷰어 컨테이너의 /srv 마운트 원본이 이 경로인지 확인하세요. 이 경로가 맞으면 한 번: cd '$ldir' && ARTIFACT_VIEWER_DATA_DIR='$data' bash infra/artifact-viewer/fetch-vendor.sh"
        return 0
    fi
    if viewer_vendor_sync "$ldir" "$data"; then
        log_ok "artifact-viewer vendor → $data/vendor"
    else
        log_warn "artifact-viewer vendor 를 맞추지 못했습니다 — 받지 못한 라이브러리는 있던 파일이 쓰입니다. 고친 뒤: cd '$ldir' && ARTIFACT_VIEWER_DATA_DIR='$data' bash infra/artifact-viewer/fetch-vendor.sh"
    fi
    return 0
}
# 'omk env update' — omk 로 설치한 뷰어(OMK_ARTIFACT_VIEWER=1, API :52416)만, 컨테이너 설정(docker-compose.yml 의 이미지 등·
# nginx.conf)이 바뀌었을 때만 다시 올린다. 바뀌었는지는 컨테이너의 omk.src 라벨(올릴 때 두 파일의 cksum — viewer_compose)과
# 지금 파일을 견줘 가린다 — 같으면 아무것도 하지 않는다. 'compose up -d' 만으로는 안 된다: nginx.conf 는 파일 하나를 bind
# mount 해서 내용이 바뀌어도 compose 의 config-hash 가 그대로라 다시 만들지 않고, 떠 있는 컨테이너는 옛 파일을 본다 — 라벨
# 값이 바뀌어야 compose 가 다시 만든다.
#   - 손으로 띄운 뷰어(운영 — ARTIFACT_VIEWER_ENABLED=true 만)는 판정 키가 없어 docker 를 부르지도 않는다. 키가 있어도
#     컨테이너가 omk 의 compose 프로젝트($VIEWER_PROJECT)가 아니면 손대지 않는다.
#   - 다시 올리기 전에 새 설정을 새 이미지에서 nginx -t 로 확인한다(이미지도 이때 받는다) — 통과하지 못하면 떠 있는
#     컨테이너를 그대로 둔다. 실패는 다른 선택 기능처럼 경고만 하고 갱신을 계속한다.
viewer_container_refresh() { # $1=llm dir
    local ldir="$1" envf="$1/.env" labels project cur src data image out
    [[ "$(dotenv_get "$envf" OMK_ARTIFACT_VIEWER)" == "1" ]] || return 0
    [[ "$(llm_api_port "$ldir")" == "$VIEWER_API_PORT" ]] || return 0
    has docker && docker info >/dev/null 2>&1 || { log_warn "docker 를 쓸 수 없어 artifact-viewer 컨테이너 설정을 확인하지 못했습니다"; return 0; }
    labels="$(docker container inspect -f '{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "omk.src"}}' "$VIEWER_CONTAINER" 2>/dev/null)" \
        || { log_warn "artifact-viewer 컨테이너($VIEWER_CONTAINER)가 없어 설정을 확인하지 못했습니다 — 다시 띄우려면 'omk env install' 을 다시 실행하세요"; return 0; }
    project="${labels%%|*}"; cur="${labels#*|}"
    if [[ "$project" != "$VIEWER_PROJECT" ]]; then
        log_warn "컨테이너 $VIEWER_CONTAINER 는 omk 가 띄운 것이 아닙니다(compose 프로젝트 '${project:-없음}') — 설정을 바꾸지 않습니다"
        return 0
    fi
    src="$(viewer_src_hash "$ldir")"
    [[ "$cur" != "$src" ]] || return 0
    data="$(viewer_data_dir "$ldir")" || { log_warn "artifact-viewer 데이터 경로를 읽지 못해 컨테이너 설정을 반영하지 않았습니다 ($envf)"; return 0; }
    image="$(viewer_compose "$ldir" "$data" config --images 2>/dev/null | sed -n 1p)" || image=""
    [[ -n "$image" ]] || { log_warn "artifact-viewer compose 의 이미지를 읽지 못해 컨테이너 설정을 반영하지 않았습니다"; return 0; }
    if ! out="$(viewer_nginx_check "$ldir" "$image")"; then
        log_warn "artifact-viewer 의 새 설정이 $image 에서 nginx -t 를 통과하지 못해 떠 있는 컨테이너를 그대로 둡니다: $(printf '%s' "$out" | tail -2 | tr '\n' ' ')"
        return 0
    fi
    if ! viewer_compose "$ldir" "$data" up -d >/dev/null; then
        log_warn "artifact-viewer 컨테이너를 다시 올리지 못했습니다 — 확인: cd '$ldir' && docker compose -p $VIEWER_PROJECT -f infra/artifact-viewer/docker-compose.yml ps"
        return 0
    fi
    log_ok "artifact-viewer 컨테이너 설정 반영 (docker-compose.yml·nginx.conf 가 바뀜 — $image)"
}

# ── Discord 봇 (선택) ────────────────────────────────────────────────────────
# 앱 API 키(discord 스코프)는 앱이 떠야 발급할 수 있어 summary 가 할 일로 안내한다 — 키가 없으면 봇은
# exit 78 로 스스로 내려가고 PM2 가 재시작하지 않는다(ecosystem stop_exit_codes).
discord_ensure() { # $1=llm dir $2=env $3=token(선택)
    local ldir="$1" envf="$1/.env" name
    [[ -z "${3:-}" ]] || dotenv_set "$envf" DISCORD_BOT_TOKEN "$3"
    [[ -n "$(dotenv_get "$envf" DISCORD_BOT_TOKEN)" ]] || return 0
    name="openmake-discord$(env_suffix "$2")"
    log_step "Discord 봇"
    ( cd "$ldir" && npm run build:discord-bot >/dev/null ) || { log_warn "Discord 봇 빌드 실패 — 건너뜁니다"; return 0; }
    ( cd "$ldir" && pm2 start ecosystem.config.js --only "$name" --update-env >/dev/null ) || log_warn "PM2 $name 등록 실패"
    log_ok "PM2 $name"
}

# ── 공통 단계 — 웹 검색 · 런타임 이미지 · 게이트웨이(+기본 모델) ────────────────
# 환경 설치('omk env install')와 로컬 개발('omk dev setup')이 같은 함수를 쓴다 — 한쪽에만 단계를 더해 다른 쪽이
# 빠지는 일을 막는다(로컬 개발에 게이트웨이·기본 모델이 없어 설치 직후 채팅이 되지 않았다). .env 만 고치고
# 앱 재시작은 부른 쪽이 한다. 끄는 표시(OMK_SEARXNG · OMK_RUNTIME_IMAGES · OMK_LITELLM =off)는 부르기 전에 .env 에 적는다.
# 업스트림을 주지 않았고 이 인스턴스에 기억된 업스트림도 없으면 기본 모델(llama.cpp)을 게이트웨이 뒤에 둔다.
# 나중에 --llm-base-url/--qwen-vllm-base 로 다시 설치하거나 litellm.env 를 채우면 그쪽을 따른다.
stack_ensure() { # $1=llm dir $2=인스턴스 $3=SearXNG 설정 디렉터리 $4=소유 디렉터리 $5=기본 모델 끔(1|0) $6=LLM 주소 그대로(1|0)
                 # [$7=QWEN base $8=BGE base $9=vLLM key $10=업스트림 base $11=업스트림 key $12=업스트림 model]
    local ldir="$1" env="$2" no_default_model="${5:-0}" keep_llm="${6:-0}"
    local qwen_base="${7:-}" bge_base="${8:-}" vllm_key="${9:-}" up_base="${10:-}" up_key="${11:-}" up_model="${12:-}" lenv_prev
    searxng_ensure "$ldir" "$env" "$3" "$4"
    # 런타임 이미지 — 에이전트 작업·아티팩트 내보내기·외부 MCP 격리의 전제.
    runtime_images_ensure "$ldir" "$env"
    ops_sandbox_guard "$ldir"
    # LiteLLM 게이트웨이 — 앱의 LLM_BASE_URL·LLM_API_KEY 를 채운다.
    LITELLM_CHANGED=0
    if [[ "$keep_llm" -eq 1 ]]; then
        log_info "LLM_BASE_URL 이 직접 지정돼 있습니다 ($(dotenv_get "$ldir/.env" LLM_BASE_URL)) — 그대로 씁니다"; return 0
    fi
    lenv_prev="$(litellm_dir "$env")/litellm.env"
    if [[ "$(dotenv_get "$ldir/.env" OMK_LITELLM)" != "off" && "$no_default_model" -eq 0 && -z "$up_base$qwen_base" \
          && -z "$(dotenv_get "$lenv_prev" QWEN_VLLM_API_BASE)" ]] \
       && { [[ -z "$(dotenv_get "$lenv_prev" OMK_UPSTREAM_MODEL)" ]] || [[ "$(dotenv_get "$lenv_prev" OMK_UPSTREAM_API_BASE)" == "$(default_model_base)" ]]; }; then
        if default_model_ensure; then
            up_base="$DEFAULT_MODEL_BASE"; up_key="none"; up_model="$OMK_DEFAULT_MODEL_NAME"
            dotenv_set "$ldir/.env" LLM_DEFAULT_MODEL "$up_model"
            # CPU·Metal 의 작은 모델은 앱의 큰 프롬프트(수천 토큰)를 읽는 데만 10~20초가 든다 — 기본 fast-fail(5초+보정)에 걸려
            # "LLM 호출 실패"가 된다. 값이 없을 때만 넉넉히 둔다(.env.example 도 단일 모델 운영에 30초 이상을 권장).
            dotenv_ensure "$ldir/.env" LLM_FAST_FAIL_TIMEOUT_MS 60000
            dotenv_ensure "$ldir/.env" LLM_FAST_FAIL_PREFILL_MS_PER_1K_TOKENS 4000
        else log_warn "기본 모델을 준비하지 못했습니다 — 업스트림을 직접 지정하세요 (--llm-base-url … --llm-model …)"; fi
    fi
    litellm_ensure "$ldir" "$env" "$qwen_base" "$bge_base" "$vllm_key" "$up_base" "$up_key" "$up_model"
}

cmd_env_install() {
    local env="$1"; shift
    local ref="" bench_ref="" public_url="" no_bench=1 no_proxy=0 no_searxng=0 no_images=0 no_litellm=0 no_default_model=0 qwen_base="" bge_base="" vllm_key="" up_base="" up_key="" up_model="" auto="" llm_args=() expose_args=()
    local ops=0 dgx_host="" https_host="" viewer=0 discord_token="" gate=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --ref)          ref="${2:-}"; shift ;;
            # bench 는 add-on 이다 — 기본 설치에 넣지 않고 고를 때만 붙인다. --no-bench 는 예전 호출용(기본과 같다).
            --bench)        no_bench=0 ;;
            --bench-ref)    bench_ref="${2:-}"; no_bench=0; shift ;;
            --public-url)   public_url="${2:-}"; shift ;;
            --no-bench)     no_bench=1 ;;
            --no-proxy)     no_proxy=1 ;;
            --no-searxng)   no_searxng=1 ;;
            --no-runtime-images) no_images=1 ;;
            --no-litellm)   no_litellm=1 ;;
            --no-default-model) no_default_model=1 ;;
            --tailscale)    expose_args+=(--tailscale) ;;          # 설치 끝에 'omk env expose' — reset 후 재설치해도 다른 기기에서 보인다
            --host)         expose_args+=(--host "${2:-}"); shift ;;
            --qwen-vllm-base) qwen_base="${2:-}"; shift ;;
            --bge-vllm-base)  bge_base="${2:-}"; shift ;;
            --vllm-api-key)   vllm_key="${2:-}"; shift ;;
            --autoupdate)   auto=1 ;;
            --no-autoupdate) auto=0 ;;
            --release-gate) gate=1 ;;
            --ops-profile)  ops=1 ;;
            --dgx-host)     dgx_host="${2:-}"; shift ;;
            --https-host)   https_host="${2:-}"; shift ;;
            --artifact-viewer) viewer=1 ;;
            --discord-token) discord_token="${2:-}"; shift ;;
            # 게이트웨이 뒤에 둘 업스트림(OpenAI 호환 — Ollama·vLLM·외부 API). install.sh 에도 넘겨 LLM_DEFAULT_MODEL 을 맞춘다.
            --llm-base-url) up_base="${2:-}"; llm_args+=("$1" "${2:-}"); shift ;;
            --llm-api-key)  up_key="${2:-}";  llm_args+=("$1" "${2:-}"); shift ;;
            --llm-model)    up_model="${2:-}"; llm_args+=("$1" "${2:-}"); shift ;;
            -y|--yes)       ASSUME_YES=1 ;;
            *) usage_die "알 수 없는 옵션: $1" ;;
        esac; shift
    done
    local ref_default=0; [[ -n "$ref" ]] || ref_default=1
    ref="${ref:-$(env_default_ref "$env")}"
    local track="" ; if [[ "$ref" == "release" ]]; then
        track="release"; ref="$(latest_release_tag "$OMK_REPO_URL")"; [[ -n "$ref" ]] || die "릴리스 태그(vX.Y.Z)를 찾을 수 없습니다: $OMK_REPO_URL — --ref main 으로 설치하세요"
        bench_ref="${bench_ref:-main}"   # openmake_bench 는 릴리스 태그가 없다
    fi
    [[ "$ref" != "dev" ]] || bench_ref="${bench_ref:-main}"   # openmake_bench 는 브랜치 dev 도 없다
    bench_ref="${bench_ref:-$ref}"
    [[ -z "$dgx_host" || "$dgx_host" =~ ^[A-Za-z0-9._-]+$ ]] || usage_die "--dgx-host 형식이 올바르지 않습니다: $dgx_host"
    # curl|bash 부트스트랩은 아직 클론이 없어 감지 라이브러리가 없다 — 그때는 클론 뒤 dgx_preflight 가 같은 검사를 한다.
    [[ -z "$dgx_host" || -z "$OMK_DGX_MODEL" ]] || ! declare -F dgx_model_check >/dev/null || dgx_model_check "$OMK_DGX_MODEL" >/dev/null || usage_die "OMK_DGX_MODEL $(dgx_model_check "$OMK_DGX_MODEL")"
    [[ -n "$dgx_host" || -z "$OMK_DGX_MODEL" ]] || log_warn "OMK_DGX_MODEL 은 --dgx-host 와 함께 줄 때만 씁니다 — 이번 실행에서는 무시합니다(기억된 값 그대로)"
    [[ -z "$https_host" || "$https_host" =~ ^[A-Za-z0-9._-]+$ ]] || usage_die "--https-host 형식이 올바르지 않습니다: $https_host"
    if [[ -n "$https_host" && $no_proxy -eq 1 ]]; then usage_die "--https-host 는 프록시가 필요합니다 (--no-proxy 와 함께 쓸 수 없음)"; fi
    # 배포는 수동이다 — staging·online 모두 사람이 `omk env update` 로 올린다. 자동 갱신은 명시적으로
    # 켠 환경만(--autoupdate 또는 `omk env autoupdate <env>`).
    [[ -n "$auto" ]] || auto=0

    local ldir suffix_flag=()
    ldir="$(llm_dir "$env")"
    [[ "$env" == "$OMK_DEFAULT_ENV" ]] || suffix_flag=(--instance "$env")

    log_step "환경 설치: $env  (ref $ref · $(env_dir "$env"))"
    assert_env_owned "$env"
    ensure_git
    # 기본값으로 정해진 브랜치 dev 가 저장소에 없으면(포크 등) clone 의 'Remote branch not found' 만 남는다 — 무엇을 하면
    # 되는지 알려준다. 다른 브랜치로 넘어가지는 않는다(요청한 것과 다른 것을 설치하지 않는다). 이미 클론이 있는 환경은
    # 그 클론을 쓰므로 보지 않고, 원격을 읽지 못한 것(오프라인 등)은 clone 이 알려준다.
    if [[ $ref_default -eq 1 && "$ref" == "dev" && ! -d "$ldir/.git" ]]; then
        local has=0; remote_has_branch "$OMK_REPO_URL" dev || has=$?
        [[ $has -ne 1 ]] || die "브랜치 dev 를 찾을 수 없습니다: $OMK_REPO_URL — 환경 dev 는 브랜치 dev 를 따릅니다. 브랜치 dev 가 없는 저장소는 --ref main 으로 설치하세요"
    fi
    mkdir -p "$(env_dir "$env")" "$(logs_dir "$env")"

    # 1) openmake_llm — 툴체인·.env·DB·마이그레이션·빌드·PM2 전부 install.sh 가 한다.
    clone_or_keep "$OMK_REPO_URL" "$ref" "$ldir" "openmake_llm"
    [[ -z "$track" ]] || [[ "$(git -C "$ldir" rev-parse --abbrev-ref HEAD)" == "release" ]] || release_checkout "$ldir" "$ref"
    dgx_lib_require "$ldir"   # curl|bash 부트스트랩은 방금 만든 클론의 감지 라이브러리를 쓴다
    # .env·litellm.env 를 바꾸기 전에 — 뒤의 install.sh·dgx_apply·게이트웨이 단계가 한쪽만 바꾸고 멈추지 않게.
    [[ -z "$dgx_host" ]] || qwen_base="${qwen_base:-http://$dgx_host:$DGX_CHAT_PORT/v1}"
    dgx_preflight "$ldir" "$env" "$([[ -n "$dgx_host" ]] && echo 1 || echo 0)" "$up_base" "$up_model" "$qwen_base" "$vllm_key"
    restore_env_backup "$ldir" llm
    # 빈 배열 확장은 bash 4.4 미만에서 set -u 에 걸린다 — ${arr[@]+"${arr[@]}"} 관용구로 피한다.
    ( cd "$ldir" && OMK_LOG_DIR="$(logs_dir "$env")" ./install.sh --yes --minimal ${suffix_flag[@]+"${suffix_flag[@]}"} \
        ${public_url:+--public-url "$public_url"} ${llm_args[@]+"${llm_args[@]}"} ) || die "install.sh 실패 ($env)"
    omk_docker_host   # 첫 설치는 install.sh 가 방금 Colima 를 만들었다 — 이제 소켓이 있다
    dotenv_ensure "$ldir/.env" OMK_LOG_DIR "$(logs_dir "$env")"
    [[ -z "$track" ]] || dotenv_set "$ldir/.env" OMK_TRACK release
    [[ $gate -eq 0 ]] || dotenv_set "$ldir/.env" OMK_RELEASE_GATE 1
    load_toolchain "$ldir"
    # 이미 PM2 데몬이 돌던 장비에 다시 설치하면 install.sh 는 pm2 CLI·node 만 고정 판으로 바꾸고 데몬은 옛 판에 남는다
    # (그러면 pm2 jlist 앞에 'out-of-date' 안내가 붙는다). 갱신 경로와 같은 함수로 데몬·부팅 등록까지 맞춘다.
    local nrc=0; node_runtime_sync "$ldir" HEAD || nrc=$?
    [[ $nrc -eq 0 || $nrc -eq $NODE_SYNC_DEFERRED ]] || log_warn "PM2 데몬을 고정 판에 맞추지 못했습니다 — 다음 'omk env update $env' 가 다시 맞춥니다"

    # 1.5~1.7 은 .env 를 고친다 — 어느 단계든 내용이 바뀌었으면 끝에 API 를 한 번 재시작한다(단계별 플래그는 빠뜨리기 쉽다).
    local env_before; env_before="$(cksum < "$ldir/.env")"

    # 1.4) 운영 구성 옵션 — 프로필·DGX·HTTPS·뷰어 표시는 뒤 단계(런타임 이미지·게이트웨이·프록시)가 읽는다.
    OPS_CHANGED=0
    [[ $ops -eq 1 ]] && ops_profile_apply "$ldir" "$env"
    if [[ -n "$dgx_host" ]]; then
        qwen_base="${qwen_base:-http://$dgx_host:$DGX_CHAT_PORT/v1}"; bge_base="${bge_base:-http://$dgx_host:$DGX_EMBED_PORT/v1}"
        dgx_apply "$ldir" "$env" "$dgx_host" "$vllm_key" "${up_base:+$up_model}"
    fi
    [[ -z "$https_host" ]] || dotenv_set "$ldir/.env" OMK_HTTPS_HOST "$https_host"
    [[ $viewer -eq 0 ]] || dotenv_set "$ldir/.env" OMK_ARTIFACT_VIEWER 1

    # 1.5~1.7) 웹 검색 · 런타임 이미지 · 게이트웨이(+기본 모델) — 로컬 개발('omk dev setup')과 같은 함수다.
    # .env 는 install.sh 가 만든 뒤에야 있다. 값이 바뀌면 API 만 다시 띄운다.
    [[ $no_searxng -eq 1 ]] && dotenv_set "$ldir/.env" OMK_SEARXNG off
    [[ $no_images -eq 1 ]] && dotenv_set "$ldir/.env" OMK_RUNTIME_IMAGES off
    [[ $no_litellm -eq 1 ]] && dotenv_set "$ldir/.env" OMK_LITELLM off
    stack_ensure "$ldir" "$env" "$(env_dir "$env")/searxng" "$(env_dir "$env")" "$no_default_model" 0 \
        "$qwen_base" "$bge_base" "$vllm_key" "$up_base" "$up_key" "$up_model"
    [[ "$env_before" == "$(cksum < "$ldir/.env")" && $SEARCH_CHANGED -eq 0 && $RUNTIME_CHANGED -eq 0 && $LITELLM_CHANGED -eq 0 ]] || ( cd "$ldir" && ./openmake_llm.sh restart < /dev/null | cat ) || log_warn "API 재시작 실패 — 'omk env start $env'"

    # 2) openmake_bench (add-on — --bench 로 고를 때만)
    [[ $no_bench -eq 1 ]] || bench_install "$env" "$bench_ref" "$ldir"

    # 2.5) 선택 기능 — 뷰어 주소는 HTTPS 여부에 따라 정해진다(OMK_HTTPS_HOST 는 1.4 에서 기록).
    local env_before_proxy; env_before_proxy="$(cksum < "$ldir/.env")"
    viewer_ensure "$ldir"
    discord_ensure "$ldir" "$env" "$discord_token"

    # 3) 리버스 프록시 (--https-host 면 :443 내부망 HTTPS 블록도)
    [[ $no_proxy -eq 1 ]] || { proxy_render "$env"; proxy_start_or_reload; https_export_root_ca; }
    # 프록시·선택 기능이 .env(CORS·공개 주소·뷰어)를 바꿨으면 API 가 다시 읽게 한다.
    [[ "$env_before_proxy" == "$(cksum < "$ldir/.env")" ]] || ( cd "$ldir" && ./openmake_llm.sh restart < /dev/null | cat ) || log_warn "API 재시작 실패 — 'omk env start $env'"

    # 3.5) 다른 기기에서 보기 — 프록시가 있어야 의미가 있다.
    if [[ ${#expose_args[@]} -gt 0 && $no_proxy -eq 0 ]]; then cmd_env_expose "$env" "${expose_args[@]}" || log_warn "expose 실패 — 'omk env expose $env --tailscale'"; fi

    # 4) 래퍼 + 자동 갱신
    install_wrapper
    [[ $auto -eq 1 ]] && cmd_env_autoupdate "$env"

    env_summary "$env"
}

cmd_env_update_unlocked() {
    local env="$1"; shift; local if_behind=0 no_backup=0 force_unverified=0 redeploy=0 backed_dir="" restart_failed=0
    local a report=0; for a in "$@"; do [[ "$a" != --report ]] || report=1; done
    if [[ $report -eq 1 ]]; then env_update_report "$env" "$@"; return; fi
    # --redeploy: 이미 최신(HEAD·릴리스 태그가 같음)이어도 빌드·배포를 다시 한다 — 지난 갱신이 빌드·마이그레이션에서
    # 실패해 소스만 앞선 환경을 되살릴 때(env_update_report 의 재시도가 붙인다). 주지 않으면 종전 그대로 생략한다.
    while [[ $# -gt 0 ]]; do case "$1" in --no-backup) no_backup=1 ;; --if-behind) if_behind=1 ;; --force-unverified) force_unverified=1 ;; --redeploy) redeploy=1 ;; -y|--yes) ASSUME_YES=1 ;; *) usage_die "알 수 없는 옵션: $1" ;; esac; shift; done
    local ldir bdir; ldir="$(llm_dir "$env")"; bdir="$(bench_dir "$env")"
    [[ -d "$ldir/.git" ]] || die "$ldir 가 없습니다 — 'omk env install $env' 먼저"
    load_toolchain "$ldir"
    local track; track="$(dotenv_get "$ldir/.env" OMK_TRACK)"
    if [[ $if_behind -eq 1 ]]; then
        local need=0
        if [[ "$track" == "release" ]]; then release_behind "$ldir" && need=1; else repo_behind "$ldir" && need=1; fi
        [[ -d "$bdir/.git" ]] && repo_behind "$bdir" && need=1
        [[ $need -eq 1 ]] || { log_info "$env 최신 — 갱신 없음"; return 0; }
    fi
    if [[ "$track" == "release" ]] && release_behind "$ldir"; then release_ff_guard "$ldir" "$RELEASE_TAG"; fi
    # 게이트는 무엇이든 바꾸기 전에 본다 — 거부되면 환경은 지금 버전 그대로 돈다.
    if [[ "$track" == "release" && "$(dotenv_get "$ldir/.env" OMK_RELEASE_GATE)" == "1" ]] && release_behind "$ldir"; then
        release_gate_enforce "$env" "$ldir" "$RELEASE_TAG" "$force_unverified"
    fi
    # DGX 모델 이름 — vLLM 이 서빙하는 이름으로 맞출 값을 정한다(쓰기는 배포 뒤 dgx_update_apply). 맞출 값이 없으면
    # 앱 기본 모델과 게이트웨이 모델 이름이 어긋났을 때 무엇이든 바꾸기 전에 멈춘다(dgx_update_guard).
    dgx_lib_require "$ldir"
    dgx_update_sync "$ldir" "$env"
    # 맞출 값이 정해졌으면 쓰기 단계가 두 파일을 같은 값으로 만든다 — 지금의 어긋남으로 멈추지 않는다.
    [[ -n "$DGX_SYNC_TARGET" ]] || dgx_update_guard "$ldir" "$env"
    # Node 런타임 — 새 소스의 .node-version 에 맞춘 뒤에야 소스를 바꾼다(deploy 의 Node 검사에서 멈추지 않게).
    local nrc=0; node_runtime_sync "$ldir" "$(update_target_ref "$ldir" "$track")" || nrc=$?
    if [[ $nrc -eq $NODE_SYNC_DEFERRED ]]; then
        die "PM2 데몬 교체 뒤 다음 실행이 갱신을 이어갑니다 — 소스는 그대로입니다 ($env)"
    elif [[ $nrc -ne 0 ]]; then
        die "Node 런타임을 맞추지 못해 갱신을 멈춥니다 — 소스는 그대로입니다 ($env)"
    fi
    log_step "환경 갱신: $env"
    restore_lockfiles "$ldir"; [[ -d "$bdir/.git" ]] && restore_lockfiles "$bdir"
    searxng_ensure "$ldir" "$env" "$(env_dir "$env")/searxng" "$(env_dir "$env")"   # 뒤의 update 가 재시작하며 반영
    # llm: fetch → ff-only pull → build → migrate → restart (openmake_llm.sh 가 dirty/ff 검사 포함)
    # 릴리스 track 은 런타임 이미지를 deploy 보다 먼저 새 소스로 빌드한다 — deploy 의 재시작이 auto_spawn MCP 서버를 그 시점의
    # 이미지로 띄우기 때문이다. 그 빌드의 .env 변경·옛 컨테이너는 deploy 의 재시작이 반영하므로 뒤에서 다시 빌드·재시작하지 않는다.
    local images_ready=0
    if [[ "$track" == "release" ]]; then
        if release_behind "$ldir"; then
            [[ -z "$(git -C "$ldir" status --porcelain)" ]] || die "$ldir 에 커밋되지 않은 변경이 있습니다 — 정리한 뒤 다시 실행하세요"
            # 릴리스를 따르는 환경은 실사용 데이터를 갖는다 — 새 버전(마이그레이션)을 올리기 전에 덤프를 떠 둔다.
            if [[ $no_backup -eq 0 ]]; then
                backed_dir="$(env_backup_fixed_dir "$env")" || die "백업 폴더를 쓸 수 없습니다: $(backup_dir "$env")"
                env_backup_pre_update "$env" "$backed_dir" || die "올리기 전 백업 실패 — 고친 뒤 다시 실행하세요 (건너뛰려면 --no-backup)"
            fi
            local rel_before; rel_before="$(git -C "$ldir" rev-parse HEAD 2>/dev/null || true)"
            git -C "$ldir" merge -q --ff-only "$RELEASE_TAG" || die "릴리스 $RELEASE_TAG 로 fast-forward 할 수 없습니다 ($ldir)"
            log_ok "릴리스 $RELEASE_TAG 로 갱신"
            if [[ -n "$rel_before" ]] && lockfile_changed "$ldir" "$rel_before" HEAD; then deps_install "$ldir"; fi
            runtime_images_ensure "$ldir" "$env"; images_ready=1
            ( cd "$ldir" && ./openmake_llm.sh deploy --yes < /dev/null | cat ) || die "openmake_llm.sh deploy 실패 ($env)"
        elif [[ $redeploy -eq 1 ]]; then
            log_info "$env 는 최신 릴리스(${RELEASE_TAG:-?})지만 지난 배포가 실패해 다시 배포합니다"
            runtime_images_ensure "$ldir" "$env"; images_ready=1
            ( cd "$ldir" && ./openmake_llm.sh deploy --yes < /dev/null | cat ) || die "openmake_llm.sh deploy 실패 ($env)"
        else log_info "$env 는 최신 릴리스입니다 (${RELEASE_TAG:-?})"; fi
    else
        local force=(); [[ $redeploy -eq 0 ]] || force=(--force)
        ( cd "$ldir" && ./openmake_llm.sh update --yes ${force[@]+"${force[@]}"} < /dev/null | cat ) || die "openmake_llm.sh update 실패 ($env)"
    fi
    # 아티팩트 뷰어 — 방금 뜬 백엔드의 bootstrap.js 와 고정 라이브러리로 vendor 를 맞춘다(배포가 없었어도 확인, 맞으면 그대로).
    viewer_vendor_refresh "$ldir"
    # omk 로 설치한 뷰어는 컨테이너 설정(docker-compose.yml·nginx.conf)이 바뀌었을 때만 다시 올린다.
    viewer_container_refresh "$ldir"
    # 운영 프로필로 설치한 환경은 새 버전 프로필에 추가된 키를 덧붙인다(있는 값은 그대로).
    OPS_CHANGED=0
    [[ "$(dotenv_get "$ldir/.env" OMK_OPS_PROFILE)" != "1" ]] || ops_profile_apply "$ldir" "$env"
    # 새로 받은 Dockerfile 로 빌드한다(안 바뀌었으면 캐시로 수 초). .env 가 바뀌었거나 옛 이미지로 떠 있는 MCP 서버가
    # 있을 때만 한 번 더 재시작. 릴리스 track 이 deploy 전에 이미 빌드했으면 건너뛴다(위 deploy 가 재시작했다).
    if [[ $images_ready -eq 1 ]]; then RUNTIME_CHANGED=0; else runtime_images_ensure "$ldir" "$env"; fi
    ops_sandbox_guard "$ldir"
    # 이미 게이트웨이가 있는 환경만 갱신한다(새 config 복사 + 재기동, litellm.env 는 있는 값은 그대로 두고 없는 기본 키만
    # 채운다 — DEFAULT_MAX_RETRIES=0 등) — update 가 기존 환경의
    # LLM_BASE_URL 을 가로채지 않게. 새로 붙이려면 'omk env install <env>' 를 다시 실행한다(멱등).
    dgx_update_apply "$ldir" "$env"
    LITELLM_CHANGED=0; [[ ! -d "$(litellm_dir "$env")" ]] || litellm_ensure "$ldir" "$env"
    [[ $RUNTIME_CHANGED -eq 0 && $LITELLM_CHANGED -eq 0 && $OPS_CHANGED -eq 0 && $DGX_SYNC_CHANGED -eq 0 ]] || ( cd "$ldir" && ./openmake_llm.sh restart < /dev/null | cat ) || { restart_failed=1; log_warn "API 재시작 실패 — 'omk env start $env'"; }
    if [[ $redeploy -eq 1 ]]; then bench_update "$env" --force; else bench_update "$env"; fi
    [[ -f "$(proxy_dir)/caddy.d/$env.caddy" ]] && { proxy_render "$env"; proxy_start_or_reload; https_export_root_ca; }
    # 이번에 백업을 뜨고 올린 때에만 — 재시작이 실패했으면 옛 프로세스가 답할 수 있어 지우지 않는다
    if [[ -n "$backed_dir" && $restart_failed -eq 0 ]]; then env_backup_prune "$env" "$backed_dir"; fi
    log_ok "$env 갱신 완료"
}

cmd_env_reset() {
    local env="$1"; shift; local keep_data=0 keep_env=0 reinstall=0 purge_images=0
    while [[ $# -gt 0 ]]; do
        case "$1" in --purge-images) purge_images=1 ;; --keep-data) keep_data=1 ;; --keep-env) keep_env=1 ;; --reinstall) reinstall=1 ;; -y|--yes) ASSUME_YES=1 ;; *) usage_die "알 수 없는 옵션: $1" ;; esac; shift
    done
    local edir ldir bdir ref="" bref=""
    edir="$(env_dir "$env")"; ldir="$(llm_dir "$env")"; bdir="$(bench_dir "$env")"
    # 데이터만 남기고 .env 를 버리면 쓸 수 없다 — 볼륨은 옛 POSTGRES_PASSWORD 로, DB 안의 암호화된 값은
    # 옛 TOKEN_ENCRYPTION_KEY 로 묶여 있다. 그래서 --keep-data 는 .env 보존을 함의한다.
    if [[ $keep_data -eq 1 && $keep_env -eq 0 ]]; then keep_env=1; log_info "--keep-data → .env 도 함께 보존합니다 (DB 비밀번호·암호화 키가 데이터와 짝)"; fi
    log_step "환경 리셋: $env"
    load_toolchain "$ldir"; assert_env_owned "$env"
    echo "  PM2      $(pm2_names "$env")"
    echo "  docker   $(docker_containers "$env")  볼륨: $(docker_volumes "$env")$([[ $keep_data -eq 1 ]] && printf ' (유지)')"
    echo "  디렉터리 $edir"
    confirm "위 항목을 전부 지웁니다. 계속할까요?" || { log_info "취소"; return 0; }

    # 재설치용 정보는 지우기 전에 확보
    [[ -d "$ldir/.git" ]] && ref="$(git -C "$ldir" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
    [[ -d "$bdir/.git" ]] && bref="$(git -C "$bdir" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
    local bk=""
    if [[ $keep_env -eq 1 ]]; then
        bk="$OMK_ROOT/.backup/$env-$(date +%Y%m%d-%H%M%S)"; mkdir -p "$bk"
        [[ -f "$ldir/.env" ]] && cp "$ldir/.env" "$bk/llm.env"
        [[ -f "$bdir/.env" ]] && cp "$bdir/.env" "$bk/bench.env"
        log_ok ".env 백업 → $bk"
    fi

    load_toolchain "$ldir"
    if has pm2; then
        local n; for n in $(pm2_names "$env"); do
            pm2 describe "$n" >/dev/null 2>&1 && { pm2 delete "$n" >/dev/null 2>&1 && log_ok "PM2 $n 삭제" || log_warn "PM2 $n 삭제 실패"; }
        done
        # pm2 save 는 호스트 전체의 부팅 복구 목록(~/.pm2/dump.pm2)을 통째로 다시 쓴다 — 이 환경과
        # 무관한 저장 항목까지 바뀐다. 그래서 지운 앱이 그 목록에 들어 있을 때만(안 지우면 재부팅 때
        # 되살아난다) 다시 저장하고, 아니면 건드리지 않는다.
        if pm2_dump_has_any "$(pm2_names "$env")"; then
            pm2 save --force >/dev/null 2>&1 && log_info "PM2 부팅 복구 목록 갱신 (지운 앱이 저장돼 있었음)" || true
        fi
    fi
    if has docker; then
        local c v
        for c in $(docker_containers "$env"); do docker rm -f "$c" >/dev/null 2>&1 && log_ok "컨테이너 $c 제거" || true; done
        if [[ $keep_data -eq 0 ]]; then
            for v in $(docker_volumes "$env"); do docker volume rm "$v" >/dev/null 2>&1 && log_ok "볼륨 $v 삭제" || true; done
        fi
        # 런타임 이미지(약 7GB)는 기본으로 남긴다 — 구형 docker 빌더는 이미지를 지우면 캐시도 사라져 재설치마다 수 분이 든다.
        [[ $purge_images -eq 0 ]] || runtime_images_remove "$env"
    fi
    proxy_remove "$env"
    [[ -d "$edir" ]] && { rm -rf "$edir"; log_ok "삭제: $edir"; }
    log_ok "$env 리셋 완료"

    if [[ $reinstall -eq 1 ]]; then
        OMK_RESTORE_ENV_FROM="$bk" cmd_env_install "$env" ${ref:+--ref "$ref"} ${bref:+--bench-ref "$bref"} --yes
    elif [[ -n "$bk" ]]; then
        log_info "보존한 .env 로 다시 설치하려면: OMK_RESTORE_ENV_FROM=\"$bk\" omk env install $env"
    fi
}

pm2_status_of() { # $1=name → online|stopped|errored|-(없음)
    has pm2 || { printf -- '-'; return 0; }
    pm2 jlist 2>/dev/null | node -e '
        const n=process.argv[1]; let l=[]; try{l=(s=>JSON.parse(s.slice(Math.max(0,s.search(/^\[/m)))))(require("fs").readFileSync(0,"utf8"))}catch{}
        const p=l.find(x=>x.name===n); process.stdout.write(p?p.pm2_env.status:"-")' "$1" 2>/dev/null || printf -- '-'
}
env_summary() { # $1=env
    local env="$1" ldir bdir api web pport bport
    ldir="$(llm_dir "$env")"; bdir="$(bench_dir "$env")"
    api="$(llm_api_port "$ldir")"; web="$(llm_web_port "$ldir")"
    pport="$(dotenv_get "$ldir/.env" OMK_PROXY_PORT)"; bport="$(dotenv_get "$bdir/.env" OMKB_PORT)"
    printf "\n%s══════════════════════════════════════════════════════%s\n" "$C_OK" "$C_RESET"
    printf "%s  환경 %s 준비 완료%s\n" "$C_OK" "$env" "$C_RESET"
    printf "%s══════════════════════════════════════════════════════%s\n\n" "$C_OK" "$C_RESET"
    echo "  llm       $ldir  ($(git -C "$ldir" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?') @ $(git -C "$ldir" rev-parse --short HEAD 2>/dev/null || echo '?'))"
    echo "            web http://localhost:$web   api http://localhost:$api"
    [[ -d "$bdir" ]] && echo "  bench     $bdir  → http://localhost:${bport:-?}"
    if [[ -n "$pport" ]]; then
        if [[ "$env" == staging ]]; then
            echo "  proxy     http://localhost:$pport  (staging: Tailscale 호스트명:$pport 로 직접 접속)"
        else
            echo "  proxy     http://localhost:$pport  (외부 공개는 터널/DNS 를 이 포트로: scripts/cloudflared/config.yml.example)"
        fi
    fi
    local eh; for eh in $(dotenv_get "$ldir/.env" OMK_ENV_HOSTS | tr ',' ' '); do [[ -z "$pport" ]] || echo "  다른 기기  http://$eh:$pport"; done
    [[ -n "$(dotenv_get "$ldir/.env" OMK_APP_URL | grep -E '^https?://' | grep -v localhost || true)" ]] && echo "  공개 주소  $(dotenv_get "$ldir/.env" OMK_APP_URL)"
    [[ -z "$(dotenv_get "$ldir/.env" OMK_HTTPS_HOST)" ]] || echo "  HTTPS     https://$(dotenv_get "$ldir/.env" OMK_HTTPS_HOST)  (루트 인증서: $(https_root_ca_out))"
    echo "  웹 검색   $(search_line "$ldir")"
    [[ -z "$(litellm_line "$env" "$ldir")" ]] || echo "  LiteLLM   $(litellm_line "$env" "$ldir")"
    [[ -z "$DGX_LINE" ]] || echo "  DGX       $DGX_LINE"
    [[ "$(dotenv_get "$ldir/.env" ARTIFACT_VIEWER_ENABLED)" != "true" ]] || echo "  뷰어      $(dotenv_get "$ldir/.env" ARTIFACT_VIEWER_ORIGIN)"
    if [[ -n "$(default_model_base)" && "$(dotenv_get "$(litellm_dir "$env")/litellm.env" OMK_UPSTREAM_API_BASE)" == "$(default_model_base)" ]]; then
        echo "  모델      $(dotenv_get "$(litellm_dir "$env")/litellm.env" OMK_UPSTREAM_MODEL) (호스트 기본 모델 · llama.cpp) — 배선 확인·가벼운 대화용. 더 큰 모델: --llm-base-url … --llm-model … 로 재설치"
    fi
    echo ""
    if [[ -n "$(dotenv_get "$ldir/.env" OMK_LITELLM_PORT)" && -z "$(dotenv_get "$(litellm_dir "$env")/litellm.env" QWEN_VLLM_API_BASE)$(dotenv_get "$(litellm_dir "$env")/litellm.env" OMK_UPSTREAM_MODEL)" ]]; then
        printf "  %s[할 일]%s 로컬 모델 업스트림이 비어 있습니다 — $(litellm_dir "$env")/litellm.env 의\n" "$C_WARN" "$C_RESET"
        echo "         QWEN_VLLM_API_BASE / BGE_VLLM_API_BASE / VLLM_API_KEY 를 넣고 'omk env start $env' (또는 --llm-base-url … --llm-model … 로 재설치)"
    fi
    if [[ -d "$bdir" && -z "$(dotenv_get "$bdir/.env" OMK_API_KEY)" ]]; then
        printf "  %s[할 일]%s bench 가 llm 모델을 부르려면 API 키가 필요합니다 (자동 발급 불가):\n" "$C_WARN" "$C_RESET"
        echo "         llm 웹 → 설정 → API 키 → chat 스코프 키 발급 → $bdir/.env 의 OMK_API_KEY 에 넣고 'omk env start $env'"
    fi
    if [[ -n "$(dotenv_get "$ldir/.env" DISCORD_BOT_TOKEN)" && -z "$(dotenv_get "$ldir/.env" DISCORD_BOT_API_KEY)" ]]; then
        printf "  %s[할 일]%s Discord 봇: llm 웹 → 설정 → API 키 → discord 스코프 키 발급 → $ldir/.env 의\n" "$C_WARN" "$C_RESET"
        echo "         DISCORD_BOT_API_KEY 에 넣고 'pm2 restart openmake-discord$(env_suffix "$env") --update-env'"
    fi
    if [[ "$(dotenv_get "$ldir/.env" LLM_BASE_URL)" == "http://localhost:4000" ]]; then
        printf "  %s[할 일]%s LLM 엔드포인트가 자리표시자입니다 — $ldir/.env 의 LLM_BASE_URL / LLM_API_KEY / LLM_DEFAULT_MODEL\n" "$C_WARN" "$C_RESET"
    fi
    echo "  명령      omk env status|update|start|stop|logs|reset $env"
    echo ""
}
cmd_env_status() {
    local env="$1" ldir bdir edir n s
    edir="$(env_dir "$env")"; ldir="$(llm_dir "$env")"; bdir="$(bench_dir "$env")"
    [[ -d "$edir" ]] || { log_info "$env: 설치되지 않음 ($edir)"; return 0; }
    load_toolchain "$ldir"
    echo "환경 $env  ($edir)"
    for d in "$ldir" "$bdir"; do
        [[ -d "$d/.git" ]] && echo "  $(basename "$d")  $(git -C "$d" rev-parse --abbrev-ref HEAD 2>/dev/null) @ $(git -C "$d" rev-parse --short HEAD 2>/dev/null)  $(git -C "$d" log -1 --format='%cs %s' 2>/dev/null | cut -c1-70)"
    done
    echo "  포트  api $(llm_api_port "$ldir")  web $(llm_web_port "$ldir")  pg $(dotenv_get "$ldir/.env" POSTGRES_PORT)  redis $(dotenv_get "$ldir/.env" REDIS_PORT)  bench $(dotenv_get "$bdir/.env" OMKB_PORT)  proxy $(dotenv_get "$ldir/.env" OMK_PROXY_PORT)"
    printf "  PM2   "; for n in $(pm2_names "$env") "$OMK_PROXY_APP"; do s="$(pm2_status_of "$n")"; [[ "$s" == "-" ]] || printf '%s=%s  ' "$n" "$s"; done; echo ""
    if has docker; then printf "  docker "; docker ps --format '{{.Names}}={{.Status}}' 2>/dev/null | grep -E "^($(docker_containers "$env" | tr ' ' '|'))=" | tr '\n' ' ' || true; echo ""; fi
    printf "  health "
    curl -fsS --max-time 3 "http://localhost:$(llm_api_port "$ldir")/health" >/dev/null 2>&1 && printf 'llm=OK ' || printf 'llm=FAIL '
    [[ -d "$bdir" ]] && { curl -fsS --max-time 3 "http://localhost:$(dotenv_get "$bdir/.env" OMKB_PORT)/api/health" >/dev/null 2>&1 && printf 'bench=OK ' || printf 'bench=FAIL '; }
    echo ""
    echo "  검색  $(search_line "$ldir")"
}
cmd_env_start() {
    local env="$1" ldir bdir; ldir="$(llm_dir "$env")"; bdir="$(bench_dir "$env")"
    load_toolchain "$ldir"
    # openmake_llm.sh start 는 tty 면 로그를 계속 스트리밍한다 — 파이프로 끊는다.
    ( cd "$ldir" && ./openmake_llm.sh start < /dev/null | cat ) || die "llm 기동 실패"
    litellm_rerender "$env" "$ldir"
    litellm_pm2_start "$env" || true
    [[ -d "$bdir" ]] && bench_pm2_start "$bdir" "$env"
    [[ -f "$(proxy_dir)/caddy.d/$env.caddy" ]] && proxy_start_or_reload
    return 0
}
cmd_env_stop() {
    local env="$1" ldir n; ldir="$(llm_dir "$env")"
    load_toolchain "$ldir"; require_pm2
    for n in "$(bench_pm2_name "$env")" "$(litellm_pm2_name "$env")"; do
        pm2 describe "$n" >/dev/null 2>&1 && pm2 stop "$n" >/dev/null && log_ok "PM2 $n 정지" || true
    done
    ( cd "$ldir" && ./openmake_llm.sh stop < /dev/null | cat ) || die "llm 정지 실패"
}
cmd_env_logs() {
    local env="$1"; load_toolchain "$(llm_dir "$env")"; require_pm2
    # pm2 logs 는 /regex/ 로 여러 앱을 한 번에 본다.
    pm2 logs "/^($(pm2_names "$env" | tr ' ' '|'))$/" --lines 50
}
cmd_env_expose() { # env [--tailscale] [--host H]… — 다른 기기에서 프록시 포트로 접속할 호스트를 허용한다
    local env="$1"; shift; local ldir hosts add="" use_ts=0 pport h
    ldir="$(llm_dir "$env")"; [[ -f "$ldir/.env" ]] || die "$ldir/.env 없음 — 'omk env install $env' 먼저"
    while [[ $# -gt 0 ]]; do
        case "$1" in --tailscale) use_ts=1 ;; --host) add="$(csv_union "$add" "${2:-}")"; shift ;; *) usage_die "알 수 없는 옵션: $1" ;; esac; shift
    done
    load_toolchain "$ldir"
    hosts="$(dotenv_get "$ldir/.env" OMK_ENV_HOSTS)"
    if [[ $use_ts -eq 1 ]]; then local ts; ts="$(tailscale_hosts)"; [[ -n "$ts" ]] || die "tailscale 주소를 읽을 수 없습니다"; hosts="$(csv_union "$hosts" "$ts")"; fi
    hosts="$(csv_union "$hosts" "$add")"
    [[ -n "$hosts" ]] || usage_die "omk env expose <env> --tailscale | --host <이름>"
    dotenv_set "$ldir/.env" OMK_ENV_HOSTS "$hosts"
    env_apply_origins "$ldir"
    [[ $ORIGINS_CHANGED -eq 0 ]] || ( cd "$ldir" && ./openmake_llm.sh restart < /dev/null | cat ) || log_warn "API 재시작 실패 — 'omk env start $env'"
    pport="$(dotenv_get "$ldir/.env" OMK_PROXY_PORT)"
    for h in $(printf '%s' "$hosts" | tr ',' ' '); do log_info "다른 기기에서:  http://$h:$pport"; done
}
cmd_env() {
    local sub="${1:-}" env="${2:-}"
    [[ -n "$sub" && -n "$env" ]] || usage_die "omk env <install|update|smoke|verify|reset|status|start|stop|logs|autoupdate> <env>"
    validate_env "$env"; shift 2
    case "$sub" in update|verify|approve|pipeline|hold|validate) pipeline_helpers_require "$env" ;; esac
    case "$sub" in
        install)    cmd_env_install "$env" "$@" ;;
        update)     cmd_env_update "$env" "$@" ;;
        verify)     cmd_env_verify "$env" "$@" ;;
        approve)    cmd_env_approve "$env" "$@" ;;
        pipeline)   cmd_env_pipeline "$env" "$@" ;;
        hold)       cmd_env_hold "$env" "$@" ;;
        validate)   cmd_env_validate "$env" "$@" ;;
        smoke)      cmd_env_smoke "$env" "$@" ;;
        reset)      cmd_env_reset "$env" "$@" ;;
        status)     cmd_env_status "$env" ;;
        start)      cmd_env_start "$env" ;;
        stop)       cmd_env_stop "$env" ;;
        logs)       cmd_env_logs "$env" ;;
        autoupdate) cmd_env_autoupdate "$env" "$@" ;;
        backup)     cmd_env_backup "$env" "$@" ;;
        expose)     cmd_env_expose "$env" "$@" ;;
        *) usage_die "알 수 없는 env 명령: $sub" ;;
    esac
}

# ==============================================================================
# dev — 로컬 개발: 로컬 장비의 작업 클론에서 앱을 핫 리로드로 띄운다 (앱은 PM2 아님, 포그라운드 concurrently)
# 앱이 기대는 것 — DB·Redis·SearXNG(docker)와 게이트웨이·기본 모델 서버(PM2) — 은 환경 설치와 같은 함수(stack_ensure)로 준비한다.
# ==============================================================================
DEV_LLM=""; DEV_BENCH=""
dev_locate() {
    DEV_LLM="${OMK_DEV_LLM:-}"
    if [[ -z "$DEV_LLM" ]]; then
        local top; top="$(git rev-parse --show-toplevel 2>/dev/null || true)"
        if [[ -n "$top" && -f "$top/openmake_llm.sh" ]]; then DEV_LLM="$top"
        elif [[ -f "$PWD/openmake_llm/openmake_llm.sh" ]]; then DEV_LLM="$PWD/openmake_llm"
        elif [[ -n "$SCRIPT_DIR" && -f "$SCRIPT_DIR/../../openmake_llm.sh" ]]; then DEV_LLM="$( cd "$SCRIPT_DIR/../.." && pwd )"
        fi
    fi
    [[ -n "$DEV_LLM" && -f "$DEV_LLM/openmake_llm.sh" ]] || die "openmake_llm 작업 클론을 찾을 수 없습니다 — 클론 안에서 실행하거나 OMK_DEV_LLM 을 지정하세요."
    case "$DEV_LLM" in "$OMK_ROOT"/*) die "dev 는 ~/.openmake 아래 설치본이 아니라 작업 클론에서 씁니다: $DEV_LLM" ;; esac
    DEV_BENCH="${OMK_DEV_BENCH:-}"
    [[ -n "$DEV_BENCH" ]] || { [[ -f "$DEV_LLM/../openmake_bench/package.json" ]] && DEV_BENCH="$( cd "$DEV_LLM/../openmake_bench" && pwd )"; }
    [[ -z "$DEV_BENCH" || -f "$DEV_BENCH/package.json" ]] || die "OMK_DEV_BENCH 가 openmake_bench 가 아닙니다: $DEV_BENCH"
}
# 백엔드는 CommonJS 라 워크스페이스 패키지(plugin-contracts·shared-types·config·api-client·local-bridge-core)를 dist 로
# 소비한다 — dist 가 없으면 `npm run dev:api`(ts-node)가 모듈·타입을 못 찾는다. 앱 빌드(--skip-build)와는 별개다.
dev_build_packages() {
    log_info "워크스페이스 패키지 빌드 (packages/*/dist)"
    ( cd "$DEV_LLM" && npm run build:packages >/dev/null ) || die "build:packages 실패"
}
# ── dev 를 다른 기기에서 보기 ───────────────────────────────────────────────
# 웹 클라이언트는 채팅 소켓을 "접속한 호스트명:API 포트"로 붙이고(use-chat-socket.ts), 서버는 Origin 이
# CORS_ORIGINS 와 정확히 일치할 때만 받는다(security/cors-policy.ts — REST·WS 공통). 그래서 접속에 쓸
# 호스트마다 웹·API origin 을 CORS_ORIGINS 에 넣어야 하고, Next dev(allowedDevOrigins)와 vite(allowedHosts)도
# 그 호스트를 알아야 한다(모르면 HMR 이 막혀 hydration 이 죽는다). 호스트 목록은 .env 의 OMK_DEV_HOSTS 가 진실.
tailscale_hosts() { # → "짧은이름,FQDN,IPv4" (MagicDNS 기준. OS 호스트명은 쓰지 않는다)
    has tailscale && has node || return 0
    tailscale status --json 2>/dev/null | node -e '
        let j={}; try{j=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{}
        const s=j.Self||{}; const fqdn=String(s.DNSName||"").replace(/\.$/,"");
        const ip=(s.TailscaleIPs||[]).find(x=>/^\d+\.\d+\.\d+\.\d+$/.test(x))||"";
        process.stdout.write([fqdn.split(".")[0],fqdn,ip].filter(Boolean).join(","))' 2>/dev/null || true
}
csv_union() { # $1,$2 = CSV → 순서 유지 합집합
    printf '%s,%s' "$1" "$2" | tr ',' '\n' | awk 'NF && !seen[$0]++' | paste -sd, -
}
dev_apply_hosts() { # $1=llm dir $2=hosts CSV — CORS_ORIGINS 에 로컬 API origin 과 호스트별 웹·API origin 을 더한다(있는 것은 그대로)
    local envf="$1/.env" hosts="$2" api web h add
    api="$(llm_api_port "$1")"; web="$(llm_web_port "$1")"
    # 네이티브 앱(iOS 시뮬레이터 등)은 웹 프록시가 아닌 API 포트에 직접 붙는다 — 호스트 인자와 무관하게 허용한다.
    add="http://localhost:$api,http://127.0.0.1:$api"
    for h in $(printf '%s' "$hosts" | tr ',' ' '); do add="$add,http://$h:$web,http://$h:$api"; done
    dotenv_set "$envf" CORS_ORIGINS "$(csv_union "$(dotenv_get "$envf" CORS_ORIGINS)" "$add")"
    [[ -z "$hosts" ]] || dotenv_set "$envf" OMK_DEV_HOSTS "$hosts"
}
dev_instance() { local v; v="$(dotenv_get "$DEV_LLM/.env" OMK_INSTANCE)"; printf '%s' "${v:-$OMK_LOCAL_INSTANCE}"; }
dev_warn_legacy() { # 예전에 'dev' 로 준비한 작업 클론 — 동작은 하지만 환경 dev 와 이름이 겹친다
    [[ "$(dev_instance)" == "dev" ]] || return 0
    log_warn "이 작업 클론은 옛 인스턴스 이름 'dev' 를 씁니다 — 환경 dev(~/.openmake/dev)와 컨테이너·포트가 겹칩니다."
    log_warn "옮기기: 'omk dev reset'(컨테이너·볼륨 삭제, 이름을 '$OMK_LOCAL_INSTANCE' 로 바꿈) → 'omk dev setup'"
}
dev_compose() { ( cd "$DEV_LLM" && docker compose --env-file .env -f infra/docker-compose.yml "$@" ); }
dev_searxng() { searxng_ensure "$DEV_LLM" "$(dev_instance)" "$DEV_LLM/.openmake/searxng" "$DEV_LLM"; }
# gen-env.mjs 의 기본값은 운영 설치용(NODE_ENV=production)이다. ts-node·next dev 로 도는 로컬 개발에 그대로 두면
# 운영 수준 검사(시크릿·쿠키)가 걸린다. 사용자가 고른 다른 값(test·staging …)은 건드리지 않는다.
dev_env_defaults() { # $1=.env
    [[ "$(dotenv_get "$1" NODE_ENV)" != "production" ]] || dotenv_set "$1" NODE_ENV development
}
# 사용자가 직접 넣은 LLM 주소는 가로채지 않는다. omk 것은 둘뿐이다 — 자리표시자(gen-env 기본값인데 그 포트에 아무것도 없음)와
# omk 가 넣은 게이트웨이 주소.
dev_llm_is_ours() { # $1=.env → 0 이면 omk 가 관리한다
    local url port; url="$(dotenv_get "$1" LLM_BASE_URL)"; port="$(dotenv_get "$1" OMK_LITELLM_PORT)"
    [[ -n "$url" ]] || return 0
    if [[ "$url" == "http://localhost:4000" ]] && ! port_in_use 4000; then return 0; fi
    [[ -n "$port" && "$url" == "http://127.0.0.1:$port" ]]
}
# 재부팅 등으로 내려간 게이트웨이·기본 모델 서버를 다시 띄운다. 'dev setup' 이 준비한 적이 없으면 아무것도 하지 않는다.
dev_llm_up() {
    local inst d lenv n; inst="$(dev_instance)"; d="$(llamacpp_dir)"
    [[ "$inst" == "$OMK_LOCAL_INSTANCE" && -x "$(litellm_dir "$inst")/start_litellm.sh" ]] || return 0
    [[ -n "$(dotenv_get "$DEV_LLM/.env" OMK_LITELLM_PORT)" ]] || return 0
    has pm2 || { log_warn "pm2 가 없어 게이트웨이를 확인하지 못했습니다 — 'omk dev setup'"; return 0; }
    lenv="$(litellm_dir "$inst")/litellm.env"; n="$(litellm_pm2_name "$inst")"
    if [[ -x "$d/start.sh" && -n "$(default_model_base)" && "$(dotenv_get "$lenv" OMK_UPSTREAM_API_BASE)" == "$(default_model_base)" \
          && "$(pm2_status_of "$OMK_LLAMACPP_APP")" != "online" ]]; then
        if pm2 describe "$OMK_LLAMACPP_APP" >/dev/null 2>&1 && [[ "$(pm2_app_cwd "$OMK_LLAMACPP_APP")" != "$d" ]]; then
            log_warn "기본 모델 서버($OMK_LLAMACPP_APP)가 다른 OMK_ROOT 에서 돌고 있습니다 — 건드리지 않습니다"
        else
            pm2 describe "$OMK_LLAMACPP_APP" >/dev/null 2>&1 && pm2 delete "$OMK_LLAMACPP_APP" >/dev/null 2>&1 || true
            pm2 start "$d/start.sh" --name "$OMK_LLAMACPP_APP" --cwd "$d" --interpreter bash --time >/dev/null \
                && log_ok "PM2 $OMK_LLAMACPP_APP (모델을 읽는 동안 첫 응답이 늦을 수 있습니다)" || log_warn "PM2 $OMK_LLAMACPP_APP 기동 실패 — 'omk dev setup'"
        fi
    fi
    [[ "$(pm2_status_of "$n")" == "online" ]] && return 0
    mkdir -p "$(logs_dir "$inst")"
    litellm_pm2_start "$inst" || true
}
cmd_dev_setup() {
    dev_locate; ensure_git
    local no_searxng=0 no_images=0 no_litellm=0 no_default_model=0 up_base="" up_key="" up_model="" keep_llm=0 inst
    local dgx_host="" vllm_key="" qwen_base="" bge_base=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --no-searxng)        no_searxng=1 ;;
            --no-runtime-images) no_images=1 ;;
            --no-litellm)        no_litellm=1 ;;
            --no-default-model)  no_default_model=1 ;;
            # 게이트웨이 뒤에 둘 업스트림(OpenAI 호환 — Ollama·vLLM·외부 API). 'omk env install' 과 같은 뜻이다.
            --llm-base-url)      up_base="${2:-}"; shift ;;
            --llm-api-key)       up_key="${2:-}"; shift ;;
            --llm-model)         up_model="${2:-}"; shift ;;
            # DGX vLLM(채팅·임베딩·음악)을 게이트웨이 업스트림으로 — 'omk env install --dgx-host' 와 같은 뜻이다.
            --dgx-host)          dgx_host="${2:-}"; shift ;;
            --vllm-api-key)      vllm_key="${2:-}"; shift ;;
            *) usage_die "알 수 없는 옵션: $1" ;;
        esac; shift
    done
    if [[ -n "$up_base$up_model" ]] && [[ -z "$up_base" || -z "$up_model" ]]; then usage_die "--llm-base-url 과 --llm-model 은 함께 줍니다"; fi
    [[ -z "$dgx_host" || "$dgx_host" =~ ^[A-Za-z0-9._-]+$ ]] || usage_die "--dgx-host 형식이 올바르지 않습니다: $dgx_host"
    dgx_lib_require "$DEV_LLM"
    [[ -z "$dgx_host" || -z "$OMK_DGX_MODEL" ]] || dgx_model_check "$OMK_DGX_MODEL" >/dev/null || usage_die "OMK_DGX_MODEL $(dgx_model_check "$OMK_DGX_MODEL")"
    [[ -n "$dgx_host" || -z "$OMK_DGX_MODEL" ]] || log_warn "OMK_DGX_MODEL 은 --dgx-host 와 함께 줄 때만 씁니다 — 이번 실행에서는 무시합니다(기억된 값 그대로)"
    log_step "dev 준비: $DEV_LLM"
    # 툴체인·.env(OMK_INSTANCE=local)·의존성·DB·마이그레이션까지. 앱 빌드와 앱의 PM2 기동은 로컬 개발에 필요 없다.
    # 이미 준비된 클론은 .env 의 이름을 그대로 쓴다(install.sh 는 .env 와 다른 --instance 를 거부한다).
    dev_warn_legacy
    # .env·litellm.env 를 바꾸기 전에 DGX 모델·업스트림 모델 충돌을 거른다('omk env install' 과 같다).
    dgx_preflight "$DEV_LLM" "$(dev_instance)" "$([[ -n "$dgx_host" ]] && echo 1 || echo 0)" "$up_base" "$up_model" \
        "${dgx_host:+http://$dgx_host:$DGX_CHAT_PORT/v1}" "$vllm_key"
    ( cd "$DEV_LLM" && ./install.sh --yes --minimal --instance "$(dev_instance)" --skip-build --no-start ) || die "install.sh 실패"
    omk_docker_host   # 첫 설치는 install.sh 가 방금 Colima 를 만들었다 — 이제 소켓이 있다
    load_toolchain "$DEV_LLM"
    dev_env_defaults "$DEV_LLM/.env"
    dev_build_packages
    dev_sync_deps 1   # 설치·빌드 표식 — 다음 'dev up' 이 같은 lock·packages/ 로 다시 설치·빌드하지 않게
    inst="$(dev_instance)"
    [[ $no_searxng -eq 1 ]] && dotenv_set "$DEV_LLM/.env" OMK_SEARXNG off
    if [[ "$inst" != "$OMK_LOCAL_INSTANCE" ]]; then
        # 옛 이름의 작업 클론 — 게이트웨이·작업 공간의 자리($OMK_ROOT/<이름>)와 이미지 태그가 같은 이름의 환경과 겹친다.
        log_warn "인스턴스 이름이 '$inst' 라 게이트웨이·기본 모델·런타임 이미지를 준비하지 않습니다 — 'omk dev reset' 으로 이름을 옮긴 뒤 다시 실행하세요"
        dev_searxng
    else
        # 환경 설치와 같은 단계 — 설치 직후 바로 채팅·에이전트 작업이 된다. 게이트웨이·기본 모델 서버는 PM2 로 뜬다.
        [[ $no_images -eq 1 ]] && dotenv_set "$DEV_LLM/.env" OMK_RUNTIME_IMAGES off
        [[ $no_litellm -eq 1 ]] && dotenv_set "$DEV_LLM/.env" OMK_LITELLM off
        [[ -n "$up_base" ]] || dev_llm_is_ours "$DEV_LLM/.env" || keep_llm=1
        [[ -z "$up_model" ]] || dotenv_set "$DEV_LLM/.env" LLM_DEFAULT_MODEL "$up_model"
        mkdir -p "$(env_dir "$inst")" "$(logs_dir "$inst")"
        if [[ -n "$dgx_host" ]]; then
            # 게이트웨이의 음악 주소(ACESTEP_*)와 앱의 DGX 파생값은 dgx_apply 만 채운다 — 빠뜨리면 음악 생성이 연결 불가 주소로 간다.
            qwen_base="http://$dgx_host:$DGX_CHAT_PORT/v1"; bge_base="http://$dgx_host:$DGX_EMBED_PORT/v1"
            dgx_apply "$DEV_LLM" "$inst" "$dgx_host" "$vllm_key" "${up_base:+$up_model}"
        fi
        stack_ensure "$DEV_LLM" "$inst" "$DEV_LLM/.openmake/searxng" "$DEV_LLM" "$no_default_model" "$keep_llm" \
            "$qwen_base" "$bge_base" "$vllm_key" "$up_base" "$up_key" "$up_model"
    fi
    if [[ -n "$DEV_BENCH" ]]; then
        log_step "bench dev 준비: $DEV_BENCH"
        ( cd "$DEV_BENCH" && npm install --no-audit --no-fund && ( cd web && npm install --no-audit --no-fund ) ) || die "bench 의존성 설치 실패"
        mkdir -p "$DEV_BENCH/data"
        bench_ensure_env "$DEV_BENCH" "$(dev_instance)" "$(llm_api_port "$DEV_LLM")" "$(llm_web_port "$DEV_LLM")" 0 >/dev/null
    fi
    install_wrapper   # 환경을 설치하지 않은 장비에서도 'omk dev …' 가 되도록
    log_ok "dev 준비 완료 — 'omk dev up' 으로 기동"
}
# 로컬 <branch>(기본 dev)를 origin 에 맞춰 fast-forward 만 한다 — reset·rebase·force 는 하지 않는다.
# 이 호스트는 dev 에 직접 커밋하지 않고 feature/* 로만 작업하므로 ff 로 충분하다.
# 반환: 0 = 최신·옮김·건너뛸 이유가 없음(원격을 못 읽음·브랜치 없음), 3 = 옮기지 못함(변경 사항·갈라짐·다른 작업 트리)
dev_sync_branch() { # $1=저장소 $2=브랜치(dev)
    local repo="$1" br="${2:-dev}" old new cur n
    GIT_TERMINAL_PROMPT=0 git -C "$repo" fetch -q origin --prune 2>/dev/null || { log_warn "원격을 읽지 못해 dev 동기화를 건너뜁니다"; return 0; }
    new="$(git -C "$repo" rev-parse --verify -q "refs/remotes/origin/$br" 2>/dev/null)" || { log_warn "origin/$br 가 없어 dev 동기화를 건너뜁니다"; return 0; }
    old="$(git -C "$repo" rev-parse --verify -q "refs/heads/$br" 2>/dev/null)" || { log_info "로컬 $br 브랜치가 없어 동기화하지 않습니다"; return 0; }
    [[ "$old" != "$new" ]] || { log_info "$br 최신 (${old:0:7})"; return 0; }
    git -C "$repo" merge-base --is-ancestor "$old" "$new" 2>/dev/null || { log_warn "로컬 $br 에 원격에 없는 커밋이 있어 건드리지 않았습니다 — 확인 필요"; return 3; }
    n="$(git -C "$repo" rev-list --count "$old..$new" 2>/dev/null || echo "?")"
    cur="$(git -C "$repo" symbolic-ref --quiet --short HEAD 2>/dev/null || true)"
    if [[ "$cur" == "$br" ]]; then
        [[ -z "$(git -C "$repo" status --porcelain --untracked-files=no 2>/dev/null)" ]] || { log_warn "변경 사항이 있어 $br 를 옮기지 않았습니다"; return 3; }
        git -C "$repo" merge -q --ff-only "$new" >/dev/null 2>&1 || { log_warn "$br fast-forward 실패 — 옮기지 않았습니다"; return 3; }
    else
        # 다른 작업 트리에 체크아웃된 브랜치는 git 이 거부한다 — 그대로 둔다.
        GIT_TERMINAL_PROMPT=0 git -C "$repo" fetch -q origin "$br:$br" >/dev/null 2>&1 || { log_warn "$br 가 다른 작업 트리에 체크아웃돼 있어 옮기지 않았습니다"; return 3; }
    fi
    log_ok "$br: ${old:0:7}→${new:0:7} (${n}커밋)"
}
# 마지막으로 설치한 lock·빌드한 packages/ 를 node_modules 안 표식에 남기고, 지금과 다르면 다시 설치·빌드한다.
# 있는 node_modules·dist 만 보고 기동하면 동기화·손으로 한 pull·브랜치 전환으로 바뀐 의존성이 빠진 채 뜬다
# (2026-10-31: 웹 Module not found → 500). 표식은 성공한 뒤에만 쓰므로 실패·중단 뒤 다음 실행이 다시 시도한다.
# node_modules/.package-lock.json(npm 숨은 lock)은 형식이 달라 package-lock.json 과 직접 비교할 수 없다 — 해시를 따로 남긴다.
dev_lock_hash() { git -C "$DEV_LLM" hash-object package-lock.json 2>/dev/null || true; }
dev_packages_hash() { # packages/ 의 커밋 트리 + 커밋 안 한 추적 파일 변경 (dist 같은 무시 파일은 빠진다)
    local t; t="$(git -C "$DEV_LLM" rev-parse -q --verify HEAD:packages 2>/dev/null)" || return 0
    printf '%s %s\n' "$t" "$(git -C "$DEV_LLM" diff --binary HEAD -- packages 2>/dev/null | git hash-object --stdin)"
}
dev_sync_deps() { # $1=1 이면 방금 setup 이 설치·빌드했다 — 표식만 남긴다
    local lmark="$DEV_LLM/node_modules/.omk-installed-lock" pmark="$DEV_LLM/node_modules/.omk-built-packages" cur dirty
    cur="$(dev_lock_hash)"
    if [[ "$1" == 1 ]]; then
        printf '%s\n' "$cur" 2>/dev/null > "$lmark" || true
    elif [[ -n "$cur" && "$cur" != "$(cat "$lmark" 2>/dev/null || true)" ]]; then
        # deps_install 은 npm 이 고친 lock 을 되돌린다 — 개발자가 커밋하지 않은 lock 변경까지 지우지 않게 건너뛴다.
        dirty="$(git -C "$DEV_LLM" status --porcelain --untracked-files=no -- ':(glob)**/package-lock.json' 2>/dev/null | awk '{print $2}' | paste -sd' ' - || true)"
        if [[ -n "$dirty" ]]; then
            log_warn "커밋하지 않은 lock 변경이 있어 자동 설치를 건너뜁니다: $dirty"
            log_warn "  npm 이 고친 설치 부산물이면 'git -C \"$DEV_LLM\" checkout -- $dirty' 뒤 다시 'omk dev up', 의도한 변경이면 커밋한 뒤 'omk dev up'"
        else
            deps_install "$DEV_LLM"
            printf '%s\n' "$(dev_lock_hash)" 2>/dev/null > "$lmark" || true
        fi
    fi
    cur="$(dev_packages_hash)"
    if [[ "$1" != 1 && -n "$cur" && "$cur" != "$(cat "$pmark" 2>/dev/null || true)" ]]; then dev_build_packages; cur="$(dev_packages_hash)"; fi
    [[ -d "$DEV_LLM/packages/shared-types/dist" && -d "$DEV_LLM/packages/plugin-contracts/dist" ]] || { dev_build_packages; cur="$(dev_packages_hash)"; }
    [[ -z "$cur" ]] || printf '%s\n' "$cur" 2>/dev/null > "$pmark" || true
}
cmd_dev_sync() {
    dev_locate
    dev_sync_branch "$DEV_LLM" || exit 1
}
cmd_dev_up() {
    dev_locate; dev_warn_legacy
    local target="all" hosts_arg="" use_ts=0 no_sync=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --tailscale) use_ts=1 ;;
            --no-sync)   no_sync=1 ;;
            --host)      hosts_arg="$(csv_union "$hosts_arg" "${2:-}")"; shift ;;
            -*)          usage_die "알 수 없는 옵션: $1" ;;
            *)           target="$1" ;;
        esac; shift
    done
    [[ $no_sync -eq 1 ]] || dev_sync_branch "$DEV_LLM" || true
    local setup_ran=0
    [[ -f "$DEV_LLM/.env" && -d "$DEV_LLM/node_modules" ]] || { cmd_dev_setup; setup_ran=1; }
    # ~/.openmake 를 지워도 .env·node_modules 는 클론에 남아 setup 을 건너뛴다 — 래퍼는 여기서 되살린다.
    [[ -x "$OMK_ROOT/bin/omk" ]] || install_wrapper
    load_toolchain "$DEV_LLM"
    dev_sync_deps "$setup_ran"
    # 접속 호스트 — 이번에 준 것(--host·--tailscale)을 .env 에 기억된 것과 합친다. 한 번 주면 다음부터는 생략 가능.
    local hosts; hosts="$(dotenv_get "$DEV_LLM/.env" OMK_DEV_HOSTS)"
    [[ $use_ts -eq 1 ]] && { local ts; ts="$(tailscale_hosts)"; [[ -n "$ts" ]] || die "tailscale 주소를 읽을 수 없습니다 (tailscale CLI·로그인 확인)"; hosts="$(csv_union "$hosts" "$ts")"; }
    hosts="$(csv_union "$hosts" "$hosts_arg")"
    dev_apply_hosts "$DEV_LLM" "$hosts"
    [[ "$target" == "deps" || "$target" == "all" || "$target" == "api" ]] && { log_info "PostgreSQL/Redis 기동 (docker compose)"; dev_compose up -d; dev_searxng; dev_llm_up; }
    [[ "$target" == "deps" ]] && { cmd_dev_status; return 0; }

    # macOS 기본 bash 3.2 에는 case 의 ;;& 가 없어 if 로 나열한다.
    local names="" cmds=() api web bport=""
    api="$(llm_api_port "$DEV_LLM")"; web="$(llm_web_port "$DEV_LLM")"
    if [[ "$target" == all || "$target" == api ]]; then names="${names:+$names,}api"; cmds+=("cd '$DEV_LLM' && npm run dev:api"); fi
    # next dev 는 루트 .env 의 웹 포트를 모른다(기본 3000) → -p 로 준다. 그런데 next 는 -p 를 받으면 자기
    # 프로세스에 PORT=<웹포트> 를 세팅하고, resolve-ports.cjs 는 PORT 를 "API 포트"로 읽는다 — 그대로 두면
    # 채팅 소켓이 웹 포트로 붙는다. OMK_API_PORT 로 API 포트를 명시해 PORT 보다 앞서게 한다.
    # /api 프록시 대상도 기본값이 52416 고정이라, 주지 않으면 다른 인스턴스의 API 를 가리킨다.
    if [[ "$target" == all || "$target" == web ]]; then names="${names:+$names,}web"; cmds+=("cd '$DEV_LLM/apps/web' && OMK_API_PORT=$api OMK_DEV_HOSTS='$hosts' API_PROXY_TARGET=http://localhost:$api npm run dev -- -p $web"); fi
    if [[ "$target" == all || "$target" == bench ]]; then
        if [[ -n "$DEV_BENCH" ]]; then
            [[ -f "$DEV_BENCH/.env" ]] || bench_ensure_env "$DEV_BENCH" dev "$api" "$web" 0 >/dev/null
            bport="$(dotenv_get "$DEV_BENCH/.env" OMKB_PORT)"
            names="${names:+$names,}bench,bench-web"
            cmds+=("cd '$DEV_BENCH' && npm run dev" "cd '$DEV_BENCH' && OMKB_DEV_HOSTS='$hosts' OMKB_API_TARGET=http://localhost:$bport npm run dev:web")
        elif [[ "$target" == bench ]]; then die "openmake_bench 클론이 없습니다 (OMK_DEV_BENCH)"; fi
    fi
    [[ ${#cmds[@]} -gt 0 ]] || usage_die "omk dev up [all|deps|api|web|bench]"
    local conc=("$DEV_LLM/node_modules/.bin/concurrently")
    [[ -x "${conc[0]}" ]] || conc=(npx --yes concurrently)
    echo ""; log_info "web http://localhost:$web  api http://localhost:$api${bport:+  bench http://localhost:$bport (vite 는 web/vite.config.ts 의 port)}"
    if [[ -n "$hosts" ]]; then
        local h; for h in $(printf '%s' "$hosts" | tr ',' ' '); do log_info "다른 기기에서:  web http://$h:$web${bport:+   bench http://$h:9401}"; done
    fi
    log_info "Ctrl+C 로 전부 종료. DB/Redis/SearXNG/게이트웨이는 남는다 → 'omk dev down'"
    "${conc[@]}" -k --prefix-colors auto -n "$names" "${cmds[@]}"
}
cmd_dev_down() {
    dev_locate; load_toolchain "$DEV_LLM"
    local inst n; inst="$(dev_instance)"; n="$(litellm_pm2_name "$inst")"
    dev_compose stop
    if searxng_owned "$(searxng_name "$inst")" "$DEV_LLM"; then docker stop "$(searxng_name "$inst")" >/dev/null 2>&1 || true; fi
    # 게이트웨이는 로컬 개발의 것이라 멈춘다. 기본 모델 서버는 호스트의 환경들이 같이 쓴다 — 남긴다.
    if [[ "$inst" == "$OMK_LOCAL_INSTANCE" ]] && has pm2 && pm2 describe "$n" >/dev/null 2>&1; then pm2 stop "$n" >/dev/null 2>&1 || true; fi
    log_ok "dev DB/Redis/SearXNG/게이트웨이 정지 (데이터 유지)"
}
cmd_dev_status() {
    dev_locate; load_toolchain "$DEV_LLM"
    local inst n s; inst="$(dev_instance)"
    echo "dev  llm=$DEV_LLM  bench=${DEV_BENCH:-없음}"
    echo "  포트  api $(llm_api_port "$DEV_LLM")  web $(llm_web_port "$DEV_LLM")  pg $(dotenv_get "$DEV_LLM/.env" POSTGRES_PORT)  redis $(dotenv_get "$DEV_LLM/.env" REDIS_PORT)  bench $(dotenv_get "${DEV_BENCH:-/nonexistent}/.env" OMKB_PORT)"
    has docker && { printf "  docker "; docker ps --format '{{.Names}}={{.Status}}' 2>/dev/null | grep -E "^($(docker_containers "$inst" | tr ' ' '|'))=" | tr '\n' ' ' || true; echo ""; }
    printf "  PM2   "; for n in "$(litellm_pm2_name "$inst")" "$OMK_LLAMACPP_APP"; do s="$(pm2_status_of "$n")"; [[ "$s" == "-" ]] || printf '%s=%s  ' "$n" "$s"; done; echo ""
    echo "  LLM   $(dotenv_get "$DEV_LLM/.env" LLM_BASE_URL)  모델 $(dotenv_get "$DEV_LLM/.env" LLM_DEFAULT_MODEL)"
    echo "  검색  $(search_line "$DEV_LLM")"
}
cmd_dev_reset() {
    dev_locate
    local keep_data=0 flags=(--yes --keep-source) what="컨테이너·볼륨(DB 데이터)"
    if [[ "${1:-}" == "--keep-data" ]]; then keep_data=1; flags+=(--keep-data); what="컨테이너"; fi
    confirm "dev 의 ${what}를 지웁니다 (소스·.env 유지). 계속할까요?" || return 0
    ( cd "$DEV_LLM" && ./uninstall.sh "${flags[@]}" ) || die "uninstall.sh 실패"
    # uninstall.sh 는 compose 것만 안다. 이름이 호스트에 하나뿐이라 다른 작업 클론의 것일 수 있다 — 라벨로 확인한다.
    if searxng_owned "$(searxng_name "$(dev_instance)")" "$DEV_LLM"; then docker rm -f "$(searxng_name "$(dev_instance)")" >/dev/null 2>&1 && log_ok "컨테이너 $(searxng_name "$(dev_instance)") 제거" || true; fi
    # 옛 이름 'dev' 는 환경 dev 와 겹친다 — 컨테이너·볼륨을 지운 김에 이름을 옮긴다(데이터는 어차피 방금 지웠다).
    if [[ "$(dev_instance)" == "dev" && $keep_data -eq 0 ]]; then dotenv_set "$DEV_LLM/.env" OMK_INSTANCE "$OMK_LOCAL_INSTANCE"; log_ok "인스턴스 이름: dev → $OMK_LOCAL_INSTANCE — 'omk dev setup' 으로 다시 준비하세요"; fi
    log_ok "dev 리셋 완료 — 'omk dev up' 으로 다시 준비"
}
cmd_dev() {
    local sub="${1:-}"; shift || true
    case "$sub" in
        setup)  cmd_dev_setup "$@" ;;
        up)     cmd_dev_up "$@" ;;
        down)   cmd_dev_down ;;
        status) cmd_dev_status ;;
        reset)  cmd_dev_reset "$@" ;;
        sync)   cmd_dev_sync ;;
        *) usage_die "omk dev setup|up|down|status|reset|sync" ;;
    esac
}

# ==============================================================================
# ── 실행 로그 ────────────────────────────────────────────────────────────────
# 설치·갱신·리셋은 화면에 보이는 그대로를 파일로도 남긴다 — `| tee` 를 붙이지 않아도 실패를 나중에 볼 수 있다.
# 자기 자신을 한 번 더 실행해 그 출력을 받아 적는다(종료 코드는 그대로). 끄려면 OMK_LOG=off.
omk_log_wanted() { # $1=group $2=sub
    [[ "${OMK_LOG:-}" != "off" && -z "${OMK_LOG_ACTIVE:-}" ]] || return 1
    case "${1:-} ${2:-}" in
        "env install"|"env update"|"env reset"|"dev setup"|"dev reset") return 0 ;;
    esac
    return 1
}
omk_log_path() { # $1=시각 $2=group $3=sub [$4=환경 이름 …]
    local name="$2-$3" e="${4:-}"
    [[ -z "$e" || "$e" == -* ]] || name="$name-$(printf '%s' "$e" | tr -c 'A-Za-z0-9._-' '_')"
    printf '%s/logs/omk/%s-%s.log' "$OMK_ROOT" "$1" "$name"
}
omk_log_strip() { sed -E $'s/\033\\[[0-9;]*[A-Za-z]//g'; }   # 색 코드는 파일에 남기지 않는다
omk_log_run() { # $1=로그 파일 $2…=명령 — 종료 코드는 명령의 것
    local f="$1" rc had_e=0; shift
    mkdir -p "$(dirname "$f")"; : > "$f"; chmod 600 "$f"
    case "$-" in *e*) had_e=1; set +e ;; esac
    "$@" 2>&1 | tee >(omk_log_strip >> "$f")
    rc="${PIPESTATUS[0]}"
    [[ $had_e -eq 0 ]] || set -e
    return "$rc"
}

main() {
    platform_guard
    # curl | bash 로 실행한 경우(SCRIPT_PATH 없음)는 다시 실행할 파일이 없어 로그를 남기지 않는다.
    if omk_log_wanted "${1:-}" "${2:-}" && [[ -n "$SCRIPT_PATH" && -f "$SCRIPT_PATH" ]]; then
        local logf rc=0 color=""
        logf="$(omk_log_path "$(date +%Y%m%d-%H%M%S)" "$@")"
        [[ ! -t 1 ]] || color=1
        OMK_LOG_ACTIVE=1 OMK_FORCE_COLOR="$color" omk_log_run "$logf" bash "$SCRIPT_PATH" "$@" || rc=$?
        log_info "실행 로그: $logf"
        exit "$rc"
    fi
    omk_docker_host
    local group="${1:-}"; shift || true
    case "$group" in
        env)   cmd_env "$@" ;;
        dev)   cmd_dev "$@" ;;
        proxy) cmd_proxy "$@" ;;
        -h|--help|help|"") usage; exit 0 ;;
        *) usage_die "알 수 없는 명령: $group" ;;
    esac
}
# Shared command lock also covers legacy manual and report update paths.
# shellcheck source=/dev/null
[[ -z "$SCRIPT_DIR" || ! -f "$SCRIPT_DIR/pipeline.sh" ]] || . "$SCRIPT_DIR/pipeline.sh"
pipeline_helpers_require() {
    declare -F pipeline_locked >/dev/null && return 0
    local installed; installed="$(llm_dir "$1")/scripts/env"
    [[ -f "$installed/pipeline.sh" && -f "$installed/omk.sh" ]] || die "Pipeline helpers unavailable: $installed/pipeline.sh — update the installed source or run omk from a complete checkout"
    SCRIPT_DIR="$installed"; SCRIPT_PATH="$installed/omk.sh"
    # shellcheck source=/dev/null
    . "$installed/pipeline.sh"
}
cmd_env_update() { pipeline_helpers_require "$1"; pipeline_locked "$1" pipeline_update_command "$@"; }
pipeline_update_command() { pipeline_update_allowed "$1"; cmd_env_update_unlocked "$@"; }
cmd_env_verify() { pipeline_helpers_require "$1"; pipeline_locked "$1" cmd_env_verify_unlocked "$@"; }
# 테스트에서 함수만 불러 쓸 수 있게 한다 (scripts/env/omk.test.sh).
[[ "${OMK_SOURCE_ONLY:-}" == "1" ]] || main "$@"
