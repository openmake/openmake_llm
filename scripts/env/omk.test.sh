#!/usr/bin/env bash
# omk.sh 의 순수 함수 테스트 — 시스템(PM2·docker·네트워크)을 건드리지 않는다.
# 임시 OMK_ROOT 안에서 이름 파생·.env 읽기/쓰기·bench .env 생성·프록시 렌더링만 확인한다.
#   bash scripts/env/omk.test.sh          # macOS 기본 bash 3.2 에서도 통과해야 한다
set -uo pipefail
HERE="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
export OMK_ROOT="$TMP/root" OMK_SOURCE_ONLY=1
# shellcheck source=/dev/null
. "$HERE/omk.sh"
# 안전장치 — 이 테스트는 실제 프록시·PM2 를 절대 건드리지 않는다. (2026-09-19: proxy_remove 가 돌고 있는
# 실제 프록시에 임시 폴더의 빈 설정을 reload 해 staging 라우팅을 날린 사고가 있었다.)
proxy_running() { return 1; }
# shellcheck disable=SC2034  # omk.sh 의 caddy reload 가 읽는다
OMK_CADDY_ADMIN="127.0.0.1:1"
# LiteLLM 을 실제로 받지 않는다 — 가짜 venv: bin/python 이 FAKE_LITELLM_VER 를 버전으로 답한다(빈값이면 설치 실패).
FAKE_LITELLM_VER=""
litellm_venv_install() {
    [[ -n "$FAKE_LITELLM_VER" ]] || return 1
    mkdir -p "$1/bin"; printf '#!/bin/sh\necho %s\n' "$FAKE_LITELLM_VER" > "$1/bin/python"
    printf '#!%s/bin/python\n' "$1" > "$1/bin/litellm"; chmod 755 "$1/bin/python" "$1/bin/litellm"
}
litellm_venv_relink() { printf '#!%s/bin/python\n' "$1" > "$1/bin/litellm"; }
set +e   # omk.sh 의 set -e 를 끈다 — 실패를 세어서 보고한다

PASS=0; FAIL=0
eq() { if [[ "$2" == "$3" ]]; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); printf 'FAIL %s\n  expected: %s\n  actual:   %s\n' "$1" "$3" "$2"; fi; }
ok() { if eval "$2"; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); printf 'FAIL %s  (%s)\n' "$1" "$2"; fi; }

# ── 이름 파생: online 은 기본(무접미사), 그 외는 -<env> ──
eq "suffix online"  "$(env_suffix online)"  ""
eq "suffix staging" "$(env_suffix staging)" "-staging"
eq "pm2 online"     "$(pm2_names online)"   "openmake-llm openmake-next openmake-discord openmake-bench openmake-litellm omk-updater-online omk-backup-online omk-pipeline-online"
eq "pm2 staging"    "$(pm2_names staging)"  "openmake-llm-staging openmake-next-staging openmake-discord-staging openmake-bench-staging openmake-litellm-staging omk-updater-staging omk-backup-staging omk-pipeline-staging"
eq "docker online"  "$(docker_containers online)"  "openmake-postgres openmake-redis openmake-searxng"
eq "docker staging" "$(docker_containers staging)" "openmake-staging-postgres openmake-staging-redis openmake-staging-searxng"
eq "volumes online" "$(docker_volumes online)"     "openmake_pgdata openmake_redisdata"
eq "volumes staging" "$(docker_volumes staging)"   "openmake-staging_pgdata openmake-staging_redisdata"
eq "bench pm2"      "$(bench_pm2_name staging)" "openmake-bench-staging"
eq "dirs"           "$(llm_dir staging)|$(bench_dir staging)" "$OMK_ROOT/staging/llm|$OMK_ROOT/staging/bench"
eq "ref staging"    "$(env_default_ref staging)" "main"
eq "ref online"     "$(env_default_ref online)"  "release"
eq "ref dev"        "$(env_default_ref dev)"     "dev"
eq "ref 그 밖의 이름" "$(env_default_ref qa-1)"    "main"
# 기본값으로 정해진 브랜치가 저장소에 있는가 — 로컬 저장소로 본다(네트워크 없음)
RB="$TMP/rb"; git init -q "$RB" && git -C "$RB" -c user.email=t@example.com -c user.name=t commit -q --allow-empty -m x && git -C "$RB" branch -M main
eq "remote branch: 있음"        "$(remote_has_branch "$RB" main >/dev/null 2>&1; echo $?)" "0"
eq "remote branch: 없음"        "$(remote_has_branch "$RB" dev >/dev/null 2>&1; echo $?)"  "1"
# ── lock 변경 감지: update 가 의존성을 설치할지(바뀐 커밋 범위에 package-lock.json 이 있을 때만) ──
LR="$TMP/lock"; git init -q "$LR"
lr_commit() { git -C "$LR" add -A && git -C "$LR" -c user.email=t@example.com -c user.name=t commit -q -m "$1" && git -C "$LR" rev-parse --short HEAD; }
echo '{"v":1}' > "$LR/package-lock.json"; L1="$(lr_commit one)"
echo x > "$LR/other.txt";                  L2="$(lr_commit two)"
echo '{"v":2}' > "$LR/package-lock.json"; L3="$(lr_commit three)"
eq "lock: 다른 파일만 바뀜 → 설치 안 함" "$(lockfile_changed "$LR" "$L1" "$L2"; echo $?)" "1"
eq "lock: 바뀜 → 설치"                  "$(lockfile_changed "$LR" "$L2" "$L3"; echo $?)" "0"
eq "lock: 같은 커밋 → 설치 안 함"        "$(lockfile_changed "$LR" "$L3" "$L3"; echo $?)" "1"
eq "lock: 범위 전체(HEAD 표기)"          "$(lockfile_changed "$LR" "$L1" HEAD; echo $?)" "0"
eq "remote branch: 읽지 못함"   "$(remote_has_branch "$TMP/없는-저장소" dev >/dev/null 2>&1; echo $?)" "2"
ok "validate rejects local" '! ( validate_env local ) >/dev/null 2>&1'
DV="$TMP/devclone"; mkdir -p "$DV"
# shellcheck disable=SC2034  # dev_instance 가 읽는다
eq "dev server: 새 클론은 local"  "$( DEV_LLM="$DV"; dev_instance )" "local"
printf 'OMK_INSTANCE=dev\n' > "$DV/.env"
# shellcheck disable=SC2034
eq "dev server: 준비된 클론은 .env 를 따른다" "$( DEV_LLM="$DV"; dev_instance )" "dev"
ok "validate accepts dev"   '( validate_env dev ) >/dev/null 2>&1'
ok "validate rejects Upper" '! ( validate_env Staging ) >/dev/null 2>&1'
ok "validate accepts qa-1"  '( validate_env qa-1 ) >/dev/null 2>&1'

# ── 웹 검색: 이름·설정 파일·.env 표시 (docker·네트워크는 건드리지 않는다) ──
eq "searxng online"  "$(searxng_name online)"  "openmake-searxng"
eq "searxng dev"     "$(searxng_name dev)"     "openmake-dev-searxng"
SX="$TMP/sx"; mkdir -p "$SX"; searxng_write_settings "$SX/settings.yml"
ok "settings: json 포맷 허용"   'grep -qE "^    - json$" "$SX/settings.yml"'
ok "settings: limiter 끔"       'grep -qE "^  limiter: false$" "$SX/settings.yml"'
ok "settings: secret 64 hex"    'grep -qE "secret_key: \"[0-9a-f]{64}\"" "$SX/settings.yml"'
ok "settings: yahoo 켬"         'grep -qE "^    disabled: false$" <<<"$(grep -A1 -E "^  - name: yahoo$" "$SX/settings.yml")"'
ok "settings: brave 끔"         'grep -qE "^    disabled: true$" <<<"$(grep -A1 -E "^  - name: brave$" "$SX/settings.yml")"'
printf 'A=1\nB=2\nA2=3\n' > "$SX/.env"; dotenv_unset "$SX/.env" A
eq "unset: 그 키만 지운다"       "$(tr '\n' ' ' < "$SX/.env")" "B=2 A2=3 "
dotenv_unset "$SX/.env" NOPE; eq "unset: 없는 키는 무해" "$(tr '\n' ' ' < "$SX/.env")" "B=2 A2=3 "
eq "line: 미설정"    "$(search_line "$SX")" "SearXNG 없음 (키 없는 기본 제공자만 — 일반 웹 검색은 거의 0건)"
( SEARCH_CHANGED=0; search_mark_offline "$SX/.env" >/dev/null; echo "$SEARCH_CHANGED" > "$SX/changed" )
eq "offline: 대기 시간 단축"    "$(dotenv_get "$SX/.env" WEB_SEARCH_FETCH_TIMEOUT_MS)|$(dotenv_get "$SX/.env" OMK_SEARCH_OFFLINE)|$(cat "$SX/changed")" "2000|1|1"
ok "line: 오프라인 표시"        '[[ "$(search_line "$SX")" == 꺼짐*외부* ]]'
printf 'WEB_SEARCH_FETCH_TIMEOUT_MS=9000\n' > "$SX/.env"; search_mark_offline "$SX/.env" >/dev/null
eq "offline: 사용자 값 존중"    "$(dotenv_get "$SX/.env" WEB_SEARCH_FETCH_TIMEOUT_MS)|$(dotenv_get "$SX/.env" OMK_SEARCH_OFFLINE)" "9000|1"
printf 'SEARXNG_URL=http://127.0.0.1:8888\nOMK_SEARXNG_PORT=8888\n' > "$SX/.env"; SEARCH_CHANGED=0; search_forget "$SX/.env"
eq "forget: omk 주소를 걷어낸다" "$(cat "$SX/.env")|$SEARCH_CHANGED" "|1"
printf 'SEARXNG_URL=http://search.internal:8080\n' > "$SX/.env"; SEARCH_CHANGED=0; search_forget "$SX/.env"
eq "forget: 사용자 주소는 남긴다" "$(dotenv_get "$SX/.env" SEARXNG_URL)|$SEARCH_CHANGED" "http://search.internal:8080|0"
# omk 가 띄운 뒤 사용자가 주소만 바꾼 경우(OMK_SEARXNG_PORT 는 남아 있다) — 되돌리지 않는다
printf 'SEARXNG_URL=http://search.internal:8080\nOMK_SEARXNG_PORT=8888\n' > "$SX/.env"; searxng_ensure "$SX" t "$SX/c" "$SX" >/dev/null
eq "ensure: 바꾼 URL 을 되돌리지 않음" "$(dotenv_get "$SX/.env" SEARXNG_URL)|$(dotenv_get "$SX/.env" OMK_SEARXNG_PORT)" "http://search.internal:8080|"
printf 'OMK_SEARXNG=off\n' > "$SX/.env"; SEARCH_CHANGED=9; searxng_ensure "$SX" t "$SX/c" "$SX"
eq "ensure: off 면 아무것도 안 함" "$SEARCH_CHANGED|$([[ -d "$SX/c" ]] && echo made)" "0|"
printf 'SEARXNG_URL=http://search.internal:8080\n' > "$SX/.env"; searxng_ensure "$SX" t "$SX/c" "$SX" >/dev/null
eq "ensure: 사용자 URL 은 그대로" "$(dotenv_get "$SX/.env" SEARXNG_URL)|$SEARCH_CHANGED" "http://search.internal:8080|0"

# ── 프록시 주소(origin) 허용 ──
OX="$TMP/ox"; mkdir -p "$OX"; printf 'CORS_ORIGINS=http://localhost:13000\nOMK_PROXY_PORT=33000\nOMK_ENV_HOSTS=stage-box\n' > "$OX/.env"
env_apply_origins "$OX"
eq "origins: 프록시 포트의 localhost·호스트 추가" "$(dotenv_get "$OX/.env" CORS_ORIGINS)|$ORIGINS_CHANGED" "http://localhost:13000,http://localhost:33000,http://127.0.0.1:33000,http://stage-box:33000|1"
env_apply_origins "$OX"; eq "origins: 멱등" "$ORIGINS_CHANGED" "0"
printf 'CORS_ORIGINS=x\n' > "$OX/.env"; env_apply_origins "$OX"; eq "origins: 프록시 없으면 그대로" "$(dotenv_get "$OX/.env" CORS_ORIGINS)" "x"

ok "proxy: 남의 OMK_ROOT 프록시는 우리 것이 아니다" '! ( proxy_running() { return 0; }; pm2_app_cwd() { printf /somewhere/else/caddy; }; proxy_is_ours )'
ok "proxy: 이 OMK_ROOT 의 프록시는 우리 것"          '( proxy_running() { return 0; }; pm2_app_cwd() { proxy_dir; }; proxy_is_ours )'

# ── 릴리스 추종: 가장 높은 vX.Y.Z, 새 태그가 생기면 behind ──
GR="$TMP/rel"; git init -q "$GR"; ( cd "$GR" || exit; git -c user.email=t@t -c user.name=t commit -q --allow-empty -m a; git tag v1.9.0; git tag v1.10.0; git tag not-a-release; git tag v1.10.0-rc1 )
eq "release: 가장 높은 태그" "$(latest_release_tag "$GR")" "v1.10.0"
git clone -q "$GR" "$TMP/relc" 2>/dev/null; release_checkout "$TMP/relc" v1.10.0
eq "release: 로컬 브랜치 release" "$(git -C "$TMP/relc" rev-parse --abbrev-ref HEAD)" "release"
ok "release: 최신이면 behind 아님" '! release_behind "$TMP/relc"'
( cd "$GR" || exit; git -c user.email=t@t -c user.name=t commit -q --allow-empty -m b; git tag v1.11.0 )
ok "release: 새 태그가 생기면 behind" 'release_behind "$TMP/relc" && [[ "$RELEASE_TAG" == "v1.11.0" ]]'
# 설치 폴더에서 직접 커밋해 HEAD 가 릴리스보다 앞서거나 갈라지면 백업·배포 전에 멈춘다(빌드·재시작이 되풀이됐다, 2026-12-02).
ok "release: 뒤처진 설치본은 통과" '( release_ff_guard "$TMP/relc" v1.11.0 )'
RA="$(env_dir relahead)/llm"; mkdir -p "$(env_dir relahead)"; git clone -q "$GR" "$RA" 2>/dev/null; release_checkout "$RA" v1.11.0; printf 'OMK_TRACK=release\n' > "$RA/.env"
printf '.env\n' >> "$RA/.git/info/exclude"; printf '#!/bin/sh\necho deploy >> "%s/relahead.calls"\n' "$TMP" > "$RA/openmake_llm.sh"; chmod 755 "$RA/openmake_llm.sh"; printf 'openmake_llm.sh\n' >> "$RA/.git/info/exclude"
ok "release: 같은 커밋은 통과" '( release_ff_guard "$RA" v1.11.0 )'
relahead_update() { : > "$TMP/relahead.calls"; ( set -e; load_toolchain() { :; }; env_backup_run() { echo backup >> "$TMP/relahead.calls"; }; dgx_lib_require() { echo dgx >> "$TMP/relahead.calls"; }; dgx_update_sync() { :; }; dgx_update_guard() { :; }; node_runtime_sync() { echo node >> "$TMP/relahead.calls"; }; restore_lockfiles() { :; }; searxng_ensure() { :; }; runtime_images_ensure() { :; }; ops_sandbox_guard() { :; }; dgx_update_apply() { :; }; bench_update() { :; }; viewer_container_refresh() { echo ctr >> "$TMP/relahead.calls"; }; cmd_env_update_unlocked relahead --yes "$@" ) >"$TMP/relahead.out" 2>&1; }
git -C "$RA" -c user.name=t -c user.email=t@e commit -q --allow-empty -m direct; RAH="$(git -C "$RA" rev-parse HEAD)"
ok "release: 앞선 설치본은 거부" '! ( release_ff_guard "$RA" v1.11.0 ) >/dev/null 2>&1'
relahead_update && rc=0 || rc=$?
ok "release: 앞선 설치본 update 는 실패" '[[ $rc -ne 0 ]] && grep -q "이전 커밋이 아닙니다" "$TMP/relahead.out"'
eq "release: 앞선 설치본 update 는 백업·런타임·배포를 하지 않음" "$(cat "$TMP/relahead.calls")" ""
relahead_update --redeploy && rc=0 || rc=$?
eq "release: --redeploy 여도 앞선 설치본은 거부" "$([[ $rc -ne 0 ]] && echo no)|$(cat "$TMP/relahead.calls")|$(git -C "$RA" rev-parse HEAD)" "no||$RAH"
( cd "$GR" || exit; git -c user.email=t@t -c user.name=t commit -q --allow-empty -m c; git tag v1.12.0 )
relahead_update && rc=0 || rc=$?
eq "release: 갈라진 설치본도 백업·배포 전에 거부" "$([[ $rc -ne 0 ]] && echo no)|$(cat "$TMP/relahead.calls")" "no|"
git -C "$RA" reset -q --hard v1.11.0
relahead_update && rc=0 || rc=$?
eq "release: 되돌리면 정상 갱신" "$rc|$(git -C "$RA" rev-parse HEAD)|$(grep -cE '^(backup|deploy)$' "$TMP/relahead.calls")" "0|$(git -C "$GR" rev-parse v1.12.0)|2"
# 뷰어 환경은 배포 뒤 vendor 를 새 소스(bootstrap.js·고정 라이브러리)에 맞춘다 — 최신이라 배포가 없어도 확인한다(맞으면 받지 않는다).
mkdir -p "$RA/infra/artifact-viewer"; printf 'infra/\n' >> "$RA/.git/info/exclude"
printf '#!/usr/bin/env bash\necho "vendor:$ARTIFACT_VIEWER_DATA_DIR" >> "%s/relahead.calls"\n' "$TMP" > "$RA/infra/artifact-viewer/fetch-vendor.sh"
printf 'OMK_TRACK=release\nOMK_ARTIFACT_VIEWER=1\nPORT=52416\n' > "$RA/.env"
( cd "$GR" || exit; git -c user.email=t@t -c user.name=t commit -q --allow-empty -m d; git tag v1.13.0 )
( unset ARTIFACT_VIEWER_DATA_DIR; relahead_update ) && rc=0 || rc=$?
eq "release: 뷰어 환경은 배포 뒤 vendor 를 맞춘다" "$rc|$(grep -E '^(deploy|vendor:)' "$TMP/relahead.calls" | tr '\n' ' ')" "0|deploy vendor:$RA/data/artifact-viewer "
# 뷰어 컨테이너 설정(docker-compose.yml·nginx.conf)은 vendor 다음에 확인한다 — 판정은 아래 viewer_container_refresh 단위 시험.
eq "release: update 는 vendor 를 맞춘 뒤 뷰어 컨테이너 설정을 확인한다" "$(grep -E '^(deploy|vendor:.*|ctr)$' "$TMP/relahead.calls" | tr '\n' ' ')" "deploy vendor:$RA/data/artifact-viewer ctr "
( unset ARTIFACT_VIEWER_DATA_DIR; relahead_update ) && rc=0 || rc=$?
eq "release: 최신이어도(배포 없음) vendor 는 확인한다" "$rc|$(grep -E '^(deploy|vendor:)' "$TMP/relahead.calls" | tr '\n' ' ')" "0|vendor:$RA/data/artifact-viewer "
# omk 밖에서 띄운 뷰어(운영 — ARTIFACT_VIEWER_ENABLED=true, OMK_ARTIFACT_VIEWER 없음)는 vendor 폴더가 이미 있을 때만 맞춘다.
printf 'data/\n' >> "$RA/.git/info/exclude"
printf 'OMK_TRACK=release\nARTIFACT_VIEWER_ENABLED=true\nPORT=52416\n' > "$RA/.env"
mkdir -p "$RA/data/artifact-viewer/a"   # 백엔드가 게시물만 써 둔 상태 — vendor 없음
( cd "$GR" || exit; git -c user.email=t@t -c user.name=t commit -q --allow-empty -m e; git tag v1.14.0 )
( unset ARTIFACT_VIEWER_DATA_DIR; relahead_update ) && rc=0 || rc=$?
eq "release: 손으로 띄운 뷰어는 vendor 폴더가 없으면 배포만 하고 vendor 를 깔지 않는다" "$rc|$(grep -E '^(deploy|vendor:)' "$TMP/relahead.calls" | tr '\n' ' ')|$([[ -e "$RA/data/artifact-viewer/vendor" ]] && echo made)" "0|deploy |"
ok "release: vendor 폴더가 없다는 경고를 남긴다" 'grep -q "WARN.*ARTIFACT_VIEWER_ENABLED=true 인데 .*vendor 가 없어" "$TMP/relahead.out"'
mkdir -p "$RA/data/artifact-viewer/vendor"
( cd "$GR" || exit; git -c user.email=t@t -c user.name=t commit -q --allow-empty -m f; git tag v1.15.0 )
( unset ARTIFACT_VIEWER_DATA_DIR; relahead_update ) && rc=0 || rc=$?
eq "release: 손으로 띄운 뷰어도 vendor 폴더가 있으면 배포 뒤 vendor 를 맞춘다" "$rc|$(grep -E '^(deploy|vendor:)' "$TMP/relahead.calls" | tr '\n' ' ')" "0|deploy vendor:$RA/data/artifact-viewer "
rm -rf "$(env_dir relahead)"

# ── 백업 위치: 환경 디렉터리 밖이 기본, .env 의 BACKUP_DIR 이 있으면 그쪽 ──
eq "backup dir 기본" "$(backup_dir staging)" "$OMK_ROOT/backups/staging"
ok "backup dir 는 환경 밖" '[[ "$(backup_dir staging)" != "$(env_dir staging)"/* ]]'
mkdir -p "$(llm_dir bk)"; printf 'BACKUP_DIR=/mnt/backup/omk\n' > "$(llm_dir bk)/.env"
eq "backup dir: .env 우선" "$(backup_dir bk)" "/mnt/backup/omk"; rm -rf "$(env_dir bk)"

# ── Node 런타임 맞추기: 갱신할 ref 의 .node-version → mise·pm2·toolchain.env·데몬 ──
# 가짜 node·npm·pm2·mise — 버전과 호출 기록은 NS 아래 파일로 주고받는다. 실제 PM2·mise 는 건드리지 않는다.
NS="$TMP/ns"; mkdir -p "$NS/old/bin" "$NS/new/bin" "$NS/mise-bin"
ns_node() { printf '#!/bin/sh\n[ "$1" = -p ] && echo %s\n' "$2" > "$1/node"; chmod 755 "$1/node"; }
ns_node "$NS/old/bin" 24.22.2; ns_node "$NS/new/bin" 26.13.1
printf '#!/bin/sh\necho "npm $*" >> "%s/calls"\nprintf "#!/bin/sh\\necho 7.1.2\\n" > "%s/new/bin/pm2"; chmod 755 "%s/new/bin/pm2"\n' "$NS" "$NS" "$NS" > "$NS/new/bin/npm"; chmod 755 "$NS/new/bin/npm"
printf '#!/bin/sh\necho 7.1.2\n' > "$NS/old/bin/pm2"; chmod 755 "$NS/old/bin/pm2"
printf '#!/bin/sh\necho "mise $*" >> "%s/calls"\ncase "$1" in install) [ -f "%s/mise-fail" ] && exit 1; exit 0;; where) echo "%s/new";; esac\n' "$NS" "$NS" "$NS" > "$NS/mise-bin/mise"; chmod 755 "$NS/mise-bin/mise"
NR="$TMP/nr"; git init -q "$NR"; printf '26.13.1\n' > "$NR/.node-version"
( cd "$NR" && git add .node-version && git -c user.email=t@t -c user.name=t commit -q -m pin )
# 데몬 버전·교체 함수는 가짜로 — 실제 pm2 report/update 를 부르지 않는다.
ns_run() { # $1=PATH 앞부분 $2=데몬 버전 $3=pm_id(빈값=사람이 직접) → rc|호출
    rm -f "$NS/calls"
    # shellcheck disable=SC2034  # node_runtime_sync 가 읽는다(PM2 가 자식에 넣는 변수)
    ( PATH="$1:/usr/bin:/bin"; export PATH; pm_id="$3"
      pm2_daemon_node_version() { printf '%s' "$NS_DAEMON"; }
      pm2_daemon_pm2_version() { printf '%s' "${NS_DPM2:-}"; }
      pm2_daemon_outdated() { [[ -n "${NS_OUTDATED:-}" ]]; }
      pm2_daemon_switch_now() { echo "switch-now $1" >> "$NS/calls"; }
      pm2_boot_agent_sync() { :; }
      pm2_daemon_switch_detached() { echo "switch-detached $1${3:+ lock}" >> "$NS/calls"; }
      pipeline_dir() { printf '%s/pl' "$NS"; }
      NS_DAEMON="$2"; rm -f "$NR/scripts/lib/node-version.sh"
      node_runtime_sync "$NR" HEAD >/dev/null 2>&1; echo "$?|$(tr '\n' ';' < "$NS/calls" 2>/dev/null)" )
}
printf '#!/bin/sh\necho 7.1.2\n' > "$NS/new/bin/pm2"; chmod 755 "$NS/new/bin/pm2"
eq "node sync: 이미 같으면 아무것도 안 함"   "$(ns_run "$NS/new/bin" 26.13.1 "")" "0|"
eq "node sync: 데몬 꺼짐이면 node 만 보고 통과" "$(ns_run "$NS/new/bin" "" "")" "0|"
rm -f "$NR/.openmake/toolchain.env" "$NS/new/bin/pm2"
eq "node sync: node 다름 → mise 설치·pm2 설치·데몬 교체(직접 실행)" \
   "$(ns_run "$NS/mise-bin:$NS/old/bin" 24.22.2 "")" \
   "0|mise install node@26.13.1;mise where node@26.13.1;npm install -g --no-audit --no-fund pm2@7.1.2;switch-now $NS/new/bin;"
eq "node sync: toolchain.env 마지막 줄이 새 node" "$(tail -1 "$NR/.openmake/toolchain.env")" "export PATH=\"$NS/new/bin:\$PATH\"  # omk:node (.node-version)"
printf 'export PATH="/old/node/bin:$PATH"\n' > "$NR/.openmake/toolchain.env"
ns_run "$NS/mise-bin:$NS/old/bin" 24.22.2 "" >/dev/null; ns_run "$NS/mise-bin:$NS/old/bin" 24.22.2 "" >/dev/null
eq "node sync: 두 번 돌아도 표식 줄은 하나·기존 줄은 그대로" "$(grep -c 'omk:node' "$NR/.openmake/toolchain.env")|$(head -1 "$NR/.openmake/toolchain.env")" "1|export PATH=\"/old/node/bin:\$PATH\""
eq "node sync: PM2 자식이면 교체를 떼어 예약하고 75" "$(ns_run "$NS/new/bin" 24.21.0 3)" "75|switch-detached $NS/new/bin;"
eq "node sync: 잠금 안에서는 잠금이 풀린 뒤로 예약" "$(OMK_PIPELINE_LOCK_ENV=online ns_run "$NS/new/bin" 24.21.0 3)" "75|switch-detached $NS/new/bin lock;"
eq "node sync: 사람이 직접이면 그 자리에서 교체"     "$(ns_run "$NS/new/bin" 24.21.0 "")" "0|switch-now $NS/new/bin;"
rm -f "$NS/new/bin/pm2"
eq "node sync: 새 node 에 pm2 가 없으면 쓰던 판을 깐다" "$(ns_run "$NS/new/bin:$NS/old/bin" 26.13.1 "")" "0|npm install -g --no-audit --no-fund pm2@7.1.2;"
touch "$NS/mise-fail"
eq "node sync: mise install 실패 → 1(교체 안 함)" "$(ns_run "$NS/mise-bin:$NS/old/bin" 24.22.2 "")" "1|mise install node@26.13.1;"
rm -f "$NS/mise-fail"
eq "node sync: mise 없고 배포본도 실패하면 1"    "$(OMK_NODE_DIST_BASE="file://$NS/nodist" ns_run "$NS/old/bin" 24.22.2 "")" "1|"
# 가짜 nodejs.org — file:// 로 tarball·SHASUMS256 을 준다(mise 없는 호스트의 공식 배포본 경로)
ND_OS="$(uname -s | tr 'A-Z' 'a-z')"; ND_ARCH="$(uname -m)"; [[ "$ND_ARCH" == x86_64 ]] && ND_ARCH=x64; [[ "$ND_ARCH" == aarch64 ]] && ND_ARCH=arm64
ND="node-v26.13.1-$ND_OS-$ND_ARCH"; mkdir -p "$NS/dist/v26.13.1" "$NS/pkg/$ND/bin"; cp "$NS/new/bin/node" "$NS/new/bin/npm" "$NS/pkg/$ND/bin/"
( cd "$NS/pkg" && tar -czf "$NS/dist/v26.13.1/$ND.tar.gz" "$ND" && cd "$NS/dist/v26.13.1" && shasum -a 256 "$ND.tar.gz" > SHASUMS256.txt )
eq "node sync: mise 없으면 공식 배포본(체크섬 확인)" \
   "$(OMK_ROOT="$NS/root" OMK_NODE_DIST_BASE="file://$NS/dist" ns_run "$NS/old/bin" 24.22.2 "" | sed "s#$NS/root/node-dist/v26.13.1#DIST#g")" \
   "0|npm install -g --no-audit --no-fund pm2@7.1.2;switch-now DIST/bin;"
printf 'bad  %s.tar.gz\n' "$ND" > "$NS/dist/v26.13.1/SHASUMS256.txt"; rm -rf "$NS/root/node-dist"
eq "node sync: 체크섬이 틀리면 풀지 않고 1"        "$(OMK_ROOT="$NS/root" OMK_NODE_DIST_BASE="file://$NS/dist" ns_run "$NS/old/bin" 24.22.2 "")|$([[ -d "$NS/root/node-dist/v26.13.1" ]] && echo unpacked)" "1||"
( cd "$NR" && git rm -q .node-version && git -c user.email=t@t -c user.name=t commit -q -m unpin )
eq "node sync: .node-version 없는 소스는 건너뜀"  "$(ns_run "$NS/old/bin" 24.22.2 "")" "0|"
( cd "$NR" && git checkout -q HEAD~1 -- .node-version && git -c user.email=t@t -c user.name=t commit -q -m repin )
printf 'v26.13.1\n' > "$NR/.node-version"; ( cd "$NR" && git -c user.email=t@t -c user.name=t commit -qam v )
eq "node sync: 앞 v 는 지운다"                   "$(ns_run "$NS/new/bin" 26.13.1 "")" "0|"
eq "update target: upstream 없는 비릴리스는 HEAD" "$(update_target_ref "$NR" main)" "HEAD"
# pm2 고정 판(.pm2-version) — 다르면 그 판을 깔고, 데몬의 pm2 판만 달라도 데몬을 바꾼다
printf '7.2.0\n' > "$NR/.pm2-version"; ( cd "$NR" && git add .pm2-version && git -c user.email=t@t -c user.name=t commit -qm pm2 )
printf '#!/bin/sh\necho 7.1.2\n' > "$NS/new/bin/pm2"; chmod 755 "$NS/new/bin/pm2"
eq "pm2 pin: 판이 다르면 고정 판을 깔고 데몬 교체" "$(NS_DPM2=7.1.2 ns_run "$NS/new/bin" 26.13.1 "")" "0|npm install -g --no-audit --no-fund pm2@7.2.0;switch-now $NS/new/bin;"
printf '#!/bin/sh\necho 7.2.0\n' > "$NS/new/bin/pm2"
eq "pm2 pin: CLI 는 맞고 데몬만 옛 판이면 데몬만 교체" "$(NS_DPM2=7.1.2 ns_run "$NS/new/bin" 26.13.1 "")" "0|switch-now $NS/new/bin;"
eq "pm2 pin: 모두 맞으면 아무것도 안 함"           "$(NS_DPM2=7.2.0 ns_run "$NS/new/bin" 26.13.1 "")" "0|"
eq "pm2 pin: 데몬 판을 못 읽어도 out-of-date 안내면 교체" "$(NS_DPM2='' NS_OUTDATED=1 ns_run "$NS/new/bin" 26.13.1 "")" "0|switch-now $NS/new/bin;"
eq "pm2 pin: 판을 못 읽고 안내도 없으면 그대로"      "$(NS_DPM2='' ns_run "$NS/new/bin" 26.13.1 "")" "0|"
eq "pm2 pin: 예약 실행이면 데몬 교체를 떼어 예약"   "$(NS_DPM2=7.1.2 ns_run "$NS/new/bin" 26.13.1 5)" "75|switch-detached $NS/new/bin;"
( cd "$NR" && git rm -q .pm2-version && git -c user.email=t@t -c user.name=t commit -qm unpin-pm2 )
printf '#!/bin/sh\necho 7.1.2\n' > "$NS/new/bin/pm2"
# npm 고정 판(.npm-version) — 이 node 의 npm 이 다르면 그 판을 깐다(pm2 보다 먼저), 없으면 건드리지 않는다
printf '12.2.3\n' > "$NR/.npm-version"; ( cd "$NR" && git add .npm-version && git -c user.email=t@t -c user.name=t commit -qm npm )
cp "$NS/new/bin/npm" "$NS/npm.orig"
printf '#!/bin/sh\nif [ "$1" = -v ]; then cat "%s/npmv"; exit 0; fi\necho "npm $*" >> "%s/calls"\n[ -f "%s/npm-fail" ] && exit 1; exit 0\n' "$NS" "$NS" "$NS" > "$NS/new/bin/npm"; chmod 755 "$NS/new/bin/npm"
echo 11.20.0 > "$NS/npmv"
eq "npm pin: 판이 다르면 고정 판을 깐다"          "$(ns_run "$NS/new/bin" 26.13.1 "")" "0|npm install -g --no-audit --no-fund npm@12.2.3;"
echo 12.2.3 > "$NS/npmv"
eq "npm pin: 같으면 아무것도 안 함"               "$(ns_run "$NS/new/bin" 26.13.1 "")" "0|"
echo 11.20.0 > "$NS/npmv"; touch "$NS/npm-fail"
eq "npm pin: 설치 실패 → 1(pm2·데몬 교체 안 함)"  "$(ns_run "$NS/new/bin" 24.21.0 "")" "1|npm install -g --no-audit --no-fund npm@12.2.3;"
rm -f "$NS/npm-fail"; mv "$NS/npm.orig" "$NS/new/bin/npm"
( cd "$NR" && git rm -q .npm-version && git -c user.email=t@t -c user.name=t commit -qm unpin-npm )
# LiteLLM python — uv 는 PATH 밖 흔한 위치까지, 없으면 3.10 이상 python 만
LP="$TMP/lp"; mkdir -p "$LP/fakehome/.local/bin" "$LP/bin"
printf '#!/bin/sh\nexit 0\n' > "$LP/fakehome/.local/bin/uv"; chmod 755 "$LP/fakehome/.local/bin/uv"
eq "litellm uv: PATH 에 없어도 ~/.local/bin/uv"  "$(HOME="$LP/fakehome" PATH="/usr/bin:/bin" litellm_uv)" "$LP/fakehome/.local/bin/uv"
printf '#!/bin/sh\nexit 0\n' > "$LP/bin/python3.13"; chmod 755 "$LP/bin/python3.13"
eq "litellm python: 3.10 이상을 고른다"          "$(HOME="$LP/nohome" PATH="$LP/bin:/usr/bin:/bin" litellm_python)" "$LP/bin/python3.13"
printf '#!/bin/sh\nexit 1\n' > "$LP/bin/python3.13"
for v in 12 11 10; do printf '#!/bin/sh\nexit 1\n' > "$LP/bin/python3.$v"; chmod 755 "$LP/bin/python3.$v"; done
printf '#!/bin/sh\nexit 1\n' > "$LP/bin/python3"; chmod 755 "$LP/bin/python3"
eq "litellm python: 3.9 뿐이면 실패"            "$(HOME="$LP/nohome" PATH="$LP/bin" litellm_python; echo "rc=$?")" "rc=1"
# pm2 CLI·데몬 판이 다르면 jlist 앞에 안내가 붙는다 — JSON 을 읽는 곳은 '[' 로 시작하는 첫 줄부터 읽는다
eq "pm2 jlist: 앞의 out-of-date 안내를 건너뛴다" "$( pm2() { printf '>>>> In-memory PM2 is out-of-date, do:\n>>>> $ pm2 update\n\033[33mIn memory PM2 version: 7.0.3\033[39m\n[{"name":"omk-proxy","pm2_env":{"pm_cwd":"/x/caddy"}}]\n'; }; pm2_app_cwd omk-proxy )" "/x/caddy"
# caddy 고정 판
eq "caddy: 기본은 고정 판"                       "$(caddy_version)" "$CADDY_PINNED_VERSION"
eq "caddy: OMK_CADDY_VERSION 이 덮고 앞 v 는 지운다" "$(OMK_CADDY_VERSION=v2.0.1 caddy_version)" "2.0.1"
# PM2 부팅 복구 등록 — 다른 node 를 가리킬 때만 같은 Docker 옵션으로 mac-pm2-boot.sh --apply
if [[ "$(uname -s)" == Darwin ]] && has plutil; then
    BA="$TMP/ba"; mkdir -p "$BA/fakehome/Library/LaunchAgents" "$BA/ldir/scripts/setup"
    printf 'echo "apply $* node=$(command -v node)" >> "%s/calls"\n' "$BA" > "$BA/ldir/scripts/setup/mac-pm2-boot.sh"
    ba_plist() { # $1=node $2=docker
        printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>ProgramArguments</key><array><string>/bin/bash</string><string>g</string><string>run</string><string>%s</string><string>pm2</string><string>%s</string></array></dict></plist>\n' "$1" "$2" > "$BA/fakehome/Library/LaunchAgents/com.openmake.pm2.plist"
    }
    ba_run() { rm -f "$BA/calls"; ( HOME="$BA/fakehome" pm2_boot_agent_sync "$BA/ldir" "$NS/new/bin" >/dev/null 2>&1 ); tr '\n' ';' < "$BA/calls" 2>/dev/null; }
    ba_plist "$NS/new/bin/node" /opt/homebrew/bin/docker
    eq "boot agent: 이미 새 node 면 그대로"          "$(ba_run)" ""
    ba_plist /opt/homebrew/opt/node@24/bin/node /opt/homebrew/bin/docker
    eq "boot agent: 옛 node → 다시 등록(새 node PATH)" "$(ba_run)" "apply --apply node=$NS/new/bin/node;"
    ba_plist /opt/homebrew/opt/node@24/bin/node -
    eq "boot agent: Docker 없이 등록된 호스트는 --no-docker 유지" "$(ba_run)" "apply --apply --no-docker node=$NS/new/bin/node;"
    rm -f "$BA/fakehome/Library/LaunchAgents/com.openmake.pm2.plist"
    eq "boot agent: 등록이 없으면 아무것도 안 함"      "$(ba_run)" ""
fi

# ── LiteLLM: 환경별 이름·위치, off 면 아무것도 안 함 ──
eq "litellm names" "$(litellm_pm2_name staging)|$(litellm_pm2_name online)|$(litellm_dir dev)" "openmake-litellm-staging|openmake-litellm|$OMK_ROOT/dev/litellm"
LX="$TMP/lx"; mkdir -p "$LX"; printf 'OMK_LITELLM=off\nLLM_BASE_URL=http://x\n' > "$LX/.env"
litellm_ensure "$LX" dev >/dev/null; eq "litellm: off 면 그대로" "$LITELLM_CHANGED|$(dotenv_get "$LX/.env" LLM_BASE_URL)|$([[ -d "$OMK_ROOT/dev/litellm" ]] && echo y || echo n)" "0|http://x|n"

printf 'model_list:\n  - model_name: a\n' > "$LX/repo.yaml"; : > "$LX/l.env"
litellm_render_config "$LX/repo.yaml" "$LX/l.env" "$LX/out.yaml"; ok "litellm config: 업스트림 없으면 레포 것 그대로" 'cmp -s "$LX/repo.yaml" "$LX/out.yaml"'
printf 'OMK_UPSTREAM_MODEL=qwen3.5:397b-cloud\n' > "$LX/l.env"; litellm_render_config "$LX/repo.yaml" "$LX/l.env" "$LX/out.yaml"
eq "litellm config: 업스트림 모델 한 항목 추가" "$(grep -c 'model_name' "$LX/out.yaml")|$(grep -c 'openai/qwen3.5:397b-cloud' "$LX/out.yaml")|$(grep -c 'os.environ/OMK_UPSTREAM_API_BASE' "$LX/out.yaml")" "2|1|1"
# DGX 채팅 모델 전환(OMK_DGX_MODEL) — 실제 레포 config 로 본다. 새 이름이 정식 항목, 옛 이름·gpt-3.5-turbo 는 같은 upstream 호환 라우트.
# 임베딩(bge-m3) 주·예비와 음성 인식·합성은 주소가 있는 것만 들어간다 — RN 은 하나도 없을 때의 항목 수.
RC="$HERE/../vllm/litellm.config.yaml"; RO="$(grep -A1 -E '^  # omk:only-if-env [A-Z0-9_]+$' "$RC" | grep -c 'model_name:')"; RN="$(( $(grep -c 'model_name:' "$RC") - RO ))"
eq "litellm config: 주소가 있어야 들어가는 항목" "$(sed -nE 's/^  # omk:only-if-env ([A-Z0-9_]+)$/\1/p' "$RC" | paste -sd, -)|$RO" "BGE_VLLM_API_BASE,BGE_STANDBY_API_BASE,STT_API_BASE,TTS_API_BASE|4"
BG1='BGE_VLLM_API_BASE=http://127.0.0.1:18791/v1'; BG2='BGE_STANDBY_API_BASE=https://standby.example/v1'
SP1='STT_API_BASE=http://127.0.0.1:18792/v1'; SP2='TTS_API_BASE=http://127.0.0.1:18793/v1'
printf 'OMK_DGX_MODEL=qwen3.8-flash-next\n%s\n%s\n%s\n%s\n' "$BG1" "$BG2" "$SP1" "$SP2" > "$LX/l.env"; litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" >/dev/null
ok "litellm config: 기본 DGX 모델이고 임베딩·음성 주소가 모두 있으면 레포 것 그대로" 'cmp -s "$RC" "$LX/out.yaml"'
bge_in() { # litellm.env 내용 → 들어간 배포의 주소 이름과 전체 항목 수
    printf '%s\n' "$@" > "$LX/l.env"; litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" >/dev/null
    printf '%s|%s' "$(grep -A3 'model_name: bge-m3' "$LX/out.yaml" | sed -nE 's|.*api_base: os.environ/([A-Z_]+).*|\1|p' | paste -sd, -)" "$(grep -c 'model_name:' "$LX/out.yaml")"
}
eq "litellm config: 임베딩 주·예비"      "$(bge_in "$BG1" "$BG2")" "BGE_VLLM_API_BASE,BGE_STANDBY_API_BASE|$((RN + 2))"
eq "litellm config: 임베딩 주만"         "$(bge_in "$BG1")" "BGE_VLLM_API_BASE|$((RN + 1))"
eq "litellm config: 임베딩 예비만"       "$(bge_in "$BG2" 'BGE_VLLM_API_BASE=')" "BGE_STANDBY_API_BASE|$((RN + 1))"
eq "litellm config: 임베딩 주소가 없으면 항목도 없다" "$(bge_in '')|$(grep -c 'BGE_' "$LX/out.yaml")" "|$RN|0"
# 값이 있는지는 시작 스크립트(셸)와 같게 본다 — 빈 값을 있다고 보면 죽은 주소의 항목이 목록에 오른다.
eq "litellm config: 빈칸·메모뿐인 값은 없는 값" "$(bge_in 'BGE_VLLM_API_BASE=   ' 'BGE_STANDBY_API_BASE= # 나중에')" "|$RN"
eq "litellm config: export 로 적은 값도 있는 값" "$(bge_in "export $BG1" "$BG2   # 다른 기기")" "BGE_VLLM_API_BASE,BGE_STANDBY_API_BASE|$((RN + 2))"
speech_in() { # litellm.env 내용 → 들어간 음성 항목의 주소 이름과 전체 항목 수
    printf '%s\n' "$@" > "$LX/l.env"; litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" >/dev/null
    printf '%s|%s' "$(sed -nE 's|.*api_base: os.environ/([ST]T[ST]_API_BASE).*|\1|p' "$LX/out.yaml" | paste -sd, -)" "$(grep -c 'model_name:' "$LX/out.yaml")"
}
eq "litellm config: 음성 인식·합성"      "$(speech_in "$SP1" "export $SP2 # 다른 기기")" "STT_API_BASE,TTS_API_BASE|$((RN + 2))"
eq "litellm config: 음성 인식만"         "$(speech_in "$SP1" 'TTS_API_BASE=')" "STT_API_BASE|$((RN + 1))"
eq "litellm config: 음성 합성만"         "$(speech_in "$SP2" 'STT_API_BASE= # 나중에')" "TTS_API_BASE|$((RN + 1))"
eq "litellm config: 음성 주소가 없으면 항목도 없다(키만 있어도)" "$(speech_in 'TTS_API_KEY=k')|$(grep -cE 'STT_API|TTS_API' "$LX/out.yaml")" "|$RN|0"
# 주·예비가 둘 다 있으면 같은 글의 벡터를 견준다 — 가짜 서버 둘. 주소의 첫 칸이 답을 정한다(same·far·wide·down).
cat > "$LX/pair.mjs" <<'PAIR'
import { createServer } from 'node:http';
import { appendFileSync, writeFileSync } from 'node:fs';
const [dir] = process.argv.slice(2);
const [port1, port2] = (process.env.PAIR_PORTS ?? '0 0').split(' ').map(Number);
const answer = { same: [1, 2, 3], far: [3, -2, 1], wide: [1, 2, 3, 0] };
const listen = (name) => new Promise((ok) => {
  const s = createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; }).on('end', () => {
      const { model, input } = JSON.parse(body); const v = answer[req.url.split('/')[1]];
      appendFileSync(`${dir}/seen`, `${name} ${req.headers.authorization} ${model}\n`);
      res.writeHead(v ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify({ data: v && input.map((_, index) => ({ index, embedding: v })) }));
    });
  }).listen(name === 'main' ? port1 : port2, '127.0.0.1', () => ok(s.address().port));
});
writeFileSync(`${dir}/ports.tmp`, `${await listen('main')} ${await listen('standby')}`);
(await import('node:fs')).renameSync(`${dir}/ports.tmp`, `${dir}/ports`);
PAIR
node "$LX/pair.mjs" "$LX" & PAIR_PID=$!
for ((i = 0; i < 100; i++)); do [[ -f "$LX/ports" ]] && break; sleep 0.1; done
read -r P1 P2 < "$LX/ports"
pair_env() { printf 'BGE_VLLM_API_BASE=http://127.0.0.1:%s/%s/v1\nVLLM_API_KEY=main-key\nexport BGE_STANDBY_API_BASE=http://127.0.0.1:%s/%s/v1 # 다른 기기\nBGE_STANDBY_API_KEY=standby-key\n' "$P1" "$1" "$P2" "$2" > "$3"; }
pair() { # $1=주 $2=예비 → 들어간 배포 | 화면에 나온 표시 | 화면에 주소나 키가 있나
    pair_env "$1" "$2" "$LX/l.env"; : > "$LX/seen"
    litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" "$(litellm_standby_mismatch "$RC" "$LX/l.env" 2>"$LX/said")" >/dev/null
    printf '%s|%s|%s' "$(sed -nE 's|.*api_base: os.environ/(BGE_[A-Z_]+).*|\1|p' "$LX/out.yaml" | paste -sd, -)" "$(grep -oE 'INFO|WARN' "$LX/said" | paste -sd, -)" "$(grep -cE '127\.0\.0\.1|-key' "$LX/said")"
}
eq "임베딩 견주기: 같은 모델이면 예비도 넣는다" "$(pair same same)|$(sort -u "$LX/seen" | paste -sd, -)" "BGE_VLLM_API_BASE,BGE_STANDBY_API_BASE|INFO|0|main Bearer main-key bge-m3,standby Bearer standby-key bge-m3"
eq "임베딩 견주기: 벡터가 다르면 예비를 빼고 경고한다" "$(pair same far)" "BGE_VLLM_API_BASE|WARN|0"
eq "임베딩 견주기: 차원이 다르면 예비를 빼고 경고한다" "$(pair same wide)" "BGE_VLLM_API_BASE|WARN|0"
eq "임베딩 견주기: 예비가 답하지 않으면 경고만 한다"   "$(pair same down)" "BGE_VLLM_API_BASE,BGE_STANDBY_API_BASE|WARN|0"
eq "임베딩 견주기: 주가 답하지 않아도 경고만 한다"     "$(pair down same)" "BGE_VLLM_API_BASE,BGE_STANDBY_API_BASE|WARN|0"
# 한 번 어긋나 뺀 예비는 견주지 못했다는 이유로 되살아나지 않는다 — 같다고 나오거나 주소가 바뀌어야 다시 들어간다
flip() { sed -i.bak "s|^const answer = .*|const answer = { same: [1, 2, 3], far: [3, -2, 1], wide: [1, 2, 3, 0], flip: $1 };|" "$LX/pair.mjs"; kill "$PAIR_PID" 2>/dev/null; wait "$PAIR_PID" 2>/dev/null; rm -f "$LX/ports"
    PAIR_PORTS="$P1 $P2" node "$LX/pair.mjs" "$LX" & PAIR_PID=$!; for ((i = 0; i < 100; i++)); do [[ -f "$LX/ports" ]] && break; sleep 0.1; done; }
rm -f "$LX/standby-mismatch"; flip '[3, -2, 1]'; F1="$(pair same flip)"; flip null; F2="$(pair same flip)"; F2W="$(grep -c '계속 빼 둡니다' "$LX/said")"; F3="$(pair same down)"
flip '[1, 2, 3]'; F4="$(pair same flip)"; flip null; F5="$(pair same flip)"
eq "임베딩 견주기: 어긋나 뺀 예비는 답하지 않아도 계속 뺀다" "$F1,$F2|$F2W" "BGE_VLLM_API_BASE|WARN|0,BGE_VLLM_API_BASE|WARN|0|1"
eq "임베딩 견주기: 주소를 바꾼 예비에는 앞의 결과를 쓰지 않는다" "$F3" "BGE_VLLM_API_BASE,BGE_STANDBY_API_BASE|WARN|0"
eq "임베딩 견주기: 같다고 나오면 앞의 결과를 잊는다" "$F4,$F5" "BGE_VLLM_API_BASE,BGE_STANDBY_API_BASE|INFO|0,BGE_VLLM_API_BASE,BGE_STANDBY_API_BASE|WARN|0"
pair same far >/dev/null; eq "임베딩 견주기: 남긴 결과에 주소와 키가 없다" "$([[ -s "$LX/standby-mismatch" ]] && echo 있음)|$(grep -cE '127\.0\.0\.1|-key|http' "$LX/standby-mismatch")" "있음|0"
eq "임베딩 견주기: node 가 없으면 경고하고 넣는다" "$( ( has() { [[ "$1" != node ]] && command -v "$1" >/dev/null 2>&1; }; pair_env same same "$LX/l.env"; litellm_standby_mismatch "$RC" "$LX/l.env" 2>&1 ) | grep -c '견주지 못했습니다 (node 없음) — 예비를 그대로')" "1"
printf 'BGE_PAIR_MIN_COSINE=0.1\n' > "$LX/min.env"; flip '[1, 2, 2]'; F6="$(pair same flip)"; pair_env same flip "$LX/l.env"; cat "$LX/min.env" >> "$LX/l.env"
eq "임베딩 견주기: 기준은 litellm.env 에서 바꾼다" "$F6|$(litellm_standby_mismatch "$RC" "$LX/l.env" 2>/dev/null)" "BGE_VLLM_API_BASE|WARN|0|"
mkdir -p "$LX/quiet"; cp "$RC" "$LX/quiet/repo.yaml"; : > "$LX/quiet/embed-pair-check.mjs"; pair_env same same "$LX/l.env"
eq "임베딩 견주기: 아무 말 없이 끝나면 같다고 보지 않는다" "$(litellm_standby_mismatch "$LX/quiet/repo.yaml" "$LX/l.env" 2>&1 | grep -c '견주지 못했습니다 (실행 실패)')" "1"
: > "$LX/seen"; printf '%s\n' "$BG1" > "$LX/l.env"
eq "임베딩 견주기: 서버가 하나면 부르지 않는다" "$(litellm_standby_mismatch "$RC" "$LX/l.env" 2>&1)|$(cat "$LX/seen")" "|"
# 만들다 멈춰도(awk 실패) 쓰던 config 는 잘리지 않는다
printf '%s\n' "$BG1" > "$LX/l.env"; printf 'previous\n' > "$LX/out.yaml"; ( awk() { command awk "$@" | head -3; return 1; }; litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" ) >/dev/null 2>&1; rc=$?
eq "litellm config: 렌더가 도중에 멈추면 기존 config 그대로" "$([[ $rc -ne 0 ]] && echo fail || echo ok)|$(cat "$LX/out.yaml")|$(ls "$LX"/out.yaml* | wc -l | tr -d ' ')" "fail|previous|1"
printf 'previous\n' > "$LX/out.yaml"; ( awk() { sh -c 'kill -TERM $PPID'; sleep 1; }; litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" ) >/dev/null 2>&1; rc=$?
eq "litellm config: 렌더하는 동안 끊겨도 기존 config 그대로·임시 파일 없음" "$([[ $rc -ne 0 ]] && echo fail || echo ok)|$(cat "$LX/out.yaml")|$(ls "$LX"/out.yaml* | wc -l | tr -d ' ')" "fail|previous|1"
eq "litellm config: 업스트림 항목과 함께여도 같다" "$(bge_in 'OMK_UPSTREAM_MODEL=qwen3.5:397b-cloud' "$BG1")" "BGE_VLLM_API_BASE|$((RN + 2))"
printf 'OMK_DGX_MODEL=chat-next-32b\n' > "$LX/l.env"; litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" >/dev/null
eq "litellm config: DGX 정식 항목 + 호환 라우트" \
   "$(grep -c 'model_name:' "$LX/out.yaml")|$(grep -c 'model_name: "chat-next-32b"' "$LX/out.yaml")|$(grep -c 'model_name: qwen3.8-flash-next' "$LX/out.yaml")|$(grep -c 'openai/qwen3.8-flash-next' "$LX/out.yaml")|$(grep -c 'model: "openai/chat-next-32b"' "$LX/out.yaml")|$(grep -c 'model: openai/jev-decision' "$LX/out.yaml")" \
   "$((RN + 1))|1|1|0|3|1"
eq "litellm config: 정식 항목은 DGX 채팅 주소·키" "$(grep -A4 'model_name: "chat-next-32b"' "$LX/out.yaml" | grep -c -e 'os.environ/QWEN_VLLM_API_BASE' -e 'os.environ/VLLM_API_KEY')" "2"
printf 'OMK_DGX_MODEL=chat-next-32b\nOMK_UPSTREAM_MODEL=qwen3.5:397b-cloud\n' > "$LX/l.env"; litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" >/dev/null
eq "litellm config: DGX 전환 + 비-DGX 업스트림 공존" "$(grep -c 'model_name:' "$LX/out.yaml")|$(grep -c 'openai/qwen3.5:397b-cloud' "$LX/out.yaml")|$(grep -c 'model: "openai/chat-next-32b"' "$LX/out.yaml")" "$((RN + 2))|1|3"
# 저장된 값이 잘못됐으면 렌더는 실패하고 기존 config 를 건드리지 않는다 — 조용히 레포 것을 복사해 성공 처리하면 앱 기본값과 어긋난다.
for bad in 'x"; evil: 1' 'a b' 'org/model' '-flag' 'gpt-3.5-turbo' 'jev-decision' 'same-x|same-x'; do
    printf 'OMK_DGX_MODEL=%s\nOMK_UPSTREAM_MODEL=%s\n' "${bad%%|*}" "$([[ "$bad" == *'|'* ]] && printf '%s' "${bad#*|}")" > "$LX/l.env"
    printf 'previous\n' > "$LX/out.yaml"; litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" >/dev/null 2>&1; rc=$?
    eq "litellm config: 거부($bad) → 실패·기존 config 보존" "$([[ $rc -ne 0 ]] && echo fail || echo ok)|$(cat "$LX/out.yaml")" "fail|previous"
done
# 사용자 설정(.env·litellm.env)을 바꾸기 전에 DGX ID 와 업스트림 모델의 충돌을 거른다 — env install·dev setup 이 맨 앞에서 부른다.
PF="$TMP/pf"; mkdir -p "$PF/scripts/vllm" "$(litellm_dir pf)/venv/bin"; cp "$RC" "$PF/scripts/vllm/"; PL="$(litellm_dir pf)/litellm.env"
printf 'LLM_DEFAULT_MODEL=keep\n' > "$PF/.env"; printf 'OMK_UPSTREAM_MODEL=old-up\n' > "$PL"
pf_state() { cat "$PF/.env" "$PL" "$(litellm_dir pf)/litellm.config.yaml" 2>/dev/null | cksum; }
S0="$(pf_state)"
( OMK_DGX_MODEL=same-y dgx_preflight "$PF" pf 1 http://u same-y >/dev/null 2>&1 ); rc=$?
eq "dgx preflight: 새 DGX ID = 새 업스트림 모델 → 실패·설정 그대로" "$rc|$(pf_state)" "2|$S0"
( OMK_DGX_MODEL=old-up dgx_preflight "$PF" pf 1 "" "" >/dev/null 2>&1 ); rc=$?
eq "dgx preflight: 새 DGX ID = 기억된 업스트림 모델 → 실패" "$rc|$(pf_state)" "2|$S0"
( OMK_DGX_MODEL=chat-a dgx_preflight "$PF" pf 1 http://u other-up >/dev/null 2>&1 ); rc=$?
eq "dgx preflight: 겹치지 않으면 통과" "$rc" "0"
( dgx_preflight "$PF" pf 0 http://u mem-z >/dev/null 2>&1 ); rc=$?
eq "dgx preflight: DGX 없음·기억값 없음 → 통과" "$rc" "0"
printf 'OMK_UPSTREAM_MODEL=old-up\nOMK_DGX_MODEL=mem-z\n' > "$PL"; printf 'previous\n' > "$(litellm_dir pf)/litellm.config.yaml"; S1="$(pf_state)"
( dgx_preflight "$PF" pf 0 http://u mem-z >/dev/null 2>&1 ); rc=$?
eq "dgx preflight: 기억된 DGX ID = 새 업스트림 모델(--dgx-host 없이) → 실패" "$rc|$(pf_state)" "2|$S1"
# 사전 검사를 거치지 않은 호출(예: 다른 경로)도 litellm.env 를 바꾸기 전에 멈춘다 — PM2·health 확인은 가짜.
printf '#!/bin/sh\n' > "$(litellm_dir pf)/venv/bin/litellm"; chmod 755 "$(litellm_dir pf)/venv/bin/litellm"; S1="$(pf_state)"
( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$PF" pf "" "" "" http://u none mem-z >/dev/null 2>&1 ); rc=$?
eq "litellm ensure: 새 업스트림 = 기억된 DGX ID → 실패·설정 그대로" "$rc|$(pf_state)" "2|$S1"
printf 'OMK_UPSTREAM_MODEL=old-up\nOMK_DGX_MODEL=bad/id\n' > "$PL"; S1="$(pf_state)"
( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$PF" pf >/dev/null 2>&1 ); rc=$?
eq "litellm ensure: 저장된 값 렌더 실패 → 호출자 중단·config 보존" "$rc|$(cat "$(litellm_dir pf)/litellm.config.yaml")" "2|previous"
# 게이트웨이 SDK 재시도 끄기 — LiteLLM 은 임베딩에 넘긴 max_retries 0 을 기본값(2)으로 되돌린다(`max_retries or DEFAULT_MAX_RETRIES`).
# 프로세스 환경 DEFAULT_MAX_RETRIES=0 만 통한다(2026-11-11 가짜 upstream 실측: 임베딩 504 3회 → 1회). 이미 적힌 값은 그대로 둔다.
RT="$TMP/rt"; mkdir -p "$RT/scripts/vllm" "$(litellm_dir rt)/venv/bin"; cp "$RC" "$RT/scripts/vllm/"; printf 'OMK_LITELLM_PORT=19999\n' > "$RT/.env"
printf '#!/bin/sh\n' > "$(litellm_dir rt)/venv/bin/litellm"; chmod 755 "$(litellm_dir rt)/venv/bin/litellm"
( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$RT" rt >/dev/null 2>&1 ); rc=$?
eq "litellm ensure: litellm.env 에 DEFAULT_MAX_RETRIES=0" "$rc|$(dotenv_get "$(litellm_dir rt)/litellm.env" DEFAULT_MAX_RETRIES)" "0|0"
dotenv_set "$(litellm_dir rt)/litellm.env" DEFAULT_MAX_RETRIES 2
( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$RT" rt >/dev/null 2>&1 ); rc=$?
eq "litellm ensure: 적힌 DEFAULT_MAX_RETRIES 는 그대로" "$rc|$(dotenv_get "$(litellm_dir rt)/litellm.env" DEFAULT_MAX_RETRIES)" "0|2"
# 업스트림 주소를 하나도 적지 않은 호스트(다른 설치, CI 설치 스모크)에서도 게이트웨이는 뜬다 — 시작 스크립트가 레포 config 가 읽는 env 를 모두 채운다.
# 비워 두면 어디로 보낼지가 게이트웨이의 기본값에 달린다. 가짜 litellm 이 받은 환경을 적는다.
RL="$(litellm_dir rt)"; printf '#!/bin/sh\nenv > "%s"\n' "$RL/seen" > "$RL/venv/bin/litellm"
rt_missing() { # 시작 스크립트를 빈 환경에서 돌리고, config 가 읽는데 비어 있는 env 이름을 적는다
    env -i PATH="$PATH" HOME="$HOME" bash "$RL/start_litellm.sh"
    local n; for n in $(grep -oE 'os\.environ/[A-Z][A-Z0-9_]*' "$RC" | sed 's|.*/||' | sort -u); do grep -qE "^$n=." "$RL/seen" || printf '%s ' "$n"; done
}
eq "litellm start: 업스트림 env 가 없어도 config 가 읽는 값이 모두 있다" "$(rt_missing)|$(sed -n 's/^BGE_VLLM_API_BASE=//p' "$RL/seen")" "|http://127.0.0.1:9/v1"
eq "litellm start: 임베딩 주소가 없으면 환경의 config 에 항목이 없다" "$(grep -c 'model_name: bge-m3' "$RL/litellm.config.yaml")" "0"
dotenv_set "$RL/litellm.env" BGE_VLLM_API_BASE http://127.0.0.1:18791/v1
litellm_rerender rt "$RT"; eq "litellm start: 손으로 적은 주소는 'env start' 가 config 에 넣는다" "$(grep -c 'model_name: bge-m3' "$RL/litellm.config.yaml")" "1"
# 'env start' 와 설치·update 모두 견준 결과를 따른다
pair_both() { ( litellm_rerender rt "$RT" ) >/dev/null 2>&1; grep -c 'model_name: bge-m3' "$RL/litellm.config.yaml"; ( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$RT" rt ) >/dev/null 2>&1; grep -c 'model_name: bge-m3' "$RL/litellm.config.yaml"; }
mkdir -p "$RT/scripts/ci"; cp "$HERE/../ci/entrypoint.mjs" "$RT/scripts/ci/"; cp "$HERE/../vllm/embed-pair-check.mjs" "$RT/scripts/vllm/"; cp "$RL/litellm.env" "$TMP/rl.env"
pair_env same far "$TMP/pair.env"; cat "$TMP/rl.env" "$TMP/pair.env" > "$RL/litellm.env"
eq "임베딩 견주기: 'env start'·설치에서 어긋난 예비는 들어가지 않는다" "$(pair_both | paste -sd, -)" "1,1"
pair_env same same "$TMP/pair.env"; cat "$TMP/rl.env" "$TMP/pair.env" > "$RL/litellm.env"
eq "임베딩 견주기: 'env start'·설치에서 같은 모델이면 둘 다 들어간다" "$(pair_both | paste -sd, -)" "2,2"
kill "$PAIR_PID" 2>/dev/null; wait "$PAIR_PID" 2>/dev/null
cp "$TMP/rl.env" "$RL/litellm.env"; litellm_rerender rt "$RT" >/dev/null 2>&1
# 'env start' 의 다시 만들기가 실패해도 뒤의 게이트웨이 시작까지 간다 — 앱만 뜬 채 끝나지 않는다
S1="$(cat "$RL/litellm.config.yaml")"; eq "litellm start: 다시 만들지 못하면 경고하고 기존 config 로 계속한다" \
   "$( ( dgx_lib_require() { die "라이브러리 없음"; }; litellm_rerender rt "$RT" >/dev/null 2>"$TMP/rr.err"; echo "계속" ) )|$([[ "$(cat "$RL/litellm.config.yaml")" == "$S1" ]] && echo same)" "계속|same"
( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$RT" rt >/dev/null 2>&1 ); rc=$?
eq "litellm start: 손으로 적은 임베딩 주소는 update 뒤에도 그대로 쓴다" "$rc|$(rt_missing)|$(sed -n 's/^BGE_VLLM_API_BASE=//p' "$RL/seen")" "0||http://127.0.0.1:18791/v1"
# 음성 모델 — 주소가 비면 LiteLLM 은 api.openai.com 으로, 키가 비면 부모 환경의 OPENAI_API_KEY 를 보낸다(1.113.4·1.115.1 로 확인).
# 'env start' 도 시작 스크립트를 다시 만든다 — 빈 값을 막지 않는 옛 스크립트에 새 항목만 들어가지 않게.
speech_seen() { # 부모 환경에 옛 값이 남아 있을 때 게이트웨이가 받는 음성 값
    env -i PATH="$PATH" HOME="$HOME" STT_API_BASE=http://old/v1 STT_API_KEY=old TTS_API_BASE=http://old/v1 TTS_API_KEY=old bash "$RL/start_litellm.sh"
    local n; for n in STT_API_BASE STT_API_KEY TTS_API_BASE TTS_API_KEY; do sed -n "s/^$n=//p" "$RL/seen"; done | paste -sd, -
}
old_start() { # $1=끝에 붙일 인자 — 음성 모델을 모르던 때의 시작 스크립트
    printf '#!/usr/bin/env bash\nset -a; . "%s"; set +a\nexec "%s/venv/bin/litellm" --config "%s/litellm.config.yaml" --host 127.0.0.1%s\n' "$RL/litellm.env" "$RL" "$RL" "$1" > "$RL/start_litellm.sh"
}
start_port() { sed -nE 's/.*--port ([0-9]+)$/\1/p' "$RL/start_litellm.sh"; }
SPOFF='http://127.0.0.1:9/v1,unset,http://127.0.0.1:9/v1,unset'
eq "음성: 값이 없으면 부모 환경의 옛 값도 쓰지 않는다" "$(speech_seen)" "$SPOFF"
printf '%s\n%s\nTTS_API_KEY=tts-key\n' "$SP1" "$SP2" | cat "$TMP/rl.env" - > "$RL/litellm.env"; old_start ' --port 18888'; litellm_rerender rt "$RT" >/dev/null 2>&1
eq "음성: 옛 시작 스크립트도 'env start' 가 새로 쓴다(포트는 그대로)" \
   "$(speech_seen)|$(start_port)|$(grep -cE 'model_name: qwen3-(asr|tts)-0\.6b' "$RL/litellm.config.yaml")|$([[ -x "$RL/start_litellm.sh" ]] && echo 실행)|$(ls "$RL"/start_litellm.sh* | wc -l | tr -d ' ')" \
   "http://127.0.0.1:18792/v1,unset,http://127.0.0.1:18793/v1,tts-key|18888|2|실행|1"
cp "$TMP/rl.env" "$RL/litellm.env"; old_start ' --port 18888'; ( dgx_lib_require() { die "라이브러리 없음"; }; litellm_rerender rt "$RT" ) >/dev/null 2>&1
eq "음성: 주소를 지웠는데 config 를 다시 만들지 못하면 닫힌 주소로 간다" "$(grep -cE 'model_name: qwen3-(asr|tts)-0\.6b' "$RL/litellm.config.yaml")|$(speech_seen)" "2|$SPOFF"
old_start ''; litellm_rerender rt "$RT" >/dev/null 2>&1; eq "음성: 옛 스크립트에 포트가 없으면 앱 .env 의 것을 쓴다" "$(start_port)" "19999"
# 시작 스크립트를 다시 쓰지 못하면 config 도 바꾸지 않는다 — 새 항목이 옛 스크립트로 뜨지 않게
printf '%s\n' "$SP1" >> "$RL/litellm.env"; old_start ''; S1="$(cat "$RL/start_litellm.sh" "$RL/litellm.config.yaml" | cksum)"; mkdir -p "$TMP/noport/scripts/vllm"; cp "$RC" "$TMP/noport/scripts/vllm/"
eq "음성: 포트를 모르면 경고하고 스크립트와 config 를 그대로 둔다" "$(litellm_rerender rt "$TMP/noport" 2>&1 | grep -c '시작 스크립트를 다시 만들지 못했습니다')|$(cat "$RL/start_litellm.sh" "$RL/litellm.config.yaml" | cksum)" "1|$S1"
# 설치·update 도 시작 스크립트가 먼저다 — 디스크가 차는 등으로 쓰지 못하면 멈추고 config 를 바꾸지 않는다
mkdir "$RL/start_litellm.sh.new"
for how in 'litellm_rerender rt "$RT"' 'litellm_ensure "$RT" rt'; do
    ( litellm_pm2_start() { return 0; }; curl() { printf 200; }; eval "$how" ) >/dev/null 2>&1; rc=$?
    eq "음성: 시작 스크립트를 쓰지 못하면 config 도 그대로 (${how%% *})" "$rc|$(cat "$RL/start_litellm.sh" "$RL/litellm.config.yaml" | cksum)" "$([[ "$how" == litellm_ensure* ]] && echo 2 || echo 0)|$S1"
done
rmdir "$RL/start_litellm.sh.new"; ( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$RT" rt ) >/dev/null 2>&1
eq "음성: update 가 옛 시작 스크립트와 config 를 함께 바꾼다" "$(speech_seen)|$(grep -c 'model_name: qwen3-asr-0\.6b' "$RL/litellm.config.yaml")" "http://127.0.0.1:18792/v1,unset,http://127.0.0.1:9/v1,unset|1"
cp "$TMP/rl.env" "$RL/litellm.env"; litellm_rerender rt "$RT" >/dev/null 2>&1
# 앱 .env 의 LLM_GATEWAY_PROVIDERS — 키가 없으면 config wildcard 로 채우고, 적힌 값(빈값 포함)은 그대로.
eq "litellm gateway providers: config wildcard 목록" "$(litellm_gateway_providers "$RC")" "openrouter,ollama-cloud,nvidia,hasa,bai,orcarouter,gemini"
# 원샷 설치 질문(setup/common/questions.sh)이 고르게 하는 외부 provider 는 게이트웨이 wildcard 와 업스트림 주소가 있어야 한다
# — provider 를 제거하거나 더할 때 설치 목록만 어긋나게 남지 않게(custom 은 사용자가 주소를 넣는다).
QS="$HERE/../setup/common/questions.sh"
QP="$(sed -nE 's/^readonly EXTERNAL_PROVIDERS="([^"]*)"$/\1/p' "$QS")"
ok "setup questions: 외부 provider 목록을 읽는다" '[[ -n "$QP" ]]'
for p in $QP; do
    [[ "$p" == custom ]] && continue
    ok "setup questions: $p 는 게이트웨이 wildcard 가 있다" '[[ ",$(litellm_gateway_providers "$RC")," == *",$p,"* ]]'
    ok "setup questions: $p 는 업스트림 주소가 있다" 'grep -q "^https://" <<<"$( . "$QS"; provider_base_url "$p" )"'
done
printf 'OMK_LITELLM_PORT=19999\n' > "$RT/.env"
( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$RT" rt >/dev/null 2>&1; echo "$LITELLM_CHANGED" > "$RT/changed" ); rc=$?
eq "litellm ensure: LLM_GATEWAY_PROVIDERS 없으면 채움·재시작 표시" "$rc|$(dotenv_get "$RT/.env" LLM_GATEWAY_PROVIDERS)|$(cat "$RT/changed")" "0|$(litellm_gateway_providers "$RC")|1"
dotenv_set "$RT/.env" LLM_GATEWAY_PROVIDERS openrouter
( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$RT" rt >/dev/null 2>&1 ); rc=$?
eq "litellm ensure: 적힌 LLM_GATEWAY_PROVIDERS 는 그대로" "$rc|$(dotenv_get "$RT/.env" LLM_GATEWAY_PROVIDERS)" "0|openrouter"
dotenv_set "$RT/.env" LLM_GATEWAY_PROVIDERS ""
( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$RT" rt >/dev/null 2>&1 ); rc=$?
eq "litellm ensure: 빈 LLM_GATEWAY_PROVIDERS(롤백)도 그대로" "$rc|$(grep -c '^LLM_GATEWAY_PROVIDERS=$' "$RT/.env")" "0|1"
# 버전 동기화 — 고정 버전과 다르면 새 venv 로 교체, 실패하면 기존 venv 유지, 고정이 없으면 건드리지 않는다.
VS="$TMP/vs"; mkdir -p "$VS"
FAKE_LITELLM_VER=1.100.1 litellm_venv_install "$VS/venv"
eq "litellm pinned: 기본 고정" "$(litellm_pinned_version)" "$OMK_LITELLM_VERSION"
# 고정 버전은 omk 한 곳 — 원샷 설치(stack.sh)가 OMK_LITELLM_SPEC 를 따로 넘기면 update 와 설치가 다른 버전을 본다.
ok "litellm pinned: stack.sh 는 버전을 따로 고정하지 않는다" '! grep -qE "OMK_LITELLM_SPEC|LITELLM_VERSION" "$HERE/../setup/common/stack.sh"'
( OMK_LITELLM_SPEC='litellm[proxy]'; FAKE_LITELLM_VER=9.9.9; litellm_venv_sync "$VS" >/dev/null 2>&1 )
eq "litellm sync: 고정 없으면 그대로" "$(litellm_installed_version "$VS/venv")" "1.100.1"
( FAKE_LITELLM_VER=""; litellm_venv_sync "$VS" >/dev/null 2>&1 ); rc=$?
eq "litellm sync: 설치 실패 → 기존 venv 유지·임시 venv 정리" "$rc|$(litellm_installed_version "$VS/venv")|$([[ -e "$VS/venv.new" ]] && echo y || echo n)" "1|1.100.1|n"
( OMK_LITELLM_SPEC='litellm[proxy]==2.0.0'; FAKE_LITELLM_VER=1.9.0; litellm_venv_sync "$VS" >/dev/null 2>&1 ); rc=$?
eq "litellm sync: 설치된 버전이 고정과 다르면 실패 → 기존 유지" "$rc|$(litellm_installed_version "$VS/venv")" "1|1.100.1"
( FAKE_LITELLM_VER="$OMK_LITELLM_VERSION"; litellm_venv_sync "$VS" >/dev/null 2>&1 ); rc=$?
eq "litellm sync: 다르면 새 venv 로 교체·옛 것은 venv.prev·shebang 은 새 경로" \
   "$rc|$(litellm_installed_version "$VS/venv")|$(litellm_installed_version "$VS/venv.prev")|$(head -1 "$VS/venv/bin/litellm")" \
   "0|$OMK_LITELLM_VERSION|1.100.1|#!$VS/venv/bin/python"
# shellcheck disable=SC2034  # litellm_venv_sync 가 읽는다
( litellm_venv_relink() { return 1; }; OMK_LITELLM_SPEC='litellm[proxy]==3.0.0'; FAKE_LITELLM_VER=3.0.0; litellm_venv_sync "$VS" >/dev/null 2>&1 ); rc=$?
eq "litellm sync: 전환 실패 → 원래 venv 로 되돌림" "$rc|$(litellm_installed_version "$VS/venv")" "1|$OMK_LITELLM_VERSION"
( litellm_venv_install() { echo called > "$VS/called"; }; litellm_venv_sync "$VS" >/dev/null 2>&1 ); rc=$?
eq "litellm sync: 같은 버전이면 아무것도 안 함" "$rc|$([[ -e "$VS/called" ]] && echo y || echo n)" "0|n"
# 이번 실행이 업스트림을 다른 이름으로 바꾸면 기억된 옛 업스트림과는 겹쳐도 된다 — 사전 검사와 dgx_apply 가 같은 값을 본다.
printf 'OMK_UPSTREAM_MODEL=old-up\n' > "$PL"
( OMK_DGX_MODEL=old-up dgx_preflight "$PF" pf 1 http://u new-up >/dev/null 2>&1 ); rc=$?
( curl() { printf 200; }; OMK_DGX_MODEL=old-up dgx_apply "$PF" pf 192.0.2.1 "" new-up >/dev/null 2>&1 ); rc2=$?
eq "dgx: 업스트림을 바꾸는 실행은 옛 업스트림 이름 사용 가능" "$rc|$rc2|$(dotenv_get "$PF/.env" LLM_DEFAULT_MODEL)|$(dotenv_get "$PL" OMK_DGX_MODEL)" "0|0|old-up|old-up"
# 기본 DGX ID(qwen3.8-flash-next)도 같은 이름의 업스트림과는 겹친다 — 정적 DGX 라우트와 동적 업스트림 항목이 같은 model_name 이 된다.
printf 'OMK_DGX_MODEL=qwen3.8-flash-next\nOMK_UPSTREAM_MODEL=qwen3.8-flash-next\n' > "$LX/l.env"
printf 'previous\n' > "$LX/out.yaml"; litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" >/dev/null 2>&1; rc=$?
eq "litellm config: 기억된 기본 DGX ID = 업스트림 → 실패·기존 config 보존" "$([[ $rc -ne 0 ]] && echo fail || echo ok)|$(cat "$LX/out.yaml")" "fail|previous"
printf 'OMK_UPSTREAM_MODEL=other-up\n' > "$PL"; printf 'LLM_DEFAULT_MODEL=keep\n' > "$PF/.env"; S2="$(pf_state)"
( dgx_preflight "$PF" pf 1 http://u qwen3.8-flash-next >/dev/null 2>&1 ); rc=$?
eq "dgx preflight: --dgx-host(기본 ID) + 업스트림 qwen3.8-flash-next → 실패·설정 그대로" "$rc|$(pf_state)" "2|$S2"
( curl() { printf 200; }; dgx_apply "$PF" pf 192.0.2.1 "" qwen3.8-flash-next >/dev/null 2>&1 ); rc=$?
eq "dgx apply: 기본 ID + 업스트림 qwen3.8-flash-next → 실패·설정 그대로" "$rc|$(pf_state)" "2|$S2"
printf 'OMK_UPSTREAM_MODEL=other-up\nOMK_DGX_MODEL=qwen3.8-flash-next\n' > "$PL"; S2="$(pf_state)"
( dgx_preflight "$PF" pf 0 http://u qwen3.8-flash-next >/dev/null 2>&1 ); rc=$?
eq "dgx preflight: 기억된 기본 DGX ID + 새 업스트림 qwen3.8-flash-next(--dgx-host 없이) → 실패" "$rc|$(pf_state)" "2|$S2"
( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$PF" pf "" "" "" http://u none qwen3.8-flash-next >/dev/null 2>&1 ); rc=$?
eq "litellm ensure: 기억된 기본 DGX ID + 새 업스트림 qwen3.8-flash-next → 실패·설정 그대로" "$rc|$(pf_state)" "2|$S2"
# DGX 기록이 없는 환경도 업스트림이 config 의 정적 이름과 겹치면 멈춘다(자동 수정 없음) — 정적 이름이 아니면 종전대로 받는다.
printf 'OMK_UPSTREAM_MODEL=other-up\n' > "$PL"; S3="$(pf_state)"
( dgx_preflight "$PF" pf 0 http://u qwen3.8-flash-next >/dev/null 2>&1 ); rc=$?
printf 'OMK_UPSTREAM_MODEL=qwen3-1.7b\n' > "$LX/l.env"; litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" >/dev/null 2>&1; rc2=$?
eq "비-DGX: 무기록 + 업스트림 qwen3.8-flash-next → 사전 검사 실패·설정 그대로 · 기본 모델 업스트림 렌더 성공" "$rc|$(pf_state)|$rc2|$(grep -c 'model_name: "qwen3-1.7b"' "$LX/out.yaml")" "2|$S3|0|1"
printf 'OMK_UPSTREAM_MODEL=qwen3.8-flash-next\n' > "$LX/l.env"
printf 'previous\n' > "$LX/out.yaml"; litellm_render_config "$RC" "$LX/l.env" "$LX/out.yaml" >/dev/null 2>&1; rc=$?
eq "litellm config: 무기록 + 업스트림 = 정적 이름 → 실패·기존 config 보존" "$([[ $rc -ne 0 ]] && echo fail || echo ok)|$(cat "$LX/out.yaml")" "fail|previous"
( litellm_pm2_start() { return 0; }; curl() { printf 200; }; litellm_ensure "$PF" pf "" "" "" http://u none jev-decision >/dev/null 2>&1 ); rc=$?
eq "litellm ensure: 무기록 + 새 업스트림 = 정적 이름 → 실패·litellm.env 그대로" "$rc|$(pf_state)" "2|$S3"
# env update 가드 — 앱 기본 모델과 게이트웨이 모델 이름이 어긋나면 첫 부작용 전에 멈춘다(파일 그대로).
UG="$TMP/ug"; mkdir -p "$UG/scripts/vllm" "$(litellm_dir ug)"; cp "$RC" "$UG/scripts/vllm/"; UL="$(litellm_dir ug)/litellm.env"
ug_run() { # $1=.env 내용 $2=litellm.env 내용(- 면 파일 없음) → rc|파일 그대로(same/changed)
    printf '%b' "$1" > "$UG/.env"; rm -f "$UL"; [[ "$2" == - ]] || printf '%b' "$2" > "$UL"
    local before; before="$(cat "$UG/.env" "$UL" 2>/dev/null | cksum)"
    ( dgx_update_guard "$UG" ug >/dev/null 2>&1 ); local rc=$?
    printf '%s|%s' "$rc" "$([[ "$(cat "$UG/.env" "$UL" 2>/dev/null | cksum)" == "$before" ]] && echo same || echo changed)"
}
eq "update guard: 앱 = DGX 기록 → 통과"           "$(ug_run 'LLM_DEFAULT_MODEL=chat-next-32b\n' 'OMK_DGX_MODEL=chat-next-32b\n')" "0|same"
eq "update guard: 앱 ≠ DGX 기록 → 중단·파일 그대로" "$(ug_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' 'OMK_DGX_MODEL=chat-next-32b\n')" "2|same"
eq "update guard: 무기록 + 레포 정적 이름 → 통과"   "$(ug_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' 'OMK_UPSTREAM_MODEL=other-up\n')" "0|same"
eq "update guard: 무기록 + 업스트림 이름 → 통과"    "$(ug_run 'LLM_DEFAULT_MODEL=other-up\n' 'OMK_UPSTREAM_MODEL=other-up\n')" "0|same"
eq "update guard: 무기록 + 와일드카드 라우트 → 통과" "$(ug_run 'LLM_DEFAULT_MODEL=openrouter/some-model\n' '')" "0|same"
eq "update guard: 무기록 + 모르는 이름 → 중단·파일 그대로" "$(ug_run 'LLM_DEFAULT_MODEL=chat-next-32b\n' 'OMK_UPSTREAM_MODEL=other-up\n')" "2|same"
eq "update guard: OMK_LITELLM=off → 통과"          "$(ug_run 'OMK_LITELLM=off\nLLM_DEFAULT_MODEL=x-1\n' 'OMK_DGX_MODEL=chat-next-32b\n')" "0|same"
eq "update guard: litellm.env 없음 → 통과"          "$(ug_run 'LLM_DEFAULT_MODEL=x-1\n' -)" "0|same"
eq "update guard: 앱 기본 모델 비어 있음 → 통과"      "$(ug_run 'OMK_TRACK=main\n' 'OMK_DGX_MODEL=chat-next-32b\n')" "0|same"
eq "update guard: 기록된 업스트림 = 정적 이름(무기록) → 중단" "$(ug_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' 'OMK_UPSTREAM_MODEL=qwen3.8-flash-next\n')" "2|same"
eq "update guard: 기록된 DGX ID = 기록된 업스트림 → 중단"   "$(ug_run 'LLM_DEFAULT_MODEL=chat-next-32b\n' 'OMK_DGX_MODEL=chat-next-32b\nOMK_UPSTREAM_MODEL=chat-next-32b\n')" "2|same"

ok "llamacpp: 이 플랫폼의 릴리스 이름" '[[ "$(llamacpp_platform)" =~ ^(macos|ubuntu)-(arm64|x64)$ ]]'
( default_model_resolve; [[ "$OMK_DEFAULT_MODEL_NAME|$OMK_DEFAULT_MODEL_CTX" == "qwen3-1.7b|16384" ]] ) && ok "default model: 기본값" true || ok "default model: 기본값" false
mkdir -p "$(llamacpp_dir)"; printf 'HF=a/b:Q4\nNAME=mine\nCTX=8192\n' > "$(llamacpp_dir)/model.conf"
eq "default model: 기억된 선택" "$( default_model_resolve; echo "$OMK_DEFAULT_MODEL_HF|$OMK_DEFAULT_MODEL_NAME|$OMK_DEFAULT_MODEL_CTX" )" "a/b:Q4|mine|8192"
eq "default model: 명시가 우선" "$( OMK_DEFAULT_MODEL_NAME=x; default_model_resolve; echo "$OMK_DEFAULT_MODEL_NAME|$OMK_DEFAULT_MODEL_HF" )" "x|a/b:Q4"
rm -rf "$(llamacpp_dir)"
eq "llamacpp dir" "$(llamacpp_dir)" "$OMK_ROOT/llamacpp"

# ── 공통 단계: 환경 설치와 로컬 개발이 같은 함수로 같은 단계를 밟는다 (docker·PM2 는 가짜) ──
ST="$TMP/st"; mkdir -p "$ST"
stack_probe() { # $1=.env 내용 $2…=stack_ensure 의 $5 이후 → 불린 단계와 게이트웨이에 넘어간 업스트림(base|model)
    ( printf '%s' "$1" > "$ST/.env"; shift
      log_info() { :; }; log_warn() { :; }
      searxng_ensure()        { printf 'search '; }
      runtime_images_ensure() { printf 'images '; }
      ops_sandbox_guard()     { printf 'guard '; }
      # shellcheck disable=SC2034  # stack_ensure 가 읽는다
      default_model_ensure()  { printf 'model '; DEFAULT_MODEL_BASE="http://127.0.0.1:18080/v1"; OMK_DEFAULT_MODEL_NAME="qwen3-1.7b"; }
      litellm_ensure()        { printf 'gateway[%s|%s]' "${6:-}" "${8:-}"; }
      stack_ensure "$ST" local "$ST/sx" "$ST" "$@" )
}
eq "stack: 업스트림이 없으면 기본 모델"   "$(stack_probe '' 0 0)" "search images guard model gateway[http://127.0.0.1:18080/v1|qwen3-1.7b]"
eq "stack: 기본 모델 이름을 .env 에"      "$(dotenv_get "$ST/.env" LLM_DEFAULT_MODEL)|$(dotenv_get "$ST/.env" LLM_FAST_FAIL_TIMEOUT_MS)" "qwen3-1.7b|60000"
eq "stack: 업스트림을 주면 그것을 따른다" "$(stack_probe '' 0 0 '' '' '' http://u/v1 k m)" "search images guard gateway[http://u/v1|m]"
eq "stack: --no-default-model"            "$(stack_probe '' 1 0)" "search images guard gateway[|]"
eq "stack: 게이트웨이를 끄면 모델도 없다" "$(stack_probe $'OMK_LITELLM=off\n' 0 0)" "search images guard gateway[|]"
eq "stack: 직접 넣은 주소는 그대로"       "$(stack_probe $'LLM_BASE_URL=http://my:1\n' 0 1)|$(dotenv_get "$ST/.env" LLM_BASE_URL)" "search images guard |http://my:1"

# ── 로컬 개발의 .env: 실행 모드, 그리고 LLM 주소가 omk 것인가 ──
printf 'NODE_ENV=production\n' > "$ST/d.env"; dev_env_defaults "$ST/d.env"
eq "dev env: production 은 development 로" "$(dotenv_get "$ST/d.env" NODE_ENV)" "development"
printf 'NODE_ENV=staging\n' > "$ST/d.env"; dev_env_defaults "$ST/d.env"
eq "dev env: 고른 값은 그대로"            "$(dotenv_get "$ST/d.env" NODE_ENV)" "staging"
llm_ours() { # $1=.env 내용 $2=4000 포트(0 열림 | 1 닫힘) → y|n
    local busy="$2"
    ( port_in_use() { return "$busy"; }; printf '%s' "$1" > "$ST/o.env"; dev_llm_is_ours "$ST/o.env" ) && echo y || echo n
}
eq "dev llm: 비어 있으면 omk 것"             "$(llm_ours '' 1)" "y"
eq "dev llm: 자리표시자는 omk 것"            "$(llm_ours $'LLM_BASE_URL=http://localhost:4000\n' 1)" "y"
eq "dev llm: 4000 에 실제 서버가 있으면 사용자 것" "$(llm_ours $'LLM_BASE_URL=http://localhost:4000\n' 0)" "n"
eq "dev llm: omk 게이트웨이 주소는 omk 것"   "$(llm_ours $'LLM_BASE_URL=http://127.0.0.1:13401\nOMK_LITELLM_PORT=13401\n' 1)" "y"
eq "dev llm: 직접 넣은 주소는 사용자 것"     "$(llm_ours $'LLM_BASE_URL=http://localhost:11434/v1\n' 1)" "n"

# ── 런타임 이미지 태그: 환경별, 기본 인스턴스는 소스 기본값(:latest) ──
eq "images dev"    "$(runtime_image_names dev)"    "openmake-mcp-runtime:dev openmake-task-runtime:dev"
eq "images online" "$(runtime_image_names online)" "openmake-mcp-runtime:latest openmake-task-runtime:latest"
RX="$TMP/rx"; mkdir -p "$RX"; printf 'OMK_RUNTIME_IMAGES=off\n' > "$RX/.env"
runtime_images_ensure "$RX" dev >/dev/null; eq "images: off 면 아무것도 안 함" "$RUNTIME_CHANGED|$(dotenv_get "$RX/.env" MCP_SANDBOX_IMAGE)" "0|"
# egress 프록시 이미지 — docker 는 가짜. 떠 있는 컨테이너의 소스 해시 라벨이 지금 소스와 다를 때만 지운다.
egress_calls() { # $1=.env 내용 $2=컨테이너의 라벨(none=컨테이너 없음, same=지금 소스의 해시) $3=빌드 종료 코드
    ( EG="$TMP/eg"; rm -rf "$EG"; mkdir -p "$EG/infra/egress-proxy"; printf '%s' "$1" > "$EG/.env"; printf 'x' > "$EG/infra/egress-proxy/proxy.mjs"
      EG_CUR="$2" EG_RC="$3"; [[ "$EG_CUR" != same ]] || EG_CUR="$(egress_proxy_src_hash "$EG")"
      docker() {
          case "$1 ${2:-}" in
              "build -q")          printf 'build %s %s;' "$4" "${7#"$EG"/}" >> "$EG/calls"; [[ "$6" == "omk.src=$(egress_proxy_src_hash "$EG")" ]] || printf 'BAD-LABEL;' >> "$EG/calls"; return "$EG_RC" ;;
              "container inspect") [[ "$EG_CUR" != none ]] && printf '%s' "$EG_CUR" || return 1 ;;
              "rm -f")             printf 'rm %s;' "$3" >> "$EG/calls" ;;
          esac
      }
      egress_proxy_image_ensure "$EG" >/dev/null 2>&1; cat "$EG/calls" 2>/dev/null )
}
eq "egress: 컨테이너 없으면 빌드만"        "$(egress_calls '' none 0)"         "build openmake-egress-proxy:latest infra/egress-proxy;"
eq "egress: 옛 이미지 컨테이너는 지운다"   "$(egress_calls '' '111-9' 0)" "build openmake-egress-proxy:latest infra/egress-proxy;rm omk-egress-proxy;"
eq "egress: 라벨 없는 컨테이너도 지운다"   "$(egress_calls '' '' 0)"      "build openmake-egress-proxy:latest infra/egress-proxy;rm omk-egress-proxy;"
eq "egress: 같은 소스면 그대로 둔다"       "$(egress_calls '' same 0)" "build openmake-egress-proxy:latest infra/egress-proxy;"
eq "egress: 빌드 실패면 컨테이너를 안 건드린다" "$(egress_calls '' '111-9' 1)" "build openmake-egress-proxy:latest infra/egress-proxy;"
eq "egress: .env 의 이미지·컨테이너 이름을 따른다" \
   "$(egress_calls $'TASK_SANDBOX_EGRESS_PROXY_IMAGE=my/proxy:1\nTASK_SANDBOX_EGRESS_PROXY_CONTAINER=my-proxy\n' '111-9' 0)" \
   "build my/proxy:1 infra/egress-proxy;rm my-proxy;"
# MCP 런타임 이미지 — 떠 있는 MCP 샌드박스 컨테이너가 옛 소스면 재시작 표시(RUNTIME_CHANGED=1), 같으면 재시작하지 않는다.
# docker 는 가짜: 컨테이너는 "이미지|omk.src 라벨" 줄로 주고(SAME=지금 소스의 해시), 빌드 결과는 이미지별 종료 코드로 준다.
RT="$TMP/rt"; mkdir -p "$RT/infra/mcp-runtime/sub" "$RT/infra/task-runtime" "$RT/infra/egress-proxy"
printf 'FROM x\n' > "$RT/infra/mcp-runtime/Dockerfile"; printf 'a\n' > "$RT/infra/mcp-runtime/sub/f.sh"
RT_ENV=$'MCP_SANDBOX_IMAGE=openmake-mcp-runtime:dev\nARTIFACT_EXEC_IMAGE=openmake-mcp-runtime:dev\nTASK_SANDBOX_IMAGE=openmake-task-runtime:dev\nARTIFACT_EXPORT_IMAGE=openmake-task-runtime:dev\nMCP_SANDBOX_ENABLED=true\nTASK_SANDBOX_ENABLED=true\nARTIFACT_EXPORT_ENABLED=true\n'
rt_probe() { # $1=컨테이너 줄들(줄바꿈 구분, 빈값=없음) [$2=mcp 빌드 종료 코드 $3=task 빌드 종료 코드] → "RUNTIME_CHANGED|종료 코드|docker 기록"
    ( printf '%s' "$RT_ENV" > "$RT/.env"; : > "$RT/calls"
      RT_CTRS="${1//SAME/$(mcp_runtime_src_hash "$RT")}" RT_MCP_RC="${2:-0}" RT_TASK_RC="${3:-0}"
      log_info() { :; }; log_ok() { :; }; log_step() { :; }; log_warn() { :; }; uses_colima() { return 1; }; egress_proxy_image_ensure() { :; }
      docker() {
          case "$1 ${2:-}" in
              "info "*) return 0 ;;
              "build -q")
                  printf 'build %s %s;' "$4" "$5 $6" >> "$RT/calls"
                  case "$4" in openmake-mcp-runtime:*) return "$RT_MCP_RC" ;; *) return "$RT_TASK_RC" ;; esac ;;
              "ps -q")
                  [[ "$4" == "label=openmake.role=mcp-sandbox" ]] || printf 'BAD-FILTER;' >> "$RT/calls"
                  printf 'ps;' >> "$RT/calls"; [[ -z "$RT_CTRS" ]] || printf '%s\n' "$RT_CTRS" | awk '{print "c" NR}' ;;
              "container inspect")
                  shift 4; local id; for id in "$@"; do printf '%s\n' "$RT_CTRS" | sed -n "${id#c}p"; done ;;
          esac
      }
      local rc=0; runtime_images_ensure "$RT" dev >/dev/null 2>&1 || rc=$?
      printf '%s|%s|%s' "$RUNTIME_CHANGED" "$rc" "$(cat "$RT/calls")" )
}
RT_SRC="$(mcp_runtime_src_hash "$RT")"
RT_BUILDS="build openmake-mcp-runtime:dev --label omk.src=$RT_SRC;ps;build openmake-task-runtime:dev --build-arg BASE_IMAGE=openmake-mcp-runtime:dev;"
eq "mcp image: 소스 해시 라벨을 붙이고 task 는 그 이미지를 베이스로" "$(rt_probe '')" "0|0|$RT_BUILDS"
eq "mcp image: 같은 소스로 떠 있으면 재시작 안 함"      "$(rt_probe 'openmake-mcp-runtime:dev|SAME')" "0|0|$RT_BUILDS"
eq "mcp image: 옛 소스로 떠 있으면 재시작 표시"         "$(rt_probe $'openmake-mcp-runtime:dev|SAME\nopenmake-mcp-runtime:dev|111-9')" "1|0|$RT_BUILDS"
eq "mcp image: 라벨 없는(라벨 도입 전) 컨테이너도 옛것" "$(rt_probe 'openmake-mcp-runtime:dev|')" "1|0|$RT_BUILDS"
eq "mcp image: 다른 환경의 옛 컨테이너는 보지 않는다"   "$(rt_probe $'openmake-mcp-runtime:staging|111-9\nopenmake-mcp-runtime:latest|')" "0|0|$RT_BUILDS"
eq "mcp image: 빌드 실패면 경고만 — 컨테이너는 안 본다" "$(rt_probe 'openmake-mcp-runtime:dev|111-9' 1)" "0|0|build openmake-mcp-runtime:dev --label omk.src=$RT_SRC;"
eq "mcp image: task 빌드가 실패해도 옛 MCP 서버는 재시작" "$(rt_probe 'openmake-mcp-runtime:dev|111-9' 0 1)" "1|0|$RT_BUILDS"
printf 'b\n' > "$RT/infra/mcp-runtime/sub/f.sh"
ok "mcp image: 하위 폴더 파일이 바뀌어도 소스 해시가 바뀐다" '[[ "$(mcp_runtime_src_hash "$RT")" != "$RT_SRC" ]]'
eq "mcp image: 역할 라벨이 API(sandbox-docker.ts)와 같다" \
   "$(grep -cF "MCP_SANDBOX_ROLE_LABEL = '$MCP_SANDBOX_ROLE_LABEL';" "$HERE/../../apps/api/src/addons/mcp-runtime/sandbox-docker.ts")" "1"

# ── 소유권 가드: 환경 디렉터리 밖의 경로는 남의 것 ──
ok "own: infra under env"     '! is_foreign_path "$OMK_ROOT/staging/llm/infra" "$OMK_ROOT/staging"'
ok "own: env dir itself"      '! is_foreign_path "$OMK_ROOT/staging" "$OMK_ROOT/staging"'
ok "foreign: legacy layout"   'is_foreign_path "$OMK_ROOT/chat-staging/infra" "$OMK_ROOT/staging"'
ok "foreign: prefix sibling"  'is_foreign_path "$OMK_ROOT/staging2/llm" "$OMK_ROOT/staging"'
ok "unknown owner passes"     '! is_foreign_path "" "$OMK_ROOT/staging"'

# ── .env 백업 복원: 설치 전에만, 있는 .env 는 덮지 않는다 ──
BK="$TMP/bk"; mkdir -p "$BK" "$TMP/r1" "$TMP/r2"; printf 'POSTGRES_PASSWORD=old\n' > "$BK/llm.env"
OMK_RESTORE_ENV_FROM="$BK" restore_env_backup "$TMP/r1" llm >/dev/null
eq "restore before install" "$(dotenv_get "$TMP/r1/.env" POSTGRES_PASSWORD)" "old"
printf 'POSTGRES_PASSWORD=current\n' > "$TMP/r2/.env"
OMK_RESTORE_ENV_FROM="$BK" restore_env_backup "$TMP/r2" llm >/dev/null
eq "restore never clobbers" "$(dotenv_get "$TMP/r2/.env" POSTGRES_PASSWORD)" "current"
OMK_RESTORE_ENV_FROM="$BK" restore_env_backup "$TMP/r1" bench >/dev/null
ok "restore missing backup is no-op" '[[ ! -f "$TMP/r1/bench.env" ]]'
( unset OMK_RESTORE_ENV_FROM; restore_env_backup "$TMP/none" llm ); ok "restore unset is no-op" '[[ ! -e "$TMP/none/.env" ]]'

# ── PM2 dump 검사: 이 환경의 앱이 저장돼 있을 때만 pm2 save 를 한다 ──
export PM2_HOME="$TMP/pm2"; mkdir -p "$PM2_HOME"
printf '[{"name":"other-app"},{"name":"openmake-llm-staging"}]' > "$PM2_HOME/dump.pm2"
# dump 판독은 node 로 한다(설치본에는 install.sh 가 항상 깔아 둔다) — 맨 컨테이너처럼 node 가 없으면 건너뛴다.
if has node; then ok "dump has env app" 'pm2_dump_has_any "$(pm2_names staging)"'; else echo "SKIP dump has env app (node 없음)"; fi
ok "dump lacks other env"  '! pm2_dump_has_any "$(pm2_names qa)"'
rm -f "$PM2_HOME/dump.pm2"; ok "no dump → false" '! pm2_dump_has_any "$(pm2_names staging)"'
unset PM2_HOME

# ── dev 호스트: CORS_ORIGINS 에 로컬 API origin(네이티브 앱용)과 호스트별 웹·API origin 을 더한다(멱등, 기존 값 보존) ──
eq "csv union keeps order" "$(csv_union "a,b" "b,c")" "a,b,c"
eq "csv union empty left"  "$(csv_union "" "x,y")" "x,y"
DL="$TMP/devllm"; mkdir -p "$DL"; printf 'PORT=52417\nOMK_WEB_PORT=3010\nCORS_ORIGINS=http://localhost:3010\n' > "$DL/.env"
dev_apply_hosts "$DL" ""
eq "no hosts adds local api origins" "$(dotenv_get "$DL/.env" CORS_ORIGINS)" "http://localhost:3010,http://localhost:52417,http://127.0.0.1:52417"
ok "no hosts writes no OMK_DEV_HOSTS" '! grep -q "^OMK_DEV_HOSTS=" "$DL/.env"'
C0="$(dotenv_get "$DL/.env" CORS_ORIGINS)"; dev_apply_hosts "$DL" ""
eq "no hosts idempotent"    "$(dotenv_get "$DL/.env" CORS_ORIGINS)" "$C0"
dev_apply_hosts "$DL" "stage-box,100.1.2.3"
eq "cors gets host origins" "$(dotenv_get "$DL/.env" CORS_ORIGINS)" "http://localhost:3010,http://localhost:52417,http://127.0.0.1:52417,http://stage-box:3010,http://stage-box:52417,http://100.1.2.3:3010,http://100.1.2.3:52417"
eq "hosts remembered"       "$(dotenv_get "$DL/.env" OMK_DEV_HOSTS)" "stage-box,100.1.2.3"
C1="$(dotenv_get "$DL/.env" CORS_ORIGINS)"; dev_apply_hosts "$DL" "stage-box,100.1.2.3"
eq "cors idempotent"        "$(dotenv_get "$DL/.env" CORS_ORIGINS)" "$C1"
dev_apply_hosts "$DL" ""
eq "no hosts adds no host origins" "$(dotenv_get "$DL/.env" CORS_ORIGINS)" "$C1"
eq "no hosts keeps remembered hosts" "$(dotenv_get "$DL/.env" OMK_DEV_HOSTS)" "stage-box,100.1.2.3"
DL2="$TMP/devllm2"; mkdir -p "$DL2"; printf 'PORT=52418\nCORS_ORIGINS=https://x.example,http://127.0.0.1:52418\n' > "$DL2/.env"
dev_apply_hosts "$DL2" ""
eq "local api origins keep existing" "$(dotenv_get "$DL2/.env" CORS_ORIGINS)" "https://x.example,http://127.0.0.1:52418,http://localhost:52418"
DL3="$TMP/devllm3"; mkdir -p "$DL3"; printf 'PORT=52419\n' > "$DL3/.env"
dev_apply_hosts "$DL3" ""
eq "local api origins on empty cors" "$(dotenv_get "$DL3/.env" CORS_ORIGINS)" "http://localhost:52419,http://127.0.0.1:52419"

# ── .env 읽기/쓰기 ──
F="$TMP/a.env"; printf 'A=1\nB="two words"\n# C=no\nD=x=y\n' > "$F"
eq "get plain"   "$(dotenv_get "$F" A)" "1"
eq "get quoted"  "$(dotenv_get "$F" B)" "two words"
eq "get comment" "$(dotenv_get "$F" C)" ""
eq "get with ="  "$(dotenv_get "$F" D)" "x=y"
dotenv_set "$F" A 2;            eq "set replace" "$(dotenv_get "$F" A)" "2"
dotenv_set "$F" E "http://h:1/p"; eq "set append" "$(dotenv_get "$F" E)" "http://h:1/p"
dotenv_ensure "$F" A 9;         eq "ensure keeps" "$(dotenv_get "$F" A)" "2"
dotenv_ensure "$F" G 7;         eq "ensure adds"  "$(dotenv_get "$F" G)" "7"
ok "gen_secret: openssl 이 있으면 48자리 16진수" '! has openssl || [[ "$(gen_secret)" =~ ^[0-9a-f]{48}$ ]]'
ok "gen_secret: openssl 이 없어도 48자리 16진수로, 성공으로 끝난다" '( set -o pipefail; has() { return 1; }; s="$(gen_secret)" && [[ "$s" =~ ^[0-9a-f]{48}$ && "$s" != "$(gen_secret)" ]] )'
# 키 만들기 — 읽기가 모자라거나 실패하면 아무것도 적지 않는다
secret_case() { # $1=openssl 이 있는가 $2=나온 글 $3=끝 코드 → "끝 코드|낸 글|적힌 값"
    ( HAVE="$1" OUT="$2" RC="$3" W="$TMP/secret.env"; : > "$W"
      has() { [[ "$HAVE" == yes ]]; }
      openssl() { printf '%s\n' "$OUT"; return "$RC"; }
      tr() { cat >/dev/null; printf '%s' "$OUT"; return "$RC"; }   # od 쪽은 마지막 단계에서 바꾼다
      rc=0; s="$(gen_secret)" || rc=$?
      dotenv_ensure_secret "$W" K sk- || rc="$rc,$?"
      printf '%s|%s|%s' "$rc" "$s" "$(cat "$W")" )
}
HEX48="0123456789abcdef0123456789abcdef0123456789abcdef"
for have in yes no; do
    eq "secret($have): 온전하면 적는다" "$(secret_case $have "$HEX48" 0)" "0|$HEX48|K=sk-$HEX48"
    eq "secret($have): 모자라면 적지 않는다" "$(secret_case $have "${HEX48:0:46}" 0)" "1,1||"
    eq "secret($have): 비었으면 적지 않는다" "$(secret_case $have "" 0)" "1,1||"
    eq "secret($have): 다른 글이면 적지 않는다" "$(secret_case $have "${HEX48:0:47}x" 0)" "1,1||"
    eq "secret($have): 넘치면 적지 않는다" "$(secret_case $have "${HEX48}0" 0)" "1,1||"
    eq "secret($have): 온전해 보여도 실패로 끝나면 적지 않는다" "$(secret_case $have "$HEX48" 3)" "1,1||"
done
eq "searxng: 키를 만들지 못하면 설정 파일을 쓰지 않는다" "$( ( gen_secret() { return 1; }; searxng_write_settings "$TMP/none.yml" ) && echo ok || echo no)|$([[ -e "$TMP/none.yml" ]] && echo file)" "no|"
printf 'K=mine\n' > "$TMP/secret.env"; ( gen_secret() { return 1; }; dotenv_ensure_secret "$TMP/secret.env" K )
eq "secret: 있는 값은 그대로 두고 만들지 않는다" "$?|$(cat "$TMP/secret.env")" "0|K=mine"
# od 가 도중에 실패하면 앞부분이 온전해 보이고 tr 이 성공해도 실패다
eq "secret: od 의 실패는 tr 이 성공해도 실패다" "$( ( set -o pipefail; has() { return 1; }; function /usr/bin/od { printf ' %s\n' "$HEX48"; return 1; }; gen_secret ); echo "|$?")" "|1"
# 값은 어느 명령의 인자에도, 환경에도, 화면에도 나오지 않는다(바꾸기·새로 붙이기·키 만들기)
printf 'Z0=0\nK=old\nK=twice\nZ=1' > "$TMP/secret.env"; : > "$TMP/secret.seen"
SAID="$( ( for c in awk sed grep mv mktemp touch tr cat cp env; do eval "$c() { { printf '%s\n' \"$c \$*\"; command env; } >> '$TMP/secret.seen'; command $c \"\$@\"; }"; done
    gen_secret() { printf 's3cret-made'; }
    dotenv_set "$TMP/secret.env" K 's3cret\n&"x y"=1 $HOME `id` *'; dotenv_set "$TMP/secret.env" NEW s3cret-new; dotenv_ensure_secret "$TMP/secret.env" MADE sk- ) 2>&1 )"
eq "dotenv_set: 바꾼 값은 글자 그대로고 나머지 줄도 그대로다" "$(cat "$TMP/secret.env")" 'Z0=0
K=s3cret\n&"x y"=1 $HOME `id` *
Z=1
NEW=s3cret-new
MADE=sk-s3cret-made'
eq "dotenv_set: 값이 명령의 인자·환경과 화면에 없다" "$SAID|$(grep -c '^mv ' "$TMP/secret.seen")|$(grep -c s3cret "$TMP/secret.seen")" "|1|0"
# 같은 키가 여럿이면 하나로 만든다 — 마지막이 비었어도 적은 값이 읽힌다. 끝에 줄바꿈이 없어도 앞 줄에 붙지 않는다
DS="$TMP/ds"; mkdir -p "$DS"; printf 'K=a\nB=1\nK=' > "$DS/.env"; dotenv_ensure "$DS/.env" K made; dotenv_ensure "$DS/.env" K again
eq "dotenv_set: 마지막 중복이 비었으면 만든 값이 읽히고 다시 만들지 않는다" "$(dotenv_get "$DS/.env" K)|$(tr '\n' ' ' < "$DS/.env")" "made|K=made B=1 "
printf 'B=1' > "$DS/.env"; dotenv_set "$DS/.env" K v; eq "dotenv_set: 끝에 줄바꿈이 없는 파일에 붙이기" "$(dotenv_get "$DS/.env" B)|$(dotenv_get "$DS/.env" K)" "1|v"
: > "$DS/.env"; dotenv_set "$DS/.env" K v; eq "dotenv_set: 빈 파일에 붙이기" "$(cat "$DS/.env")" "K=v"
# 쓰기·옮기기가 실패하거나 도중에 끊겨도 쓰던 파일은 그대로고 비밀이 든 임시 파일은 남지 않는다
dotenv_broken() { # $1=어디서 $2…=부를 것 → "실패했나|파일 그대로|남은 파일"
    printf 'A=1\nK=old\nB=2\nK=x\n' > "$DS/.env"; local was how="$1" rc; was="$(cksum < "$DS/.env")"; shift
    ( case "$how" in
        write) printf() { [[ "$2" != B=* ]] || return 1; builtin printf "$@"; } ;;
        move) mv() { return 1; } ;;
        make) mktemp() { return 1; } ;;
        *) printf() { [[ "$2" != B=* ]] || sh -c "kill -$how \$PPID"; builtin printf "$@"; } ;;
      esac
      "$@" ) >/dev/null 2>&1; rc=$?
    printf '%s|%s|%s' "$([[ "$rc" != 0 ]] && echo 실패)" "$([[ "$(cksum < "$DS/.env")" == "$was" ]] && echo 그대로)" "$(ls -A "$DS" | tr '\n' ' ')"
}
for how in write move make TERM INT HUP; do
    eq "dotenv_set: $how 에서 멈추면 원본 그대로, 임시 파일 없음" "$(dotenv_broken "$how" dotenv_set "$DS/.env" K s3cret)" "실패|그대로|.env "
    eq "dotenv_unset: $how 에서 멈추면 원본 그대로, 임시 파일 없음" "$(dotenv_broken "$how" dotenv_unset "$DS/.env" K)" "실패|그대로|.env "
done
# 키를 만들지 못하면 부르는 쪽은 띄우지 않고 설치를 이어 간다
GS="$TMP/gs"; mkdir -p "$GS/scripts/vllm" "$(litellm_dir gs)/venv/bin"; printf 'model_list: []\n' > "$GS/scripts/vllm/litellm.config.yaml"
printf '#!/bin/sh\n' > "$(litellm_dir gs)/venv/bin/litellm"; chmod 755 "$(litellm_dir gs)/venv/bin/litellm"; printf 'OMK_ARTIFACT_VIEWER=1\nPORT=%s\n' "$VIEWER_API_PORT" > "$GS/.env"
secret_callers() { # $1=키를 만드는가 → "끝 코드|띄운 것"
    ( R="$GS/runs"; : > "$R"; [[ "$1" == yes ]] || gen_secret() { return 1; }
      litellm_venv_sync() { :; }; litellm_pm2_start() { echo litellm >> "$R"; }; curl() { printf 200; }; docker() { :; }
      viewer_data_dir() { printf '%s' "$GS/data"; }; viewer_vendor_sync() { :; }; viewer_compose() { echo viewer >> "$R"; }
      litellm_ensure "$GS" gs >/dev/null 2>&1; a=$?; viewer_ensure "$GS" >/dev/null 2>&1; printf '%s%s|%s' "$a" "$?" "$(tr '\n' ' ' < "$R")" )
}
eq "secret: 만들지 못하면 LiteLLM 과 뷰어를 띄우지 않고 이어 간다" "$(secret_callers no)|$(grep -cE 'SIGNING_KEY|VIEWER_ENABLED|LLM_API_KEY' "$GS/.env")|$(grep -c MASTER_KEY "$(litellm_dir gs)/litellm.env")" "00||0|0"
eq "secret: 만들면 둘 다 띄운다" "$(secret_callers yes)" "00|litellm viewer "
eq "no duplicate keys" "$(grep -c '^A=' "$F")" "1"
eq "others untouched"  "$(dotenv_get "$F" D)" "x=y"

# ── llm 포트 해석 (install.sh 규칙: OMK_WEB_PORT 없으면 OMK_APP_URL 끝 포트) ──
L="$OMK_ROOT/staging/llm"; mkdir -p "$L"
printf 'PORT=52417\nOMK_APP_URL=http://localhost:3010\nPOSTGRES_PORT=5433\n' > "$L/.env"
eq "api port"          "$(llm_api_port "$L")" "52417"
eq "web port from url" "$(llm_web_port "$L")" "3010"
eq "defaults"          "$(llm_api_port "$TMP/none")|$(llm_web_port "$TMP/none")" "52416|3000"
PORT_LLM="$TMP/web-ports"; mkdir -p "$PORT_LLM"
printf 'OMK_WEB_PORT=invalid\nOMK_APP_URL=https://[::1]:8443/work:9999\n' > "$PORT_LLM/.env"
eq "web port from URL authority, not path" "$(llm_web_port "$PORT_LLM")" "8443"
printf 'OMK_WEB_PORT=65536\nOMK_APP_URL=https://example.org/work:9999\n' > "$PORT_LLM/.env"
eq "invalid web port and numeric path fall back to default" "$(llm_web_port "$PORT_LLM")" "3000"

# ── bench .env: 짝 맞는 값만 채우고, 재실행해도 포트가 안 바뀐다 ──
B="$OMK_ROOT/staging/bench"; mkdir -p "$B"
P1="$(bench_ensure_env "$B" staging 52417 3010 1)"
ok "bench port numeric >= base" "[[ '$P1' =~ ^[0-9]+$ && $P1 -ge $OMKB_PORT_BASE ]]"
eq "bench base url"  "$(dotenv_get "$B/.env" OMK_BASE_URL)"  "http://localhost:52417/api/v1"
eq "bench web port"  "$(dotenv_get "$B/.env" OMK_WEB_PORT)"  "3010"
eq "bench instance"  "$(dotenv_get "$B/.env" OMKB_INSTANCE)" "staging"
eq "bench auth"      "$(dotenv_get "$B/.env" OMKB_AUTH)"     "openmake"
eq "bench log dir"   "$(dotenv_get "$B/.env" OMKB_LOG_DIR)"  "$OMK_ROOT/staging/logs"
dotenv_set "$B/.env" OMK_API_KEY "omk_live_keep"
P2="$(bench_ensure_env "$B" staging 52417 3010 1)"
eq "bench port stable" "$P2" "$P1"
eq "bench key kept"    "$(dotenv_get "$B/.env" OMK_API_KEY)" "omk_live_keep"
BO="$OMK_ROOT/online/bench"; mkdir -p "$BO"; bench_ensure_env "$BO" online 52416 3000 1 >/dev/null
eq "online has no instance key" "$(dotenv_get "$BO/.env" OMKB_INSTANCE)" ""
BD="$TMP/devbench"; mkdir -p "$BD"; bench_ensure_env "$BD" dev 52417 3010 0 >/dev/null
eq "dev has no auth" "$(dotenv_get "$BD/.env" OMKB_AUTH)" ""

# ── 프록시 렌더링: 템플릿의 {{…}} 가 .env 값으로 전부 치환된다 ──
proxy_render staging >/dev/null
OUT="$OMK_ROOT/caddy/caddy.d/staging.caddy"
ok "render file exists"   "[[ -f '$OUT' ]]"
ok "no placeholders left" "! grep -q '{{' '$OUT'"
ok "api upstream"         "grep -q 'reverse_proxy /api/\* localhost:52417' '$OUT'"
ok "generated upstream"   "grep -q 'reverse_proxy /generated/\* localhost:52417' '$OUT'"
ok "web upstream"         "grep -q 'reverse_proxy localhost:3010' '$OUT'"
PP="$(dotenv_get "$L/.env" OMK_PROXY_PORT)"
ok "proxy port recorded"  "[[ '$PP' =~ ^[0-9]+$ && $PP -ge $OMK_PROXY_PORT_BASE ]]"
ok "site address"         "grep -q '^:$PP {' '$OUT'"
eq "proxy dir recorded"   "$(dotenv_get "$L/.env" OMK_PROXY_DIR)" "$OMK_ROOT/caddy"
ok "root Caddyfile imports" "grep -q 'import $OMK_ROOT/caddy/caddy.d/\*.caddy' '$OMK_ROOT/caddy/Caddyfile'"
proxy_render staging >/dev/null
eq "proxy port stable" "$(dotenv_get "$L/.env" OMK_PROXY_PORT)" "$PP"
proxy_remove staging >/dev/null
ok "proxy remove" "[[ ! -f '$OUT' ]]"

# ── 운영 구성 옵션 (install_mac.sh 가 켠다) — 네트워크·docker·PM2 는 스텁 ──
ok "root Caddyfile skip_install_trust" "grep -q 'skip_install_trust' '$OMK_ROOT/caddy/Caddyfile'"
OL="$OMK_ROOT/opsenv/llm"; mkdir -p "$OL/scripts/setup/profiles"
cp "$HERE/../setup/profiles/ops-features.env" "$OL/scripts/setup/profiles/"
printf 'LOG_LEVEL=debug\nDEFAULT_ADMIN_EMAIL=admin@example.com\nCORS_ORIGINS=http://localhost:3000\nPORT=52416\nOMK_WEB_PORT=3000\n' > "$OL/.env"
scraper_venv_ensure() { dotenv_set "$1" SCRAPER_PYTHON_BIN "/stub/python3"; }   # 실제 uv 설치 대신
ops_profile_apply "$OL" opsenv >/dev/null
eq "profile: 기존 값 존중"       "$(dotenv_get "$OL/.env" LOG_LEVEL)" "debug"
eq "profile: 기능 플래그 추가"   "$(dotenv_get "$OL/.env" TASK_SANDBOX_ENABLED)" "true"
eq "profile: JSON 값 보존"       "$(dotenv_get "$OL/.env" LLM_REASONING_EFFORTS_JSON)" '{"qwen3.8":["low","medium","xhigh"],"bai:glm-5.3":["low","high"]}'
eq "profile: 표시"               "$(dotenv_get "$OL/.env" OMK_OPS_PROFILE)" "1"
eq "profile: 작업 공간"          "$(dotenv_get "$OL/.env" TASK_SANDBOX_ROOT)" "$OMK_ROOT/opsenv/task-workspaces"
eq "profile: 스크래퍼"           "$(dotenv_get "$OL/.env" SCRAPER_PYTHON_BIN)" "/stub/python3"
if has node; then
    ok "vapid: 공개키 87자"  "[[ \$(dotenv_get '$OL/.env' VAPID_PUBLIC_KEY | wc -c) -eq 87 ]]"
    ok "vapid: 개인키 43자"  "[[ \$(dotenv_get '$OL/.env' VAPID_PRIVATE_KEY | wc -c) -eq 43 ]]"
    eq "vapid: subject"      "$(dotenv_get "$OL/.env" VAPID_SUBJECT)" "mailto:admin@example.com"
fi
N1="$(grep -c '' "$OL/.env")"; ops_profile_apply "$OL" opsenv >/dev/null
eq "profile: 재실행 멱등" "$(grep -c '' "$OL/.env")" "$N1"
eq "profile: 중복 키 없음" "$(grep -oE '^[A-Z_0-9]+=' "$OL/.env" | sort | uniq -d | tr -d '\n')" ""
dotenv_set "$OL/.env" OMK_RUNTIME_IMAGES off; OPS_CHANGED=0; ops_sandbox_guard "$OL" >/dev/null
eq "sandbox guard: 이미지 없으면 끔" "$(dotenv_get "$OL/.env" TASK_SANDBOX_ENABLED)|$(dotenv_get "$OL/.env" ARTIFACT_EXPORT_ENABLED)|$OPS_CHANGED" "false|false|1"

dgx_http_code() { printf '200'; }
dgx_apply "$OL" opsenv 192.168.0.50 vkey >/dev/null
eq "dgx: 기본 모델"   "$(dotenv_get "$OL/.env" LLM_DEFAULT_MODEL)" "qwen3.8-flash-next"
eq "dgx: tokenize"    "$(dotenv_get "$OL/.env" LLM_TOKENIZE_URL)|$(dotenv_get "$OL/.env" LLM_TOKENIZE_API_KEY)" "http://192.168.0.50:8002/tokenize|vkey"
eq "dgx: metrics"     "$(dotenv_get "$OL/.env" VLLM_METRICS_URLS)" "http://192.168.0.50:8002/metrics,http://192.168.0.50:8003/metrics"
eq "dgx: 음악 주소"   "$(dotenv_get "$(litellm_dir opsenv)/litellm.env" ACESTEP_CHAT_URL)" "http://192.168.0.50:8005/v1/chat/completions"
dotenv_set "$OL/.env" SSRF_ALLOWED_HOSTS "a.internal"; dgx_apply "$OL" opsenv 192.168.0.50 vkey >/dev/null
eq "dgx: SSRF 합집합" "$(dotenv_get "$OL/.env" SSRF_ALLOWED_HOSTS)" "a.internal,192.168.0.50"
ok "dgx: 연결 요약"   "[[ '$DGX_LINE' == *'채팅 :8002=200'* ]]"
# DGX 모델 ID — 명시(OMK_DGX_MODEL) > 이 환경 litellm.env 에 기억된 값 > 기본값. 앱 기본 모델과 게이트웨이가 같은 값을 받는다.
DL="$(litellm_dir opsenv)/litellm.env"
eq "dgx: 기본값 기억"           "$(dotenv_get "$DL" OMK_DGX_MODEL)" "qwen3.8-flash-next"
( OMK_DGX_MODEL=chat-next-32b dgx_apply "$OL" opsenv 192.168.0.50 vkey >/dev/null )
eq "dgx: 명시한 모델 → 앱·게이트웨이" "$(dotenv_get "$OL/.env" LLM_DEFAULT_MODEL)|$(dotenv_get "$DL" OMK_DGX_MODEL)" "chat-next-32b|chat-next-32b"
dgx_apply "$OL" opsenv 192.168.0.50 vkey >/dev/null
eq "dgx: 다시 설치해도 기억된 모델 유지" "$(dotenv_get "$OL/.env" LLM_DEFAULT_MODEL)|$(dotenv_get "$DL" OMK_DGX_MODEL)" "chat-next-32b|chat-next-32b"
mkdir -p "$OL/scripts/vllm"; cp "$RC" "$OL/scripts/vllm/"
for bad in 'x;id' 'gpt-3.5-turbo'; do
    ( OMK_DGX_MODEL="$bad" dgx_apply "$OL" opsenv 192.168.0.50 vkey >/dev/null 2>&1 ); rc=$?
    eq "dgx: 거부($bad) — 실패·값 그대로" "$rc|$(dotenv_get "$OL/.env" LLM_DEFAULT_MODEL)|$(dotenv_get "$DL" OMK_DGX_MODEL)" "2|chat-next-32b|chat-next-32b"
done
( OMK_DGX_MODEL=qwen3.8-flash-next dgx_apply "$OL" opsenv 192.168.0.50 vkey >/dev/null )
eq "dgx: 기본값을 명시하면 되돌린다" "$(dotenv_get "$OL/.env" LLM_DEFAULT_MODEL)|$(dotenv_get "$DL" OMK_DGX_MODEL)" "qwen3.8-flash-next|qwen3.8-flash-next"
# 감지 함수는 scripts/lib/dgx-model.sh 에 있다 — omk.sh 를 source 하면 함께 보인다(openmake_llm.sh deploy 도 같은 파일을 쓴다).
ok "dgx lib: source 뒤 감지 함수·옛 이름 상수" 'declare -F dgx_resolve_model >/dev/null && [[ "$OMK_DGX_LEGACY_MODEL" == qwen3.8-flash-next ]]'
# vLLM 서빙 이름 자동 감지 — curl 은 가짜(실제 네트워크 없음). 본문은 실제 vLLM /v1/models 형식(permission[].id=modelperm-…).
vm_body() { # $@=served id → vLLM /v1/models 본문
    local i out='' sep=''
    local id parent
    for i in "$@"; do   # name@parent = LoRA 어댑터(vLLM 은 parent 에 기본 모델 이름을 넣는다)
        id="${i%%@*}"; parent=null; [[ "$i" != *@* ]] || parent="\"${i#*@}\""
        out="$out$sep{\"id\":\"$id\",\"object\":\"model\",\"created\":1,\"owned_by\":\"vllm\",\"root\":\"/models/x-fp4-local\",\"parent\":$parent,\"max_model_len\":262144,\"permission\":[{\"id\":\"modelperm-$id\",\"object\":\"model_permission\",\"group\":null}]}"; sep=','
    done
    printf '{"object":"list","data":[%s]}' "$out"
}
vm_fake() { # $1=served(공백 구분) | - (미도달) | raw:<본문> — 이 하위 셸에서만 curl 을 바꾼다
    case "$1" in -) VM_BODY=""; VM_CODE=000 ;; code:*) VM_BODY=""; VM_CODE="${1#code:}" ;; raw:*) VM_BODY="${1#raw:}"; VM_CODE=200 ;; *) VM_BODY="$(vm_body $1)"; VM_CODE=200 ;; esac
    curl() { [[ -z "${VM_MARK:-}" ]] || : > "$VM_MARK"; printf '%s\n%s' "$VM_BODY" "$VM_CODE"; }
}
vm() { # $1=served … 나머지=명령 → "출력|rc"
    local sv="$1"; shift
    ( vm_fake "$sv"; out="$( ( "$@" ) 2>/dev/null )"; printf '%s|%s' "$out" "$?" )
}
eq "vllm 감지: 새 이름 하나 → 정식"          "$(vm 'qwen3.8-flash-next chat-new' dgx_resolve_model http://v k '' '')" "chat-new served|0"
eq "vllm 감지: 옛·호환 이름뿐 → 옛 이름"      "$(vm 'qwen3.8-flash-next gpt-3.5-turbo' dgx_resolve_model http://v k '' '')" "qwen3.8-flash-next served|0"
eq "vllm 감지: 후보 둘 이상 → 중단"           "$(vm 'qwen3.8-flash-next a-1 b-1' dgx_resolve_model http://v k '' '')" "|2"
eq "vllm 감지: 명시값이 served 에 있음"        "$(vm 'qwen3.8-flash-next a-1' dgx_resolve_model http://v k a-1 '')" "a-1 explicit|0"
eq "vllm 감지: 명시값이 served 에 없음 → 중단" "$(vm 'qwen3.8-flash-next a-1' dgx_resolve_model http://v k zz-9 '')" "|2"
eq "vllm 감지: 미도달 → 기억값"              "$(vm - dgx_resolve_model http://v k '' mem-1)" "mem-1 fallback|0"
eq "vllm 감지: 미도달·기억값 없음 → 옛 이름"  "$(vm - dgx_resolve_model http://v k '' '')" "qwen3.8-flash-next fallback|0"
eq "vllm 감지: 명시값 + 미도달 → 명시값"      "$(vm - dgx_resolve_model http://v k a-1 mem-1)" "a-1 fallback|0"
eq "vllm 감지: 쓸 수 없는 서빙 이름 → 중단"   "$(vm 'qwen3.8-flash-next bad:id' dgx_resolve_model http://v k '' '')" "|2"
eq "vllm 목록: id 만(modelperm 제외)"         "$(vm 'qwen3.8-flash-next chat-new' dgx_served_models http://v/ k)" "$(printf 'qwen3.8-flash-next\nchat-new')|0"
eq "vllm 목록: 빈 JSON → 미도달(코드 출력)"    "$(vm 'raw:{}' dgx_served_models http://v k)" "200|1"
eq "vllm 목록: HTML 오류 페이지 → 미도달"      "$(vm 'raw:<html>bad gateway</html>' dgx_served_models http://v k)" "200|1"
eq "vllm 목록: 401 → 미도달(코드 출력)"        "$(vm code:401 dgx_served_models http://v k)" "401|1"
eq "vllm 목록: LoRA 어댑터(parent 있음) 제외"   "$(vm 'qwen3.8-flash-next chat-new jev-decision@qwen3.8-flash-next' dgx_served_models http://v k)" "$(printf 'qwen3.8-flash-next\nchat-new')|0"
eq "vllm 감지: 어댑터만 더 있음 → 옛 이름"      "$(vm 'qwen3.8-flash-next jev-decision@qwen3.8-flash-next' dgx_resolve_model http://v k '' '')" "qwen3.8-flash-next served|0"
eq "vllm 감지: 새 이름 + 어댑터 → 새 이름"      "$(vm 'chat-new qwen3.8-flash-next jev-decision@chat-new' dgx_resolve_model http://v k '' '')" "chat-new served|0"
eq "vllm 감지: config 의 다른 이름은 후보 아님"  "$(vm 'qwen3.8-flash-next jev-decision chat-new' dgx_resolve_model http://v k '' '' 0 "$RC")" "chat-new served|0"
eq "vllm 감지: 고정된 기억값 유지"             "$(vm 'qwen3.8-flash-next chat-new' dgx_resolve_model http://v k '' qwen3.8-flash-next 1)" "qwen3.8-flash-next pinned|0"
eq "vllm 감지: auto 는 고정을 풀고 감지"        "$(vm 'qwen3.8-flash-next chat-new' dgx_resolve_model http://v k auto qwen3.8-flash-next 1)" "chat-new served|0"
eq "vllm 감지: 고정값이 서빙 안 됨 → 중단"      "$(vm 'chat-new' dgx_resolve_model http://v k '' old-pin 1)" "|2"
ok "vllm 감지: 미도달 경고에 HTTP 코드"         'grep -q "HTTP 401" <<<"$( vm_fake code:401; dgx_resolve_model http://v k "" "" 2>&1 >/dev/null )"'
ok "vllm 감지: 경고·로그에 키가 없다"           '! grep -q sekret-k <<<"$( vm_fake code:401; dgx_resolve_model http://v sekret-k "" "" 2>&1 )"'
# 설치: --dgx-host 실행의 사전 검사가 OMK_DGX_MODEL 을 감지값으로 확정하고 dgx_apply 가 두 파일에 쓴다.
VD="$TMP/vd"; mkdir -p "$VD/scripts/vllm"; cp "$RC" "$VD/scripts/vllm/"; printf 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' > "$VD/.env"
( vm_fake 'qwen3.8-flash-next chat-new'; OMK_DGX_MODEL=""; dgx_preflight "$VD" vd 1 "" "" http://v k >/dev/null 2>&1 && dgx_apply "$VD" vd 192.0.2.1 k >/dev/null 2>&1 ); rc=$?
eq "vllm 감지: 설치가 앱·게이트웨이에 감지값(고정 아님)" "$rc|$(dotenv_get "$VD/.env" LLM_DEFAULT_MODEL)|$(dotenv_get "$(litellm_dir vd)/litellm.env" OMK_DGX_MODEL)|$(dotenv_get "$(litellm_dir vd)/litellm.env" OMK_DGX_MODEL_PINNED)" "0|chat-new|chat-new|0"
( vm_fake 'qwen3.8-flash-next chat-new'; OMK_DGX_MODEL=qwen3.8-flash-next; dgx_preflight "$VD" vd 1 "" "" http://v k >/dev/null 2>&1 && dgx_apply "$VD" vd 192.0.2.1 k >/dev/null 2>&1 ); rc=$?
eq "vllm 감지: 설치 명시값은 고정"                 "$rc|$(dotenv_get "$VD/.env" LLM_DEFAULT_MODEL)|$(dotenv_get "$(litellm_dir vd)/litellm.env" OMK_DGX_MODEL_PINNED)" "0|qwen3.8-flash-next|1"
( vm_fake 'qwen3.8-flash-next chat-new'; OMK_DGX_MODEL=""; dgx_preflight "$VD" vd 1 "" "" http://v k >/dev/null 2>&1 && dgx_apply "$VD" vd 192.0.2.1 k >/dev/null 2>&1 ); rc=$?
eq "vllm 감지: 고정 뒤 재설치도 고정값 유지"        "$rc|$(dotenv_get "$VD/.env" LLM_DEFAULT_MODEL)|$(dotenv_get "$(litellm_dir vd)/litellm.env" OMK_DGX_MODEL_PINNED)" "0|qwen3.8-flash-next|1"
printf 'OMK_DGX_MODEL=chat-new\nOMK_DGX_MODEL_PINNED=0\n' > "$(litellm_dir vd)/litellm.env"
( vm_fake -; OMK_DGX_MODEL=qwen3.8-flash-next; dgx_preflight "$VD" vd 1 "" "" http://v k >/dev/null 2>&1 && dgx_apply "$VD" vd 192.0.2.1 k >/dev/null 2>&1 ); rc=$?
eq "vllm 감지: 미도달이어도 설치 명시값은 고정"     "$rc|$(dotenv_get "$VD/.env" LLM_DEFAULT_MODEL)|$(dotenv_get "$(litellm_dir vd)/litellm.env" OMK_DGX_MODEL_PINNED)" "0|qwen3.8-flash-next|1"
# 업데이트: DGX 를 쓰는 환경(QWEN_VLLM_API_BASE)이면 vLLM 이름으로 두 파일을 함께 맞춘다 — 아니면 아무것도 바꾸지 않는다.
US="$TMP/us"; mkdir -p "$US/scripts/vllm" "$(litellm_dir us)"; cp "$RC" "$US/scripts/vllm/"; USL="$(litellm_dir us)/litellm.env"
us_run() { # $1=.env $2=litellm.env $3=served(- 미도달) [$4=OMK_DGX_MODEL] → rc|동기화 표시|앱값|게이트웨이값|curl 호출|파일 그대로
    printf '%b' "$1" > "$US/.env"; printf '%b' "$2" > "$USL"; rm -f "$TMP/us.mark"
    local before out; before="$(cat "$US/.env" "$USL" | cksum)"
    # shellcheck disable=SC2034  # dgx_update_sync 가 OMK_DGX_MODEL 을 읽는다
    out="$( vm_fake "$3"; VM_MARK="$TMP/us.mark"; OMK_DGX_MODEL="${4:-}"; ( { dgx_update_sync "$US" us && dgx_update_apply "$US" us; } >/dev/null 2>&1; printf 'f%s' "$DGX_SYNC_CHANGED" ); printf '|%s' "$?" )"
    printf '%s|%s|%s|%s|%s' "${out##*|}" "${out%%|*}" "$(dotenv_get "$US/.env" LLM_DEFAULT_MODEL)" "$(dotenv_get "$USL" OMK_DGX_MODEL)" \
        "$([[ -f "$TMP/us.mark" ]] && echo curl || echo nocurl)|$([[ "$(cat "$US/.env" "$USL" | cksum)" == "$before" ]] && echo same || echo changed)"
}
UB='QWEN_VLLM_API_BASE=http://v/v1\nVLLM_API_KEY=k\n'
eq "update sync: 옛 이름·무기록 → 두 파일 새 이름"  "$(us_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' "$UB" 'qwen3.8-flash-next chat-new')" "0|f1|chat-new|chat-new|curl|changed"
eq "update sync: 이미 맞음 → 무변경"              "$(us_run 'LLM_DEFAULT_MODEL=chat-new\n' "${UB}OMK_DGX_MODEL=chat-new\n" 'qwen3.8-flash-next chat-new')" "0|f0|chat-new|chat-new|curl|same"
eq "update sync: 앱 기본값이 DGX 이름 아님 → 중단"  "$(us_run 'LLM_DEFAULT_MODEL=foreign-1\n' "$UB" 'qwen3.8-flash-next chat-new')" "2||foreign-1||curl|same"
eq "update sync: DGX 아님(QWEN 주소 없음) → 건너뜀" "$(us_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' 'OMK_UPSTREAM_MODEL=up-1\n' 'qwen3.8-flash-next chat-new')" "0|f0|qwen3.8-flash-next||nocurl|same"
eq "update sync: OMK_LITELLM=off → 건너뜀"        "$(us_run 'OMK_LITELLM=off\nLLM_DEFAULT_MODEL=qwen3.8-flash-next\n' "$UB" 'qwen3.8-flash-next chat-new')" "0|f0|qwen3.8-flash-next||nocurl|same"
eq "update sync: 감지값 = 업스트림 → 중단"         "$(us_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' "${UB}OMK_UPSTREAM_MODEL=chat-new\n" 'qwen3.8-flash-next chat-new')" "2||qwen3.8-flash-next||curl|same"
eq "update sync: 미도달 → 그대로(가드가 판정)"     "$(us_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' "$UB" -)" "0|f0|qwen3.8-flash-next||curl|same"
eq "update sync: 명시값으로 되돌리기"              "$(us_run 'LLM_DEFAULT_MODEL=chat-new\n' "${UB}OMK_DGX_MODEL=chat-new\n" 'qwen3.8-flash-next chat-new' qwen3.8-flash-next)" "0|f1|qwen3.8-flash-next|qwen3.8-flash-next|curl|changed"
eq "update sync: 명시값이 앱 외부 기본값도 바꿈"    "$(us_run 'LLM_DEFAULT_MODEL=foreign-1\n' "$UB" 'qwen3.8-flash-next chat-new' chat-new)" "0|f1|chat-new|chat-new|curl|changed"
eq "update sync: 되돌린 값은 고정으로 기록"         "$(us_run 'LLM_DEFAULT_MODEL=chat-new\n' "${UB}OMK_DGX_MODEL=chat-new\n" 'qwen3.8-flash-next chat-new' qwen3.8-flash-next)|$(dotenv_get "$USL" OMK_DGX_MODEL_PINNED)" "0|f1|qwen3.8-flash-next|qwen3.8-flash-next|curl|changed|1"
eq "update sync: 고정값은 다음 자동 update 가 유지"  "$(us_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' "${UB}OMK_DGX_MODEL=qwen3.8-flash-next\nOMK_DGX_MODEL_PINNED=1\n" 'qwen3.8-flash-next chat-new')" "0|f0|qwen3.8-flash-next|qwen3.8-flash-next|curl|same"
eq "update sync: auto 로 고정 해제 → 감지값"        "$(us_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' "${UB}OMK_DGX_MODEL=qwen3.8-flash-next\nOMK_DGX_MODEL_PINNED=1\n" 'qwen3.8-flash-next chat-new' auto)|$(dotenv_get "$USL" OMK_DGX_MODEL_PINNED)" "0|f1|chat-new|chat-new|curl|changed|0"
eq "update sync: auto 는 앱 외부 기본값을 바꾸지 않음" "$(us_run 'LLM_DEFAULT_MODEL=foreign-1\n' "$UB" 'qwen3.8-flash-next chat-new' auto)" "2||foreign-1||curl|same"
eq "update sync: 옛 이름만 서빙·무기록 → 무변경"     "$(us_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' "$UB" 'qwen3.8-flash-next gpt-3.5-turbo')" "0|f0|qwen3.8-flash-next||curl|same"
eq "update sync: 어댑터가 함께 서빙돼도 감지"        "$(us_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' "$UB" 'qwen3.8-flash-next chat-new jev-decision@chat-new')" "0|f1|chat-new|chat-new|curl|changed"
eq "update sync: 기록된 업스트림 = 정적 이름 → 판정 단계 중단" "$(us_run 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' "${UB}OMK_UPSTREAM_MODEL=jev-decision\n" 'qwen3.8-flash-next chat-new')" "2||qwen3.8-flash-next||curl|same"
# 쓰기 단계 — 배포로 상황이 바뀌어 새 값으로 config 를 만들 수 없으면 아무것도 쓰지 않는다.
# shellcheck disable=SC2034  # dgx_update_apply 가 DGX_SYNC_TARGET·DGX_SYNC_PIN 을 읽는다
printf 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' > "$US/.env"; printf '%bOMK_UPSTREAM_MODEL=jev-decision\n' "$UB" > "$USL"; S5="$(cat "$US/.env" "$USL" | cksum)"
( DGX_SYNC_TARGET=chat-new; DGX_SYNC_PIN=0; dgx_update_apply "$US" us >/dev/null 2>&1 ); rc=$?
eq "update apply: 새 값으로 config 불가 → 중단·두 파일 그대로" "$rc|$(cat "$US/.env" "$USL" | cksum)" "2|$S5"
printf 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' > "$US/.env"; printf '%b' "$UB" > "$USL"
# shellcheck disable=SC2034  # dgx_update_apply 가 읽는다
( DGX_SYNC_TARGET=chat-new; DGX_SYNC_PIN=0; dgx_update_apply "$US" us >/dev/null 2>&1; echo "$DGX_SYNC_CHANGED" > "$TMP/us.flag" ); rc=$?
eq "update apply: 두 파일 같은 값·재시작 표시" "$rc|$(dotenv_get "$US/.env" LLM_DEFAULT_MODEL)|$(dotenv_get "$USL" OMK_DGX_MODEL)|$(dotenv_get "$USL" OMK_DGX_MODEL_PINNED)|$(cat "$TMP/us.flag")" "0|chat-new|chat-new|0|1"
# 판정만 하고 쓰지 않는다 — 배포 전에 멈춰도 두 파일은 그대로다.
printf 'LLM_DEFAULT_MODEL=qwen3.8-flash-next\n' > "$US/.env"; printf '%b' "$UB" > "$USL"; S4="$(cat "$US/.env" "$USL" | cksum)"
# shellcheck disable=SC2034  # dgx_update_sync 가 OMK_DGX_MODEL 을 읽는다
eq "update sync: 판정 단계는 파일을 쓰지 않는다"     "$( vm_fake 'qwen3.8-flash-next chat-new'; OMK_DGX_MODEL=""; dgx_update_sync "$US" us >/dev/null 2>&1; printf '%s|%s' "$DGX_SYNC_TARGET" "$(cat "$US/.env" "$USL" | cksum)" )" "chat-new|$S4"

port_in_use() { return 1; }   # :443 점유 여부와 무관하게 렌더만 본다
dotenv_set "$OL/.env" OMK_HTTPS_HOST mac-mini.local; dotenv_set "$OL/.env" OMK_ARTIFACT_VIEWER 1
https_render opsenv >/dev/null
HO="$OMK_ROOT/caddy/caddy.d/opsenv-https.caddy"
ok "https: 사이트 블록"      "grep -q '^mac-mini.local {' '$HO' && grep -q 'tls internal' '$HO'"
ok "https: 업스트림"         "grep -q 'reverse_proxy /api/\* localhost:52416' '$HO' && grep -q 'reverse_proxy localhost:3000' '$HO'"
ok "https: 생성 파일"       "grep -q 'reverse_proxy /generated/\* localhost:52416' '$HO'"
ok "https: 뷰어 블록"        "grep -q '^mac-mini.local:8443 {' '$HO'"
ok "https: 자리표시자 없음"  "! grep -q '{{' '$HO'"
eq "https: 공개 주소·쿠키"   "$(dotenv_get "$OL/.env" OMK_APP_URL)|$(dotenv_get "$OL/.env" COOKIE_SECURE)|$(dotenv_get "$OL/.env" ALLOW_INSECURE_COOKIES)" "https://mac-mini.local|true|false"
ok "https: CORS"             "[[ '$(dotenv_get "$OL/.env" CORS_ORIGINS)' == *'https://mac-mini.local'* ]]"
dotenv_unset "$OL/.env" OMK_HTTPS_HOST; https_render opsenv >/dev/null
ok "https: 끄면 블록 제거"   "[[ ! -f '$HO' ]]"

# ── 릴리스 게이트: 확인한 커밋에서 나온 릴리스만 통과 (임시 저장소 — 네트워크·실제 원격 없음) ──
GO="$TMP/gate-origin.git"; GW="$TMP/gate-work"; GC="$TMP/gate-online"
gg() { git -C "$GW" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false "$@"; }
gate_release() { # $1=버전 — release-please 가 하는 것처럼 버전·CHANGELOG 만 고친다
    sed -i.bak -E "s/\"version\": \"[0-9.]+\"/\"version\": \"$1\"/" "$GW/package.json" "$GW/apps/api/package.json" && rm -f "$GW/package.json.bak" "$GW/apps/api/package.json.bak"
    printf '{\n  ".": "%s"\n}\n' "$1" > "$GW/.release-please-manifest.json"; printf '## %s\n' "$1" >> "$GW/CHANGELOG.md"
    gg commit -qam "chore(main): release $1" && gg tag "v$1" && gg push -q origin main "v$1"
}
git init -q --bare "$GO"; git init -q "$GW"; gg checkout -q -b main; gg remote add origin "$GO"; mkdir -p "$GW/apps/api"
printf '{\n  "packages": { ".": { "changelog-path": "CHANGELOG.md", "extra-files": [ { "type": "json", "path": "apps/api/package.json", "jsonpath": "$.version" } ] } }\n}\n' > "$GW/release-please-config.json"
printf '{\n  "name": "x",\n  "version": "1.0.0",\n  "dependencies": {\n    "a": "1.0.0"\n  }\n}\n' > "$GW/package.json"; cp "$GW/package.json" "$GW/apps/api/package.json"
printf '{\n  ".": "1.0.0"\n}\n' > "$GW/.release-please-manifest.json"; printf '# log\n' > "$GW/CHANGELOG.md"; printf 'a\n' > "$GW/app.txt"
gg add -A; gg commit -qm "feat: a"; gg push -q origin main
eq "meta: 설정의 extra-files 를 읽는다" "$(release_meta_paths "$GW" HEAD | LC_ALL=C sort | tr '\n' ' ')" ".release-please-manifest.json CHANGELOG.md CHANGELOG.md apps/api/package.json package-lock.json package.json "
V1="$(gg rev-parse HEAD)"
verified_push "$GW" origin >/dev/null 2>&1
eq "verify: origin 에 기록" "$(git -C "$GO" rev-parse "refs/omk/verified/$V1" 2>/dev/null)" "$V1"
ok "verify: 다시 해도 무해" 'verified_push "$GW" origin >/dev/null 2>&1'
gate_release 1.0.1
git clone -q "$GO" "$GC" 2>/dev/null
ok "gate: 기록을 받기 전에는 거부" '! release_gate_check "$GC" v1.0.1'
ok "gate: 이유 — 기록 없음"        '[[ "$GATE_REASON" == *"확인 기록이 없습니다"* ]]'
release_gate_fetch "$GC"
ok "gate: 확인한 커밋 + 릴리스 커밋 통과" 'release_gate_check "$GC" v1.0.1'
eq "gate: 근거 커밋"                "$GATE_VERIFIED" "$V1"
# 확인 뒤에 머지된 커밋이 릴리스에 들어갔다
printf 'b\n' >> "$GW/app.txt"; gg commit -qam "fix: b"; gate_release 1.0.2
git -C "$GC" fetch -q --tags; release_gate_fetch "$GC"
ok "gate: 확인하지 않은 커밋이 있으면 거부" '! release_gate_check "$GC" v1.0.2'
ok "gate: 이유에 커밋·경로"         '[[ "$GATE_REASON" == *"fix: b"* && "$GATE_REASON" == *"app.txt"* ]]'
ok "gate: 이전 릴리스는 여전히 통과" 'release_gate_check "$GC" v1.0.1'
# 태그 커밋 자체를 확인했으면(릴리스 뒤 staging 을 올려 확인) 그 태그는 통과한다
gg checkout -q v1.0.2; verified_push "$GW" origin >/dev/null 2>&1; gg checkout -q main; release_gate_fetch "$GC"
ok "gate: 태그 커밋을 확인했으면 통과" 'release_gate_check "$GC" v1.0.2'
# 릴리스 커밋에 의존성 변경이 섞였다 — 경로는 허용 목록이지만 내용이 버전이 아니다
verified_push "$GW" origin >/dev/null 2>&1
sed -i.bak 's/"a": "1.0.0"/"a": "2.0.0"/' "$GW/package.json" && rm -f "$GW/package.json.bak"; gate_release 1.0.3
git -C "$GC" fetch -q --tags; release_gate_fetch "$GC"
ok "gate: 버전 외 변경이 섞이면 거부" '! release_gate_check "$GC" v1.0.3'
ok "gate: 이유에 파일"               '[[ "$GATE_REASON" == *"package.json"* ]]'
# 확인하지 않은 커밋이 허용 목록을 넓혀도 소용없다 (목록은 확인한 커밋에서 읽는다)
verified_push "$GW" origin >/dev/null 2>&1
sed -i.bak 's#"apps/api/package.json"#"app.txt"#' "$GW/release-please-config.json" && rm -f "$GW/release-please-config.json.bak"
printf 'c\n' >> "$GW/app.txt"; gate_release 1.0.4
git -C "$GC" fetch -q --tags; release_gate_fetch "$GC"
ok "gate: 허용 목록을 넓히는 커밋 거부" '! release_gate_check "$GC" v1.0.4'
# 설치 경로가 심볼릭 링크인 환경(운영)에서도 같은 판정이다
ln -s "$HERE/../.." "$TMP/gate-linked"
ok "gate: 링크 경로에서도 거부" '! ( SCRIPT_DIR="$TMP/gate-linked/scripts/env"; release_gate_check "$GC" v1.0.4 )'
ok "gate: 링크 경로에서도 확인된 릴리스는 통과" '( SCRIPT_DIR="$TMP/gate-linked/scripts/env"; release_gate_check "$GC" v1.0.1 )'
ok "gate: 검사기를 부를 수 없으면 거부"          '! ( unset -f release_gate_offending; release_gate_check "$GC" v1.0.1 ) 2>/dev/null'
ok "gate: 없는 태그 거부"             '! release_gate_check "$GC" v9.9.9'
# --force-unverified: 기록을 남기고 진행 / 없으면 종료 코드 2 로 끝낸다
( release_gate_enforce gateenv "$GC" v1.0.4 0 ) >/dev/null 2>&1; eq "enforce: 거부는 종료 코드 2" "$?" "2"
# shellcheck disable=SC2034  # confirm 이 읽는다
( ASSUME_YES=1; release_gate_enforce gateenv "$GC" v1.0.4 1 ) >/dev/null 2>&1; eq "enforce: force 는 진행" "$?" "0"
ok "enforce: force 기록"              "grep -q 'force-unverified v1.0.4' '$OMK_ROOT/gateenv/logs/release-gate.log'"
( release_gate_enforce gateenv "$GC" v1.0.1 0 ) >/dev/null 2>&1; eq "enforce: 확인된 릴리스 진행" "$?" "0"

# ── docker 접속: macOS 의 전용 Colima 를 강제하고 Linux 는 건드리지 않는다 ──
DH="$TMP/dh"; mkdir -p "$DH/.colima/openmake"
eq "docker host: 소켓이 없어도 Colima 선택" "$( unset COLIMA_HOME DOCKER_HOST DOCKER_CONTEXT; docker() { return 1; }; omk_docker_host Darwin "$DH"; echo "$DOCKER_HOST" )" "unix://$DH/.colima/openmake/docker.sock"
eq "docker host: desktop 호스트와 컨텍스트 덮어씀" "$( unset COLIMA_HOME; docker() { return 1; }; DOCKER_HOST=unix:///desktop DOCKER_CONTEXT=desktop-linux; omk_docker_host Darwin "$DH"; echo "$DOCKER_HOST|${DOCKER_CONTEXT:-}" )" "unix://$DH/.colima/openmake/docker.sock|"
if python3 -c 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1])' "$DH/.colima/openmake/docker.sock" 2>/dev/null; then
    eq "docker host: Linux 는 그대로" "$( unset DOCKER_HOST; omk_docker_host Linux "$DH"; echo "${DOCKER_HOST:-}" )" ""
    eq "docker host: Linux 컨텍스트도 그대로" "$( DOCKER_HOST=tcp://x:1 DOCKER_CONTEXT=custom; omk_docker_host Linux "$DH"; echo "$DOCKER_HOST|$DOCKER_CONTEXT" )" "tcp://x:1|custom"
    eq "docker host: 항상 0"        "$( unset DOCKER_HOST; omk_docker_host Linux "$DH"; echo "$?" )" "0"
else
    FAIL=$((FAIL+1)); echo "FAIL docker host: 시험용 소켓을 만들지 못했다 (python3 없음 또는 경로가 너무 길다: $DH)"
fi

# ── 작업 workspace: 홈 아래(환경 디렉터리)로 — Colima 는 홈만 VM 에 공유한다 ──
SR="$TMP/sr"; mkdir -p "$SR"; : > "$SR/.env"
sandbox_root_ensure "$SR/.env" staging
eq "sandbox root: 기록"        "$(dotenv_get "$SR/.env" TASK_SANDBOX_ROOT)" "$OMK_ROOT/staging/task-workspaces"
ok "sandbox root: 디렉터리 생성" '[[ -d "$OMK_ROOT/staging/task-workspaces" ]]'
printf 'TASK_SANDBOX_ROOT=%s\n' "$SR/custom" > "$SR/.env"; sandbox_root_ensure "$SR/.env" staging
eq "sandbox root: 기존 값 존중"  "$(dotenv_get "$SR/.env" TASK_SANDBOX_ROOT)" "$SR/custom"
ok "sandbox root: 그 값의 디렉터리" '[[ -d "$SR/custom" ]]'
# 런타임 이미지 단계는 전용 Colima 를 쓰는 호스트에서만 workspace 를 옮긴다 — Linux·기존 설치본의 경로는 그대로
eq "uses colima: 전용 소켓"   "$( DOCKER_HOST="unix://$HOME/.colima/openmake/docker.sock"; uses_colima && echo y || echo n )" "y"
eq "uses colima: 미설정"      "$( unset DOCKER_HOST; uses_colima && echo y || echo n )" "n"
eq "uses colima: 다른 데몬"   "$( DOCKER_HOST=unix:///var/run/docker.sock; uses_colima && echo y || echo n )" "n"
eq "uses colima: 다른 프로필" "$( DOCKER_HOST="unix://$HOME/.colima/default/docker.sock"; uses_colima && echo y || echo n )" "n"

# ── 실행 로그: 설치·갱신·리셋은 파일로도 남긴다 (tee 를 붙이지 않아도) ──
ok "log: env install"      'omk_log_wanted env install'
ok "log: env update"       'omk_log_wanted env update'
ok "log: env reset"        'omk_log_wanted env reset'
ok "log: dev setup"        'omk_log_wanted dev setup'
ok "log: dev reset"        'omk_log_wanted dev reset'
ok "log: dev up 은 아님 (포그라운드 서버)" '! omk_log_wanted dev up'
ok "log: env status 는 아님"  '! omk_log_wanted env status'
ok "log: env logs 는 아님"    '! omk_log_wanted env logs'
ok "log: 도움말은 아님"       '! omk_log_wanted help'
ok "log: 끄기 OMK_LOG=off"   '! ( OMK_LOG=off; omk_log_wanted env install )'
ok "log: 이미 기록 중이면 다시 감싸지 않는다" '! ( OMK_LOG_ACTIVE=1; omk_log_wanted env install )'
eq "log path: 환경 이름 포함" "$(omk_log_path 20260929-170000 env install staging --ref x)" "$OMK_ROOT/logs/omk/20260929-170000-env-install-staging.log"
eq "log path: 이름 없는 명령" "$(omk_log_path 20260929-170000 dev setup)"                  "$OMK_ROOT/logs/omk/20260929-170000-dev-setup.log"
eq "log path: 옵션은 이름이 아니다" "$(omk_log_path 20260929-170000 dev setup --no-searxng)" "$OMK_ROOT/logs/omk/20260929-170000-dev-setup.log"
eq "log path: 이상한 글자는 뺀다"  "$(omk_log_path 20260929-170000 env install '../x y')"   "$OMK_ROOT/logs/omk/20260929-170000-env-install-.._x_y.log"
eq "strip: 색 코드 제거" "$(printf '\033[32m[OK]\033[0m done\n' | omk_log_strip)" "[OK] done"
# 실제로 감싸 실행 — 화면 출력과 종료 코드는 그대로, 파일에는 색 없이
LG="$TMP/lg.log"
OUT="$( omk_log_run "$LG" bash -c 'printf "\033[32mhello\033[0m\n"; echo err >&2; exit 7' 2>&1 )"; RC=$?
eq "run: 종료 코드 유지" "$RC" "7"
ok "run: 화면에 출력"    '[[ "$OUT" == *hello* && "$OUT" == *err* ]]'
for _ in 1 2 3 4 5 6 7 8 9 10; do grep -q err "$LG" 2>/dev/null && break; sleep 0.2; done
eq "run: 파일에 색 없이" "$(grep -c '^hello$' "$LG")|$(grep -c '^err$' "$LG")" "1|1"
# GNU 형식을 먼저 본다 — Linux 의 `stat -f` 는 실패하지 않고 파일시스템 정보를 출력한다(그러면 뒤의 대안으로 넘어가지 않는다).
eq "run: 파일 권한 600" "$(stat -c '%a' "$LG" 2>/dev/null || stat -f '%Lp' "$LG")" "600"
# ── 래퍼: 'omk dev …' 는 작업 클론(~/.openmake 밖) 안에서 치면 그 클론의 omk.sh, 나머지는 설치본 ──
fake_omk() { mkdir -p "$1/scripts/env"; printf '#!/usr/bin/env bash\necho "%s $*"\n' "$2" > "$1/scripts/env/omk.sh"; }
fake_omk "$OMK_ROOT/staging/llm" installed
git init -q "$OMK_ROOT/staging/llm"; touch "$OMK_ROOT/staging/llm/openmake_llm.sh"
WC="$TMP/work/openmake_llm"; fake_omk "$WC" clone; git init -q "$WC"; touch "$WC/openmake_llm.sh"; mkdir -p "$WC/apps/api"
NC="$TMP/work/noscript"; mkdir -p "$NC"; git init -q "$NC"; touch "$NC/openmake_llm.sh"
install_wrapper >/dev/null
W="$OMK_ROOT/bin/omk"
eq "wrapper: 클론 하위 폴더의 dev 는 클론 것"   "$(cd "$WC/apps/api" && bash "$W" dev up api)" "clone dev up api"
eq "wrapper: 클론 안이라도 env 는 설치본"       "$(cd "$WC" && bash "$W" env status staging)" "installed env status staging"
eq "wrapper: 클론 밖의 dev 는 설치본"           "$(cd "$TMP" && bash "$W" dev up)"            "installed dev up"
eq "wrapper: ~/.openmake 안의 클론은 설치본"    "$(cd "$OMK_ROOT/staging/llm" && bash "$W" dev up)" "installed dev up"
eq "wrapper: omk.sh 없는 클론은 설치본"         "$(cd "$NC" && bash "$W" dev up)"             "installed dev up"
# 환경을 설치하지 않고 작업 클론만 쓰는 장비 — 'dev setup' 이 래퍼를 깐다 (무거운 단계는 가짜로)
printf '#!/usr/bin/env bash\nexit 0\n' > "$WC/install.sh"; chmod +x "$WC/install.sh"
DS_ROOT="$TMP/dsroot"
(
    OMK_ROOT="$DS_ROOT"
    # shellcheck disable=SC2034  # cmd_dev_setup 이 읽는다
    dev_locate() { DEV_LLM="$WC"; DEV_BENCH=""; }
    ensure_git() { :; }; dev_warn_legacy() { :; }; load_toolchain() { :; }; dev_build_packages() { :; }; dev_searxng() { :; }
    stack_ensure() { :; }; omk_docker_host() { :; }   # 실제 스택(SearXNG·이미지·기본 모델·PM2)을 띄우지 않는다
    cmd_dev_setup >/dev/null 2>&1
)
ok "dev setup: 래퍼 설치" '[[ -x "$DS_ROOT/bin/omk" ]]'
eq "dev setup 래퍼: 클론 안의 dev 는 클론 것" "$(cd "$WC" && OMK_ROOT="$DS_ROOT" bash "$DS_ROOT/bin/omk" dev up)" "clone dev up"
# ~/.openmake 를 지운 뒤 'dev up' 만 실행해도 래퍼가 돌아온다 — .env·node_modules 가 남아 있으면 setup 을 건너뛰기 때문
DU_ROOT="$TMP/duroot"
mkdir -p "$WC/node_modules"; : > "$WC/.env"
DU_SETUP_RAN="$(
    OMK_ROOT="$DU_ROOT"
    # shellcheck disable=SC2034  # cmd_dev_up 이 읽는다
    dev_locate() { DEV_LLM="$WC"; DEV_BENCH=""; }
    dev_warn_legacy() { :; }; load_toolchain() { :; }; dev_build_packages() { :; }; dev_apply_hosts() { :; }
    dev_compose() { :; }; dev_searxng() { :; }; dev_llm_up() { :; }; cmd_dev_status() { :; }   # 실제 스택을 띄우지 않는다
    cmd_dev_setup() { echo setup; }
    cmd_dev_up deps 2>/dev/null | grep -c '^setup$'
)"
eq "dev up: 준비된 클론이면 setup 을 건너뛴다" "$DU_SETUP_RAN" "0"
ok "dev up: 래퍼가 없으면 설치" '[[ -x "$DU_ROOT/bin/omk" ]]'
eq "dev up 래퍼: 클론 안의 dev 는 클론 것" "$(cd "$WC" && OMK_ROOT="$DU_ROOT" bash "$DU_ROOT/bin/omk" dev up 2>/dev/null)" "clone dev up"

# ── 웹 빌드: Next 는 rewrites(/api · /generated)의 대상을 빌드 때 굳힌다 — 빌드가 그 환경의 API 포트를 받아야 한다 ──
# (실행 때 넣은 API_PROXY_TARGET 은 이미 굳은 빌드본에 닿지 않는다. 기본 포트가 아닌 환경에서 생성 이미지가 500 이던 원인.)
BT="$TMP/buildtarget"; mkdir -p "$BT/bin"
mkdir -p "$BT/scripts/lib"
cp "$HERE/../../scripts/lib/colima.sh" "$BT/scripts/lib/"
cp "$HERE/../../openmake_llm.sh" "$BT/"
printf 'PORT=52417\n' > "$BT/.env"
printf '#!/usr/bin/env bash\nprintf "%%s" "${API_PROXY_TARGET:-}" > "%s/seen"\n' "$BT" > "$BT/bin/npm"; chmod +x "$BT/bin/npm"
( unset PORT API_PROXY_TARGET; PATH="$BT/bin:$PATH" bash "$BT/openmake_llm.sh" build --no-restart >/dev/null 2>&1 )
eq "build: API 포트를 프록시 대상으로 넘긴다" "$(cat "$BT/seen" 2>/dev/null)" "http://localhost:52417"
for f in install_linux.sh scripts/setup/mac/60-app.sh; do
    ok "build: $f 도 빌드에 넘긴다" "grep -q 'API_PROXY_TARGET=\"http://localhost:\$APP_PORT\" npm run build' '$HERE/../../$f'"
done

# ── 재시작: 이미 등록된 앱도 ecosystem.config.js 의 지금 정의로 다시 띄운다 ──
# `pm2 restart <이름>` 은 ecosystem 을 다시 읽지 않는다 — kill_timeout 을 10000→35000 으로 올린 변경이 기존
# 설치본에 닿지 않아 종료 절차가 10초에 SIGKILL 로 끊겼다(2026-10-11 staging 실측). 가짜 pm2 로 호출만 기록한다.
RS="$TMP/restarttarget"; mkdir -p "$RS/bin" "$RS/apps/api/dist"
mkdir -p "$RS/scripts/lib"; cp "$HERE/../../scripts/lib/colima.sh" "$RS/scripts/lib/"
cp "$HERE/../../openmake_llm.sh" "$RS/"; : > "$RS/apps/api/dist/cli.js"; : > "$RS/next.js"
printf 'OMK_INSTANCE=rs\nPORT=52499\nRS_FROM_DOTENV=fresh\n' > "$RS/.env"
cat > "$RS/ecosystem.config.js" <<'EOF'
const s = process.env.OMK_INSTANCE ? `-${process.env.OMK_INSTANCE}` : '';
module.exports = { apps: [
    { name: `openmake-llm${s}`, script: 'apps/api/dist/cli.js', cwd: __dirname, kill_timeout: 35000 },
    { name: `openmake-next${s}`, script: `${__dirname}/next.js`, cwd: __dirname },
    { name: `openmake-discord${s}`, script: 'apps/discord-bot/dist/index.js', cwd: __dirname },
] };
EOF
printf '#!/usr/bin/env bash\nexit 0\n' > "$RS/bin/npm"
cat > "$RS/bin/pm2" <<EOF
#!/usr/bin/env bash
if [[ "\$1" == jlist ]]; then cat "$RS/jlist"; exit 0; fi
printf '%s | cwd=%s | env=%s\n' "\$*" "\$PWD" "\${RS_FROM_DOTENV:-}" >> "$RS/pm2.log"
EOF
chmod +x "$RS/bin/npm" "$RS/bin/pm2"
rs_build() { : > "$RS/pm2.log"; ( unset OMK_INSTANCE RS_FROM_DOTENV; PATH="$RS/bin:$PATH" bash "$RS/openmake_llm.sh" build >/dev/null 2>&1 ); }
if has node; then
    printf '[{"name":"openmake-llm-rs"},{"name":"openmake-next-rs"}]' > "$RS/jlist"; rs_build
    eq "restart: 등록된 앱은 지우고 ecosystem 으로 다시 등록한다(이 앱만, .env 값은 셸로)" "$(cut -d'|' -f1,3 "$RS/pm2.log" | tr '\n' ';')" \
        "delete openmake-llm-rs | env=fresh;start ecosystem.config.js --only openmake-llm-rs | env=fresh;delete openmake-next-rs | env=fresh;start ecosystem.config.js --only openmake-next-rs | env=fresh;"
    ok "restart: ecosystem 은 설치본 디렉터리에서 평가한다" '[[ "$(grep -c "^start .*cwd=$RS " "$RS/pm2.log")" == 2 ]]'
    printf '[{"name":"openmake-llm-rs"}]' > "$RS/jlist"; rs_build
    ok "restart: 등록되지 않은 앱(next·discord)은 새로 띄우지 않는다" '! grep -qE "next|discord" "$RS/pm2.log"'
    # ecosystem 이 그 이름을 정의하지 않으면(이름이 어긋난 설치본) 지우지 않는다 — 지우면 다시 띄울 정의가 없다.
    printf '[{"name":"openmake-llm-rs"}]' > "$RS/jlist"; printf 'PORT=52499\nOMK_INSTANCE=rs\n' > "$RS/.env"
    ( cd "$RS" && sed -i.bak 's/openmake-llm\$/openmake-api$/' ecosystem.config.js ); rs_build
    eq "restart: ecosystem 에 없는 이름은 지우지 않고 예전처럼 재시작" "$(cut -d'|' -f1 "$RS/pm2.log" | tr '\n' ';')" "restart openmake-llm-rs --update-env ;"
    mv "$RS/ecosystem.config.js.bak" "$RS/ecosystem.config.js"; rm -f "$RS/apps/api/dist/cli.js"; rs_build
    eq "restart: 띄울 script 가 없으면 지우지 않는다" "$(cut -d'|' -f1 "$RS/pm2.log" | tr '\n' ';')" "restart openmake-llm-rs --update-env ;"
else echo "SKIP restart: ecosystem 재적용 (node 없음)"; fi
# 손 관리 게이트웨이(ecosystem 밖 앱, deploy 의 DGX 모델 이름 맞춤)는 gateway_restart 한 곳에서만 이름으로 재시작한다 — 앱 규칙과 별개.
eq "restart: 이름만으로 재시작하는 곳은 폴백 한 곳뿐" "$(grep -E '^[^#]*pm2 restart "\$' "$HERE/../../openmake_llm.sh" | grep -cv '^gateway_restart()')" "1"
eq "restart: 게이트웨이 이름 재시작은 gateway_restart 한 곳" "$(grep -cE '^gateway_restart\(\) \{ pm2 restart "\$1"' "$HERE/../../openmake_llm.sh")" "1"
# deploy 는 빌드 뒤·마이그레이션 전에 DB·Redis 컨테이너에 compose 변경(포트 바인딩 등)을 반영한다 — up -d 는 설정이 바뀐 컨테이너만 다시 만든다.
DEPLOY_BODY="$(awk '/^cmd_deploy\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$HERE/../../openmake_llm.sh")"
eq "deploy: 빌드 → postgres·redis up -d → 마이그레이션 순서" \
    "$(grep -nE 'cmd_build --no-restart|ensure_docker_service up (postgres|redis)|cmd_migrate$' <<<"$DEPLOY_BODY" | sed -E 's/^[0-9]+:[[:space:]]*//; s/ +\|\|.*//; s/ "[^"]*"$//' | tr '\n' ';')" \
    "cmd_build --no-restart;ensure_docker_service up postgres;ensure_docker_service up redis;cmd_migrate;"
# update 는 pull 로 받은 새 스크립트의 deploy 를 돌린다 — bash 는 함수 정의를 시작할 때 읽어 두므로, 같은 프로세스에서
# cmd_deploy 를 부르면 pull 전 옛 deploy 가 돈다(새 deploy 단계가 비릴리스 track 에 닿지 않았다).
# 임시 원격·클론: 클론의 deploy 는 "old", 원격의 다음 커밋은 "new" 를 찍고 끝난다.
UPD="$TMP/updtarget"; mkdir -p "$UPD/origin/scripts/lib"
cp "$HERE/../../scripts/lib/colima.sh" "$UPD/origin/scripts/lib/"
upd_stub() { sed "s/^cmd_deploy() {\$/cmd_deploy() { echo \"$1 \$*\" >> \"\$UPD_MARK\"; exit 0/" "$HERE/../../openmake_llm.sh" > "$UPD/origin/openmake_llm.sh"; }
upd_commit() { git -C "$UPD/origin" add -A && git -C "$UPD/origin" -c user.email=t@example.com -c user.name=t commit -q -m "$1"; }
git init -q "$UPD/origin"; upd_stub old; upd_commit one
git clone -q "$UPD/origin" "$UPD/clone"
upd_stub new; upd_commit two
( export UPD_MARK="$UPD/mark"; bash "$UPD/clone/openmake_llm.sh" update --yes </dev/null >/dev/null 2>&1 )
eq "update: pull 뒤 새로 받은 스크립트의 deploy 를 돌린다(옵션 전달)" "$(cat "$UPD/mark" 2>/dev/null)" "new --yes"
# 옵션 없는 update 도 set -u 에서 빈 배열로 죽지 않는다(macOS 기본 bash 3.2 는 빈 "${a[@]}" 를 unbound 로 본다). 이미 최신 → 0.
UPD_BASH=/bin/bash; [[ -x "$UPD_BASH" ]] || UPD_BASH=bash
eq "update: 옵션 없이도 실행된다(이미 최신 → 종료 0)" "$( ( export UPD_MARK="$UPD/mark"; "$UPD_BASH" "$UPD/clone/openmake_llm.sh" update </dev/null >/dev/null 2>&1 ); echo $?)" "0"
# 스크립트가 만드는 이름과 실제 ecosystem 이 만드는 이름이 같아야 --only 가 맞는 앱을 집는다.
if ( cd "$HERE/../.." && node -e 'require("./ecosystem.config.js")' ) >/dev/null 2>&1; then
    eq "restart: ecosystem 의 앱 이름 = 스크립트의 앱 이름" \
        "$( cd "$HERE/../.." && OMK_INSTANCE=rs node -e 'console.log(require("./ecosystem.config.js").apps.slice(0,2).map(a=>a.name).join(" "))' )" "openmake-llm-rs openmake-next-rs"
else echo "SKIP restart: 실제 ecosystem 이름 대조 (의존성 없음)"; fi

# ── 스모크: 갱신 직후 설치본이 실제로 도는지 사람 없이 본다 (네트워크는 건드리지 않는다 — smoke_code 를 갈아 끼운다) ──
SM="$OMK_ROOT/smk/llm"; mkdir -p "$SM/apps/web/.next"
printf 'PORT=52417\nOMK_WEB_PORT=3010\n' > "$SM/.env"
printf '{"rewrites":{"beforeFiles":[],"afterFiles":[{"source":"/api/:path*","destination":"http://localhost:52417/api/:path*"},{"source":"/generated/:path*","destination":"http://localhost:52417/generated/:path*"}],"fallback":[]}}' > "$SM/apps/web/.next/routes-manifest.json"
eq "smoke: 빌드본의 API 포트를 읽는다"   "$(web_manifest_api_port "$SM")" "52417"
eq "smoke: 빌드본이 없으면 빈 값"        "$(web_manifest_api_port "$TMP/없는-설치본")" ""
ok "smoke: 빌드본 포트가 .env 와 같으면 통과" 'smoke_check_manifest "$SM"'
printf 'PORT=52418\nOMK_WEB_PORT=3010\n' > "$SM/.env"
ok "smoke: 빌드본 포트가 다르면 실패"    '! smoke_check_manifest "$SM"'
ok "smoke: 실패 이유에 두 포트를 적는다" '[[ "$SMOKE_WHY" == *52417* && "$SMOKE_WHY" == *52418* ]]'
printf 'PORT=52417\nOMK_WEB_PORT=3010\n' > "$SM/.env"
eq "smoke: JSON 문자열 이스케이프" "$(json_str 'a"b\c')" '"a\"b\\c"'
ok "smoke: 계정이 없으면 로그인 실패"    '! smoke_check_login "$SM"'
ok "smoke: 계정이 없다고 이유를 적는다"  '[[ "$SMOKE_WHY" == *OMK_SMOKE_EMAIL* ]]'
ok "smoke: 로그인 없이는 채팅을 건너뛴다" '! ( SMOKE_COOKIE_JAR=""; smoke_check_chat "$SM" )'
# 로그인은 본문의 토큰이 아니라 쿠키 jar 로 받는다 — smoke_code 대역이 -c 로 받은 jar 에 서버처럼 쿠키를 적고, 인자를 기록한다.
smoke_fake_jar() { # $1=out $2=url [curl 인자…]
    local url="$2"; printf '{"success":true}' > "$1"; shift 2; printf '%s\n' "$url" "$@" >> "$TMP/smoke-args"
    while [[ $# -gt 0 ]]; do
        if [[ "$1" == -c ]]; then case "$url" in
            */api/csrf-token) printf 'localhost\tFALSE\t/\tFALSE\t0\tcsrf_token\tCSRF1\n' >> "$2" ;;
            */api/auth/login) [[ -n "${SMOKE_FAKE_NO_AUTH:-}" ]] || printf '#HttpOnly_localhost\tFALSE\t/\tFALSE\t0\tauth_token\tAUTH1\n' >> "$2" ;;
        esac; fi; shift
    done
    printf 200
}
printf 'PORT=52417\nOMK_WEB_PORT=3010\nOMK_SMOKE_EMAIL=s@example.com\nOMK_SMOKE_PASSWORD=pw\n' > "$SM/.env"
# shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
SL_OUT="$( rm -f "$TMP/smoke-args"; smoke_code() { smoke_fake_jar "$@"; }
    smoke_check_login "$SM" && echo "login-ok jar=$( [[ -s "$SMOKE_COOKIE_JAR" ]] && echo yes )"
    rm -f "$TMP/smoke-args"; smoke_check_chat "$SM" && echo chat-ok; cat "$TMP/smoke-args"; rm -f "$SMOKE_COOKIE_JAR" )"
ok "smoke: 로그인은 쿠키 jar 에 인증 쿠키를 받는다"     '[[ "$SL_OUT" == *"login-ok jar=yes"* ]]'
ok "smoke: 채팅은 jar 의 쿠키와 jar 의 CSRF 토큰을 싣는다" '[[ "$SL_OUT" == *chat-ok* && "$SL_OUT" == *$'"'"'\n-b\n'"'"'* && "$SL_OUT" == *"X-CSRF-Token: CSRF1"* ]]'
ok "smoke: 채팅은 Bearer 토큰을 쓰지 않는다"           '[[ "$SL_OUT" != *Bearer* && "$SL_OUT" != *Authorization* ]]'
# shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
SL_LOGIN="$( rm -f "$TMP/smoke-args"; smoke_code() { smoke_fake_jar "$@"; }; smoke_check_login "$SM"; cat "$TMP/smoke-args"; rm -f "$SMOKE_COOKIE_JAR" )"
ok "smoke: 로그인은 발급받은 CSRF 토큰을 헤더와 jar 쿠키로 싣는다" '[[ "$SL_LOGIN" == *"X-CSRF-Token: CSRF1"* && "$SL_LOGIN" == *$'"'"'\n-b\n'"'"'* ]]'
# shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
SL_NOAUTH="$( SMOKE_FAKE_NO_AUTH=1; smoke_code() { smoke_fake_jar "$@"; }
    smoke_check_login "$SM" || echo "fail why=$SMOKE_WHY jar=${SMOKE_COOKIE_JAR:-none}" )"
ok "smoke: 200 이어도 인증 쿠키가 없으면 로그인 실패, jar 를 남기지 않는다" '[[ "$SL_NOAUTH" == *"fail why=로그인 → 200"* && "$SL_NOAUTH" == *jar=none* ]]'
printf 'PORT=52417\nOMK_WEB_PORT=3010\n' > "$SM/.env"
# /generated 는 웹 포트로 묻는다 — API 까지 닿으면 없는 파일은 404, 빌드본이 엉뚱한 포트를 보면 500 이다.
eq "smoke: /generated 404 는 통과" "$( smoke_code() { printf 404; }; smoke_check_generated "$SM" && echo ok )" "ok"
eq "smoke: /generated 500 은 실패" "$( smoke_code() { printf 500; }; smoke_check_generated "$SM" || echo fail )" "fail"
eq "smoke: /generated 는 웹 포트로 묻는다" "$( smoke_code() { printf '%s' "$2" > "$TMP/gen-url"; printf 404; }; smoke_check_generated "$SM"; cat "$TMP/gen-url" )" "http://localhost:3010/generated/omk-smoke-none.png"
git init -q "$SM" && git -C "$SM" -c user.email=t@example.com -c user.name=t commit -q --allow-empty -m x
SM_SHA="$(git -C "$SM" rev-parse HEAD)"
SM_RC="$(
    load_toolchain() { :; }
    smoke_check_health() { return 0; }; smoke_check_manifest() { return 0; }; smoke_check_generated() { return 0; }
    smoke_check_login() { return 0; }; smoke_check_ready() { return 0; }; smoke_check_chat() { return 0; }
    cmd_env_smoke smk >/dev/null 2>&1; echo $?
)"
eq "smoke: 전부 통과하면 0" "$SM_RC" "0"
# shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
SM_OUT="$(
    load_toolchain() { :; }
    smoke_check_health() { return 0; }; smoke_check_manifest() { SMOKE_WHY=포트; return 1; }; smoke_check_generated() { echo ran-generated; return 0; }
    smoke_check_login() { return 0; }; smoke_check_ready() { return 0; }; smoke_check_chat() { return 0; }
    cmd_env_smoke smk 2>&1; echo "rc=$?"
)"
ok "smoke: 하나라도 실패하면 3"        '[[ "$SM_OUT" == *rc=3* ]]'
ok "smoke: 실패해도 나머지 항목을 본다" '[[ "$SM_OUT" == *ran-generated* ]]'
SM_JAR="$(
    load_toolchain() { :; }
    smoke_check_health() { return 0; }; smoke_check_manifest() { return 0; }; smoke_check_generated() { return 0; }
    smoke_check_login() { SMOKE_COOKIE_JAR="$TMP/smoke-jar"; : > "$SMOKE_COOKIE_JAR"; }; smoke_check_ready() { return 0; }; smoke_check_chat() { return 0; }
    cmd_env_smoke smk >/dev/null 2>&1; [[ -e "$TMP/smoke-jar" ]] && echo left || echo gone
)"
eq "smoke: 끝나면 쿠키 jar 를 지운다" "$SM_JAR" "gone"
SM_JAR_INT="$(
    load_toolchain() { :; }
    smoke_check_health() { return 0; }; smoke_check_manifest() { return 0; }; smoke_check_generated() { return 0; }
    smoke_check_login() { SMOKE_COOKIE_JAR="$TMP/smoke-jar-int"; : > "$SMOKE_COOKIE_JAR"; }; smoke_check_ready() { exit 130; }; smoke_check_chat() { return 0; }
    trap 'echo caller-trap' EXIT
    cmd_env_smoke smk >/dev/null 2>&1; echo "rc=$? $([[ -e "$TMP/smoke-jar-int" ]] && echo left || echo gone)"
)"
eq "smoke: 도중에 끊겨도 쿠키 jar 를 지우고, 호출한 쪽의 EXIT trap 은 그대로" "$SM_JAR_INT" "$(printf 'rc=130 gone\ncaller-trap')"
SL_NOCSRF="$( smoke_code() { printf 200; }; printf 'PORT=52417\nOMK_SMOKE_EMAIL=s@example.com\nOMK_SMOKE_PASSWORD=pw\n' > "$SM/.env"
    smoke_check_login "$SM" || echo "fail why=$SMOKE_WHY jar=${SMOKE_COOKIE_JAR:-none}" )"
printf 'PORT=52417\nOMK_WEB_PORT=3010\n' > "$SM/.env"
eq "smoke: CSRF 토큰을 못 받으면 로그인 전에 실패" "$SL_NOCSRF" "fail why=CSRF 토큰을 받지 못함 jar=none"

# ── /ready: 쓰기 없는 준비 확인(LLM 노드·DB·기본 모델) — 릴리스 환경은 채팅 대신 이것으로 연결을 본다 ──
eq "smoke ready: 200 은 통과" "$( OMK_SMOKE_READY_WAIT=0; smoke_code() { printf '{}' > "$1"; printf 200; }; smoke_check_ready "$SM" && echo ok )" "ok"
eq "smoke ready: API 포트의 /ready 로 묻는다" "$( OMK_SMOKE_READY_WAIT=0; smoke_code() { printf '%s' "$2" > "$TMP/ready-url"; printf 200; }; smoke_check_ready "$SM"; cat "$TMP/ready-url" )" "http://localhost:52417/ready"
# shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
SR_WHY="$( OMK_SMOKE_READY_WAIT=0
    smoke_code() { printf '{"success":true,"data":{"ready":false,"onlineNodes":1,"dbConnected":true,"defaultModel":{"id":"x","listed":false}}}' > "$1"; printf 503; }
    smoke_check_ready "$SM" || printf '%s' "$SMOKE_WHY" )"
ok "smoke ready: 503 은 실패, 이유에 무엇이 안 됐는지" '[[ "$SR_WHY" == *"/ready → 503"* && "$SR_WHY" == *"기본 모델"* && "$SR_WHY" != *"DB 연결"* ]]'
# shellcheck disable=SC2034  # OMK_SMOKE_READY_WAIT 는 smoke_check_ready 가 읽는다
SR_N="$( OMK_SMOKE_READY_WAIT=3; sleep() { :; }
    smoke_code() { local n; n=$(( $(cat "$TMP/ready-n" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$TMP/ready-n"; printf '{}' > "$1"; [[ $n -ge 2 ]] && printf 200 || printf 503; }
    rm -f "$TMP/ready-n"; smoke_check_ready "$SM" && cat "$TMP/ready-n" )"
eq "smoke ready: 재기동 직후 503 이면 기다렸다 다시 본다" "$SR_N" "2"
# /ready 503 의 백그라운드 루프 사유(#1478) — 본문 판독은 node 로 한다. 기준(.node-version)과 같은 node 일 때만 본다.
# shellcheck source=/dev/null
. "$HERE/../lib/node-version.sh"
if has node && [[ "$(node_version_current)" == "$(node_version_pinned "$HERE/../..")" ]]; then
    SR_LOOPS='"lease_sweep":{"enabled":true,"lastRunAt":null,"staleAfterMs":90000,"ok":false},"schedule_tick":{"enabled":false,"lastRunAt":null,"staleAfterMs":180000,"ok":true},"watchdog":{"enabled":true,"lastRunAt":"2026-10-24T00:00:00.000Z","staleAfterMs":180000,"ok":false}'
    # shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
    SR_BG="$( OMK_SMOKE_READY_WAIT=0
        smoke_code() { printf '{"success":true,"data":{"ready":false,"onlineNodes":1,"dbConnected":true,"defaultModel":{"id":"x","listed":true},"background":{"ok":false,"loops":{%s}}}}' "$SR_LOOPS" > "$1"; printf 503; }
        smoke_check_ready "$SM" || printf '%s' "$SMOKE_WHY" )"
    ok "smoke ready: 503 이유에 멈춘 백그라운드 루프와 마지막 실행 시각" '[[ "$SR_BG" == *"/ready → 503"* && "$SR_BG" == *"백그라운드 루프 멈춤(lease_sweep 마지막 실행 없음, watchdog 마지막 실행 2026-10-24T00:00:00.000Z)"* && "$SR_BG" != *schedule_tick* ]]'
    # shellcheck disable=SC2034
    SR_BGOK="$( OMK_SMOKE_READY_WAIT=0
        smoke_code() { printf '{"success":true,"data":{"ready":false,"onlineNodes":1,"dbConnected":true,"defaultModel":{"id":"x","listed":false},"background":{"ok":true,"loops":{}}}}' > "$1"; printf 503; }
        smoke_check_ready "$SM" || printf '%s' "$SMOKE_WHY" )"
    ok "smoke ready: 백그라운드가 정상이면 그 사유를 붙이지 않는다" '[[ "$SR_BGOK" == *"기본 모델"* && "$SR_BGOK" != *"백그라운드"* ]]'
    # shellcheck disable=SC2034  # OMK_SMOKE_READY_WAIT 는 smoke_check_ready 가 읽는다
    eq "smoke ready: 본문을 읽지 못하면 코드만 적는다" "$( OMK_SMOKE_READY_WAIT=0; smoke_code() { printf 'not json' > "$1"; printf 503; }; smoke_check_ready "$SM" || printf '%s' "$SMOKE_WHY" )" "/ready → 503"
else
    echo "SKIP smoke ready: 백그라운드 루프 사유 (node 가 없거나 .node-version 과 다름)"
fi

# ── 검사 고르기: 릴리스를 따르는 환경은 쓰기 없는 검사만(채팅 제외), 그 밖은 채팅까지 ──
eq "smoke: 브랜치 환경은 채팅까지" "$(smoke_checks_for "$SM")" "health manifest generated login ready chat"
printf 'OMK_TRACK=release\n' >> "$SM/.env"
eq "smoke: 릴리스 환경은 채팅 제외" "$(smoke_checks_for "$SM")" "health manifest generated login ready"
# shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
SM_REL="$(
    load_toolchain() { :; }
    smoke_check_health() { return 0; }; smoke_check_manifest() { return 0; }; smoke_check_generated() { return 0; }
    smoke_check_login() { return 0; }; smoke_check_ready() { echo ran-ready; return 0; }; smoke_check_chat() { echo ran-chat; return 0; }
    cmd_env_smoke smk 2>&1; echo "rc=$?"
)"
ok "smoke: 릴리스 환경은 채팅을 보내지 않는다" '[[ "$SM_REL" == *ran-ready* && "$SM_REL" != *ran-chat* && "$SM_REL" == *rc=0* ]]'
printf 'PORT=52417\nOMK_WEB_PORT=3010\n' > "$SM/.env"

# ── 결과 표지: 확인한 커밋에 GitHub 커밋 상태를 붙인다 (dev → main 자동 머지의 필수 체크가 읽는다) ──
eq "status: https 원격"  "$( git -C "$SM" remote add origin https://github.com/openmake/openmake_llm.git; status_repo_slug "$SM" )" "openmake/openmake_llm"
eq "status: ssh 원격"    "$( git -C "$SM" remote set-url origin git@github.com:openmake/openmake_llm.git; status_repo_slug "$SM" )" "openmake/openmake_llm"
eq "status: 표지 이름"   "$(status_context staging)" "omk/env-staging"
ok "status: 토큰이 없으면 붙이지 않는다" '! status_post "$SM" smk "$SM_SHA" success ok >/dev/null 2>&1'
printf 'OMK_STATUS_TOKEN=t0ken\n' >> "$SM/.env"
# shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
ST_ARGS="$( curl() { printf '%s\n' "$@" > "$TMP/st-args"; printf 201; }; status_post "$SM" smk "$SM_SHA" failure "채팅 실패" >/dev/null 2>&1; cat "$TMP/st-args" )"
ok "status: 그 커밋의 statuses 로 보낸다" '[[ "$ST_ARGS" == *"/repos/openmake/openmake_llm/statuses/$SM_SHA"* ]]'
ok "status: 표지 이름과 결과를 담는다"    '[[ "$ST_ARGS" == *"\"context\":\"omk/env-smk\""* && "$ST_ARGS" == *"\"state\":\"failure\""* ]]'
ok "status: 토큰을 헤더로 보낸다"         '[[ "$ST_ARGS" == *"Authorization: Bearer t0ken"* ]]'
ok "status: 201 이 아니면 실패"           '! ( curl() { printf 403; }; status_post "$SM" smk "$SM_SHA" success ok >/dev/null 2>&1 )'
ST_N="$(
    status_post() { echo post; }
    status_report smk "$SM_SHA" success ok; status_report smk "$SM_SHA" success ok; status_report smk "$SM_SHA" failure 실패
)"
eq "status: 같은 커밋·같은 결과는 한 번만" "$(printf '%s\n' "$ST_N" | grep -c post)" "2"
rm -f "$(status_marker smk)"
( status_post() { return 1; }; status_report smk "$SM_SHA" success ok ) >/dev/null 2>&1
ok "status: 못 붙였으면 기억하지 않는다" '[[ ! -f "$(status_marker smk)" ]]'

# ── approve 직후 release-verified 깨우기 (workflow_dispatch) ──
ok "dispatch: 토큰이 없으면 깨우지 않는다" '! ( curl() { touch "$TMP/rv-called"; printf 204; }; release_verified_dispatch "$SM" >/dev/null 2>&1 ) && [[ ! -f "$TMP/rv-called" ]]'
printf 'OMK_DISPATCH_TOKEN=d1sp\n' >> "$SM/.env"
# shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
RV_ARGS="$( curl() { printf '%s\n' "$@" > "$TMP/rv-args"; printf 204; }; release_verified_dispatch "$SM" >/dev/null 2>&1; echo "rc=$?"; cat "$TMP/rv-args" )"
ok "dispatch: 204 면 성공"                 '[[ "$RV_ARGS" == rc=0* ]]'
ok "dispatch: 워크플로 dispatches 로 보낸다" '[[ "$RV_ARGS" == *"/repos/openmake/openmake_llm/actions/workflows/release-verified.yml/dispatches"* ]]'
ok "dispatch: main 을 깨운다"              '[[ "$RV_ARGS" == *"\"ref\":\"main\""* && "$RV_ARGS" == *"Authorization: Bearer d1sp"* ]]'
ok "dispatch: 204 가 아니면 실패"          '! ( curl() { printf 403; }; release_verified_dispatch "$SM" >/dev/null 2>&1 )'

# ── 갱신 → 스모크 → 표지 (autoupdate 가 부른다) ──
# shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
UR="$(
    cmd_env_update() { return 2; }; status_report() { echo "report $2 $3"; }; cmd_env_smoke() { echo smoke; }
    env_update_report smk --if-behind >/dev/null 2>&1; echo "rc=$?"
    env_update_report smk --if-behind 2>/dev/null
)"
ok "report: 갱신 실패는 실패 표지"       '[[ "$UR" == *"report $SM_SHA failure"* ]]'
ok "report: 갱신 실패면 스모크를 돌리지 않는다" '[[ "$UR" != *smoke* ]]'
ok "report: 갱신 실패의 종료 코드를 넘긴다" '[[ "$UR" == *rc=2* ]]'
rm -f "$(status_marker smk)"
eq "report: 갱신 뒤 스모크를 표지와 함께" "$( cmd_env_update() { :; }; cmd_env_smoke() { echo "smoke $*"; }; env_update_report smk --if-behind 2>/dev/null )" "smoke smk --report"
printf '%s success' "$SM_SHA" > "$(status_marker smk)"
eq "report: 통과를 기록한 커밋은 다시 보지 않는다" "$( cmd_env_update() { :; }; cmd_env_smoke() { echo smoke; }; env_update_report smk --if-behind 2>/dev/null )" ""
printf '%s failure' "$SM_SHA" > "$(status_marker smk)"
eq "report: 실패로 남은 커밋은 다시 본다" "$( cmd_env_update() { :; }; cmd_env_smoke() { echo smoke; }; env_update_report smk --if-behind 2>/dev/null )" "smoke"
rm -f "$(status_marker smk)"
# pull 은 됐는데 빌드가 실패한 커밋은 HEAD 가 이미 원격과 같다 — 다음 주기에 "최신이면 건너뛰기"를 그대로 두면
# 갱신 없이 예전 빌드본을 스모크해 그 커밋에 통과를 붙인다. 지난 갱신이 실패했으면 건너뛰지 않고 다시 갱신한다.
( cmd_env_update() { return 2; }; status_report() { :; }; env_update_report smk --if-behind --yes ) >/dev/null 2>&1
ok "report: 갱신 실패를 기억한다" '[[ -f "$(update_failed_marker smk)" ]]'
eq "report: 지난 갱신이 실패했으면 건너뛰지 않고 다시 배포까지 한다" \
    "$( cmd_env_update() { echo "update $*"; }; cmd_env_smoke() { :; }; env_update_report smk --if-behind --yes 2>/dev/null )" "update smk --yes --redeploy"
( cmd_env_update() { :; }; cmd_env_smoke() { :; }; env_update_report smk --if-behind --yes ) >/dev/null 2>&1
ok "report: 갱신이 되면 기억을 지운다" '[[ ! -f "$(update_failed_marker smk)" ]]'
eq "report: 평소에는 최신이면 건너뛴다" \
    "$( cmd_env_update() { echo "update $*"; }; cmd_env_smoke() { :; }; env_update_report smk --if-behind --yes 2>/dev/null )" "update smk --if-behind --yes"
rm -f "$(status_marker smk)"
# --redeploy: 하위 openmake_llm.sh 가 실제로 다시 빌드·배포하는가 — 래퍼 인자만 보던 테스트는 "HEAD 같음 → deploy 생략" 을 놓쳤다
RD="$TMP/redeploy"; mkdir -p "$RD/.git"
printf '#!/usr/bin/env bash\necho "osh $*" >> "%s/calls"\n' "$RD" > "$RD/openmake_llm.sh"; chmod +x "$RD/openmake_llm.sh"
redeploy_probe() { # $1=트랙(release|"") $2=릴리스가 앞섰나(0|1) $3…=update 인자 → openmake_llm.sh 호출 기록
    # RP_IMAGES=1 이면 런타임 이미지 빌드도 기록한다(그 결과 RUNTIME_CHANGED=RP_RT_CHANGED). RP_IMAGES=real 이면 실제
    # runtime_images_ensure 를 빌드가 전부 실패하는 가짜 docker 로 돌린다. RP_RC=1 이면 끝에 update 종료 코드를 붙인다.
    : > "$RD/calls"
    ( RP_TRACK="$1" RP_BEHIND="$2"; shift 2   # cmd_env_update 의 지역 변수(track)와 이름이 겹치면 동적 범위로 가려진다
      log_info() { :; }; log_ok() { :; }; log_step() { :; }; log_warn() { :; }
      llm_dir() { echo "$RD"; }; bench_dir() { echo "$TMP/no-bench"; }; load_toolchain() { :; }
      dotenv_get() { [[ "$2" == OMK_TRACK ]] && echo "$RP_TRACK"; return 0; }
      release_behind() { [[ "$RP_BEHIND" == 1 ]]; }; repo_behind() { return 1; }
      restore_lockfiles() { :; }; searxng_ensure() { :; }; env_backup_run() { :; }; release_gate_enforce() { :; }; release_ff_guard() { :; }
      if [[ "${RP_IMAGES:-}" == real ]]; then
          docker() { case "$1" in info) return 0 ;; build) echo "build $4" >> "$RD/calls"; return 1 ;; esac; return 0; }
      else
          runtime_images_ensure() { [[ -z "${RP_IMAGES:-}" ]] || echo images >> "$RD/calls"; RUNTIME_CHANGED="${RP_RT_CHANGED:-0}"; }
      fi
      ops_sandbox_guard() { :; }; litellm_dir() { echo "$TMP/no-litellm"; }
      bench_update() { :; }; proxy_dir() { echo "$TMP/no-proxy"; }
      git() { case "$*" in *"merge -q --ff-only"*) return 0 ;; *"rev-parse HEAD"*) echo deadbeef ;; *) command git "$@" ;; esac; }
      lockfile_changed() { [[ "${RP_LOCK:-0}" == 1 ]]; }; deps_install() { echo "deps" >> "$RD/calls"; }
      # shellcheck disable=SC2034  # cmd_env_update 가 읽는다
      RELEASE_TAG=v9.9.9; cmd_env_update smk "$@" ) >/dev/null 2>&1; local rc=$?
    tr '\n' '|' < "$RD/calls"
    [[ -z "${RP_RC:-}" ]] || printf 'rc=%s' "$rc"
}
eq "redeploy: 일반 트랙은 update --force"            "$(redeploy_probe '' 0 --yes --redeploy)" "osh update --yes --force|"
eq "redeploy: 일반 트랙 평소엔 종전 그대로"          "$(redeploy_probe '' 0 --yes)" "osh update --yes|"
eq "redeploy: 릴리스가 최신이어도 다시 deploy"       "$(redeploy_probe release 0 --yes --redeploy)" "osh deploy --yes|"
eq "redeploy: 릴리스가 최신이면 평소엔 생략"         "$(redeploy_probe release 0 --yes)" ""
eq "redeploy: 릴리스가 앞섰으면 종전대로 한 번 deploy" "$(redeploy_probe release 1 --yes --redeploy)" "osh deploy --yes|"
# 릴리스 track: ff 로 받은 범위에 package-lock.json 이 있으면 deploy 전에 의존성을 맞춘다 — 최신이면(ff 없음) 설치하지 않는다
eq "deps: 릴리스 ff 가 lock 을 바꿨으면 설치 → deploy"   "$(RP_LOCK=1 redeploy_probe release 1 --yes)" "deps|osh deploy --yes|"
eq "deps: lock 그대로면 종전대로 deploy 만"              "$(RP_LOCK=0 redeploy_probe release 1 --yes)" "osh deploy --yes|"
eq "deps: 최신(ff 없음)이면 --redeploy 여도 설치 안 함"   "$(RP_LOCK=1 redeploy_probe release 0 --yes --redeploy)" "osh deploy --yes|"
# 런타임 이미지: 릴리스 배포는 deploy(앱 재시작 → auto_spawn MCP 서버 기동) 전에 새 소스로 빌드한다 — v1.164.0 은 앱이 먼저 떠
# MCP 서버가 Xvfb 없는 옛 이미지로 떴다. 그 빌드가 옛 컨테이너를 봤어도 deploy 가 재시작했으므로 한 번 더 재시작하지 않는다.
eq "images: 릴리스 배포는 의존성 설치 뒤·deploy 전에 빌드"  "$(RP_IMAGES=1 RP_LOCK=1 RP_RT_CHANGED=1 redeploy_probe release 1 --yes)" "deps|images|osh deploy --yes|"
eq "images: --redeploy 도 deploy 전에 빌드"                 "$(RP_IMAGES=1 RP_RT_CHANGED=1 redeploy_probe release 0 --yes --redeploy)" "images|osh deploy --yes|"
eq "images: 최신 릴리스(배포 없음)도 빌드 — 옛 MCP 서버면 재시작" "$(RP_IMAGES=1 RP_RT_CHANGED=1 redeploy_probe release 0 --yes)" "images|osh restart|"
eq "images: 최신 릴리스 · 바뀐 것 없으면 재시작 안 함"      "$(RP_IMAGES=1 RP_RT_CHANGED=0 redeploy_probe release 0 --yes)" "images|"
eq "images: 일반 트랙은 update 뒤 빌드 — 옛 MCP 서버면 재시작" "$(RP_IMAGES=1 RP_RT_CHANGED=1 redeploy_probe '' 0 --yes)" "osh update --yes|images|osh restart|"
eq "images: 일반 트랙 · 바뀐 것 없으면 재시작 안 함"        "$(RP_IMAGES=1 RP_RT_CHANGED=0 redeploy_probe '' 0 --yes)" "osh update --yes|images|"
eq "images: 빌드가 실패해도 릴리스 갱신은 deploy 까지 간다" "$(RP_IMAGES=real RP_RC=1 redeploy_probe release 1 --yes)" \
   "build openmake-egress-proxy:latest|build openmake-mcp-runtime:smk|osh deploy --yes|rc=0"
eq "images: 빌드가 실패해도 일반 트랙 갱신은 끝난다"        "$(RP_IMAGES=real RP_RC=1 redeploy_probe '' 0 --yes)" \
   "osh update --yes|build openmake-egress-proxy:latest|build openmake-mcp-runtime:smk|rc=0"
# Promotion uses trusted orchestration after merged-dev CI; the old environment-dev gate is retired.
PW="$HERE/../../.github/workflows/promote.yml"
ok "promote: trusted orchestration" "grep -q 'github.mjs promote' '$PW' && grep -q 'github.event.repository.default_branch' '$PW'"
ok "promote: retired environment-dev gate removed" "! grep -q 'omk/env-dev' '$PW'"
# autoupdate: 표지 토큰을 넣은 환경만 갱신 뒤 스모크·표지까지 간다 — 토큰이 없으면 지금까지와 같다.
mkdir -p "$SM/scripts/env"; : > "$SM/scripts/env/omk.sh"
# shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
AU="$( load_toolchain() { :; }; require_pm2() { :; }; pm2() { [[ "$1" != start ]] || printf '%s ' "$@" > "$TMP/pm2-args"; [[ "$1" != describe ]]; }; cmd_env_autoupdate smk >/dev/null 2>&1; cat "$TMP/pm2-args" )"
ok "autoupdate: 토큰이 있으면 --report"  '[[ "$AU" == *"env update smk --if-behind --yes --report"* ]]'
printf 'PORT=52417\n' > "$SM/.env"
# shellcheck disable=SC2034  # 아래 ok 의 eval 문자열이 읽는다
AU="$( load_toolchain() { :; }; require_pm2() { :; }; pm2() { [[ "$1" != start ]] || printf '%s ' "$@" > "$TMP/pm2-args"; [[ "$1" != describe ]]; }; cmd_env_autoupdate smk >/dev/null 2>&1; cat "$TMP/pm2-args" )"
ok "autoupdate: 토큰이 없으면 예전 그대로" '[[ "$AU" == *"--if-behind --yes "* && "$AU" != *--report* ]]'

# staging 은 Cloudflare Tunnel 없이 Tailscale 로 접속하고, online 안내는 유지한다.
summary_probe() (
    llm_dir() { echo "$TMP/no-llm"; }
    bench_dir() { echo "$TMP/no-bench"; }
    dotenv_get() { case "$2" in OMK_PROXY_PORT) echo 43210 ;; OMK_ENV_HOSTS) echo tailhost ;; OMK_APP_URL) echo http://localhost:3000 ;; esac; }
    search_line() { :; }
    litellm_line() { :; }
    default_model_base() { :; }
    https_root_ca_out() { :; }
    env_summary "$1"
)
# shellcheck disable=SC2034  # ok below evaluates this summary variable
STAGING_SUMMARY="$(summary_probe staging)"
# shellcheck disable=SC2034  # ok below evaluates this summary variable
ONLINE_SUMMARY="$(summary_probe online)"
ok "status staging: Tailscale 직접 접속 안내" '[[ "$STAGING_SUMMARY" == *"Tailscale 호스트명:43210"* ]]'
ok "status staging: 터널 설정 참조 없음" '[[ "$STAGING_SUMMARY" != *"cloudflared"* ]]'
ok "status online: 기존 터널 안내 유지" '[[ "$ONLINE_SUMMARY" == *"scripts/cloudflared/config.yml.example"* ]]'

# ── 뷰어: exporter 의 .env 경로를 vendor 준비와 nginx mount 에 함께 전달 ──
viewer_data_probe() {
    local probe="$TMP/viewer-probe" configured="$1"
    mkdir -p "$probe/infra/artifact-viewer"
    printf 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' > "$probe/.env"
    [[ -z "$configured" ]] || printf 'ARTIFACT_VIEWER_DATA_DIR="%s"\n' "$configured" >> "$probe/.env"
    [[ -z "${3:-}" ]] || printf '%s\n' "$3" >> "$probe/.env"
    printf '#!/usr/bin/env bash\nprintf "vendor:%%s\\n" "${ARTIFACT_VIEWER_DATA_DIR:-UNSET}" >> "$VIEWER_PROBE_LOG"\n' > "$probe/infra/artifact-viewer/fetch-vendor.sh"
    : > "$probe/calls"
    ( export VIEWER_PROBE_LOG="$probe/calls"
      if [[ $# -ge 2 && "$2" != __UNSET__ ]]; then export ARTIFACT_VIEWER_DATA_DIR="$2"; else unset ARTIFACT_VIEWER_DATA_DIR; fi
      docker() {
          [[ "$1" != compose ]] || {
              printf 'compose:%s\n' "${ARTIFACT_VIEWER_DATA_DIR:-UNSET}" >> "$VIEWER_PROBE_LOG"
              printf 'arg:%s\n' "$@" >> "$VIEWER_PROBE_LOG"
          }
          return 0
      }
      viewer_ensure "$probe"
    ) >/dev/null 2>&1
    cat "$probe/calls"
}
VD="$(viewer_data_probe "$TMP/published artifacts")"
eq "viewer: vendor 와 compose 에 설정 경로 전달(공백 포함)" "$(printf '%s\n' "$VD" | head -2)" "$(printf 'vendor:%s\ncompose:%s' "$TMP/published artifacts" "$TMP/published artifacts")"
eq "viewer: compose 가 앱 .env 를 명시적으로 읽음" "$(printf '%s\n' "$VD" | grep -A1 '^arg:--env-file$')" "$(printf 'arg:--env-file\narg:%s' "$TMP/viewer-probe/.env")"
VD="$(viewer_data_probe '')"
eq "viewer: 미설정 시 같은 repo 기본 경로 사용" "$(printf '%s\n' "$VD" | head -2)" "$(printf 'vendor:%s\ncompose:%s' "$TMP/viewer-probe/data/artifact-viewer" "$TMP/viewer-probe/data/artifact-viewer")"
VD="$(viewer_data_probe 'data/published artifacts')"
eq "viewer: 상대 경로도 앱 repo 기준으로 mount" "$(printf '%s\n' "$VD" | head -2)" "$(printf 'vendor:%s\ncompose:%s' "$TMP/viewer-probe/data/published artifacts" "$TMP/viewer-probe/data/published artifacts")"
VD="$(viewer_data_probe "$TMP/from-file" "$TMP/from-shell")"
eq "viewer: shell 환경이 .env 보다 우선" "$(printf '%s\n' "$VD" | head -2)" "$(printf 'vendor:%s\ncompose:%s' "$TMP/from-shell" "$TMP/from-shell")"
VD="$(viewer_data_probe '' __UNSET__ 'ARTIFACT_VIEWER_DATA_DIR=/data/artifacts # publications')"
eq "viewer: 인라인 주석은 경로에 포함하지 않음" "$(printf '%s\n' "$VD" | head -2)" "$(printf 'vendor:/data/artifacts\ncompose:/data/artifacts')"
VD="$(viewer_data_probe '' __UNSET__ 'ARTIFACT_VIEWER_DATA_DIR="/data/hash # file" # publications')"
eq "viewer: 따옴표 내부 hash 는 보존하고 외부 주석만 제거" "$(printf '%s\n' "$VD" | head -2)" "$(printf 'vendor:/data/hash # file\ncompose:/data/hash # file')"
VD="$(viewer_data_probe "$TMP/from-file" '')"
eq "viewer: 명시적인 빈 shell 환경이면 backend 기본 경로 사용" "$(printf '%s\n' "$VD" | head -2)" "$(printf 'vendor:%s\ncompose:%s' "$TMP/viewer-probe/data/artifact-viewer" "$TMP/viewer-probe/data/artifact-viewer")"

# ── 뷰어 vendor 갱신 (update): 뷰어 환경만 fetch-vendor.sh 를 부르고, 실패해도 갱신을 멈추지 않는다 ──
vendor_probe() { # $1=.env 내용 $2=fetch-vendor.sh 종료 코드 [$3=미리 만들 폴더(llm 폴더 기준)] → "부른 기록|함수 종료 코드", 화면 출력은 $TMP/vendor-probe/out
    local probe="$TMP/vendor-probe"
    rm -rf "$probe"; mkdir -p "$probe/infra/artifact-viewer"
    [[ -z "${3:-}" ]] || mkdir -p "$probe/$3"
    printf '%b' "$1" > "$probe/.env"
    cat > "$probe/infra/artifact-viewer/fetch-vendor.sh" <<'EOF'
#!/usr/bin/env bash
printf 'vendor:%s ' "${ARTIFACT_VIEWER_DATA_DIR:-UNSET}" >> "$VENDOR_PROBE_LOG"
[[ "$VENDOR_PROBE_RC" == 0 ]] || echo "✗ mermaid.min.js 을 받지 못했습니다" >&2
exit "$VENDOR_PROBE_RC"
EOF
    local rc=0; : > "$probe/calls"
    ( unset ARTIFACT_VIEWER_DATA_DIR; export VENDOR_PROBE_LOG="$probe/calls" VENDOR_PROBE_RC="$2"; viewer_vendor_refresh "$probe" ) > "$probe/out" 2>&1 || rc=$?
    printf '%s|%s' "$(cat "$probe/calls")" "$rc"
}
VP="$TMP/vendor-probe"
eq "vendor: 뷰어 환경은 데이터 경로로 부른다" "$(vendor_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' 0)" "vendor:$VP/data/artifact-viewer |0"
ok "vendor: 맞췄으면 알린다" 'grep -q "artifact-viewer vendor → $VP/data/artifact-viewer/vendor" "$VP/out"'
eq "vendor: .env 의 상대 경로는 llm 폴더 기준" "$(vendor_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\nARTIFACT_VIEWER_DATA_DIR=data/pub\n' 0)" "vendor:$VP/data/pub |0"
eq "vendor: 뷰어를 켜지 않은 환경은 부르지 않는다" "$(vendor_probe 'PORT=52416\n' 0)" "|0"
ok "vendor: 뷰어를 켜지 않은 환경은 아무것도 출력하지 않는다" '[[ ! -s "$VP/out" ]]'
eq "vendor: 뷰어가 설치되지 않는 포트(기본 인스턴스 아님)는 부르지 않는다" "$(vendor_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52417\n' 0)" "|0"
eq "vendor: 받기 실패여도 갱신은 계속(종료 0)" "$(vendor_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' 1)" "vendor:$VP/data/artifact-viewer |0"
ok "vendor: 실패는 경고와 다시 돌릴 명령을 남긴다" 'grep -q "WARN.*vendor 를 맞추지 못했습니다.*fetch-vendor.sh" "$VP/out" && grep -q "mermaid.min.js 을 받지 못했습니다" "$VP/out"'
eq "vendor: omk 로 설치한 뷰어는 vendor 폴더가 없어도 맞춘다(ARTIFACT_VIEWER_ENABLED 와 함께여도)" "$(vendor_probe 'OMK_ARTIFACT_VIEWER=1\nARTIFACT_VIEWER_ENABLED=true\nPORT=52416\n' 0)" "vendor:$VP/data/artifact-viewer |0"
# omk 밖에서 띄운 뷰어(운영 — ARTIFACT_VIEWER_ENABLED=true, OMK_ARTIFACT_VIEWER 없음): 데이터 경로에 vendor 폴더가 이미 있을 때만
eq "vendor: 손으로 띄운 뷰어는 vendor 폴더가 있으면 맞춘다" "$(vendor_probe 'ARTIFACT_VIEWER_ENABLED=true\nPORT=52416\n' 0 data/artifact-viewer/vendor)" "vendor:$VP/data/artifact-viewer |0"
ok "vendor: 손으로 띄운 뷰어도 맞췄으면 알린다" 'grep -q "artifact-viewer vendor → $VP/data/artifact-viewer/vendor" "$VP/out"'
eq "vendor: 손으로 띄운 뷰어 — 따옴표 값·.env 의 상대 경로" "$(vendor_probe 'ARTIFACT_VIEWER_ENABLED="true"\nPORT=52416\nARTIFACT_VIEWER_DATA_DIR=data/pub\n' 0 data/pub/vendor)" "vendor:$VP/data/pub |0"
eq "vendor: 손으로 띄운 뷰어인데 vendor 폴더가 없으면 부르지도 만들지도 않는다" "$(vendor_probe 'ARTIFACT_VIEWER_ENABLED=true\nPORT=52416\n' 0 data/artifact-viewer/a)|$([[ -e "$VP/data/artifact-viewer/vendor" ]] && echo made)" "|0|"
ok "vendor: vendor 폴더가 없으면 확인할 것과 돌릴 명령을 경고한다" 'grep -q "WARN.*ARTIFACT_VIEWER_ENABLED=true 인데 $VP/data/artifact-viewer/vendor 가 없어.*/srv 마운트.*fetch-vendor.sh" "$VP/out"'
eq "vendor: .env 의 다른 경로에 vendor 가 없으면 기본 경로에 있어도 부르지 않는다" "$(vendor_probe 'ARTIFACT_VIEWER_ENABLED=true\nPORT=52416\nARTIFACT_VIEWER_DATA_DIR=data/pub\n' 0 data/artifact-viewer/vendor)" "|0"
eq "vendor: ARTIFACT_VIEWER_ENABLED 가 true 가 아니면 부르지 않는다(백엔드와 같은 판정)" "$(vendor_probe 'ARTIFACT_VIEWER_ENABLED=TRUE\nPORT=52416\n' 0 data/artifact-viewer/vendor)" "|0"
ok "vendor: ARTIFACT_VIEWER_ENABLED 가 true 가 아니면 아무것도 출력하지 않는다" '[[ ! -s "$VP/out" ]]'
eq "vendor: 손으로 띄운 뷰어도 :52416 이 아니면 부르지 않는다(데이터 경로를 함께 쓰는 다른 환경)" "$(vendor_probe 'ARTIFACT_VIEWER_ENABLED=true\nPORT=52417\n' 0 data/artifact-viewer/vendor)" "|0"
ok "vendor: :52416 이 아니면 아무것도 출력하지 않는다" '[[ ! -s "$VP/out" ]]'
eq "vendor: 손으로 띄운 뷰어도 받기 실패여도 갱신은 계속(종료 0)" "$(vendor_probe 'ARTIFACT_VIEWER_ENABLED=true\nPORT=52416\n' 1 data/artifact-viewer/vendor)" "vendor:$VP/data/artifact-viewer |0"

# ── 뷰어 컨테이너 설정 (update): omk 로 설치한 뷰어만, docker-compose.yml·nginx.conf 가 바뀌었을 때만 다시 올린다 ──
# docker 는 전부 가짜다(실제 컨테이너를 건드리지 않는다). 부른 것을 한 줄씩 적는다:
#   info · inspect · compose <하위 명령> src=<OMK_VIEWER_SRC> data=<ARTIFACT_VIEWER_DATA_DIR> · run <인자>
ctr_probe() { # $1=.env 내용 $2=컨테이너 라벨 "프로젝트|omk.src"(__NONE__=컨테이너 없음, __SRC__=지금 파일의 cksum) [$3=docker info 종료 코드 $4=nginx -t 종료 코드 $5=up 종료 코드] → "기록(;로 이음)|함수 종료 코드", 화면 출력은 $TMP/ctr-probe/out
    # 가짜 docker 가 읽는 값은 viewer_container_refresh 의 local 과 이름이 겹치지 않게 ctr_ 를 붙인다(bash 는 동적 범위).
    local probe="$TMP/ctr-probe" ctr_info_rc="${3:-0}" ctr_check_rc="${4:-0}" ctr_up_rc="${5:-0}" ctr_labels rc=0
    rm -rf "$probe"; mkdir -p "$probe/infra/artifact-viewer"
    printf 'services: {}\n' > "$probe/infra/artifact-viewer/docker-compose.yml"
    printf 'server {}\n' > "$probe/infra/artifact-viewer/nginx.conf"
    printf '%b' "$1" > "$probe/.env"
    ctr_labels="${2//__SRC__/$(viewer_src_hash "$probe")}"
    : > "$probe/calls"
    ( unset ARTIFACT_VIEWER_DATA_DIR OMK_VIEWER_SRC
      docker() {
          case "$1" in
              info) echo info >> "$probe/calls"; return "$ctr_info_rc" ;;
              container) echo inspect >> "$probe/calls"; [[ "$ctr_labels" != __NONE__ ]] || return 1; printf '%s\n' "$ctr_labels" ;;
              compose) # compose --env-file <f> -p <프로젝트> -f <파일> <하위 명령…>
                  printf 'compose %s -p %s %s src=%s data=%s\n' "$3" "$5" "${*:8}" "${OMK_VIEWER_SRC:-}" "${ARTIFACT_VIEWER_DATA_DIR:-}" >> "$probe/calls"
                  if [[ "$8" == config ]]; then echo "nginx:9.9.9-alpine"; return 0; fi
                  return "$ctr_up_rc" ;;
              run) printf 'run %s\n' "${*:2}" >> "$probe/calls"; [[ "$ctr_check_rc" == 0 ]] || echo "nginx: [emerg] unknown directive" >&2; return "$ctr_check_rc" ;;
          esac
          return 0
      }
      viewer_container_refresh "$probe" ) > "$probe/out" 2>&1 || rc=$?
    printf '%s|%s' "$(tr '\n' ';' < "$probe/calls")" "$rc"
}
CP="$TMP/ctr-probe"; CPR="$(mkdir -p "$CP" && cd "$CP" && pwd -P)"
ctr_src() { printf 'services: {}\nserver {}\n' | cksum | tr ' ' '-'; }   # ctr_probe 가 만드는 두 파일의 cksum
CSRC="$(ctr_src)"
CTR_REUP="info;inspect;compose $CP/.env -p openmake-artifact-viewer config --images src=$CSRC data=$CP/data/artifact-viewer;run --rm --add-host host.docker.internal:host-gateway -v $CPR/infra/artifact-viewer/nginx.conf:/etc/nginx/conf.d/default.conf:ro nginx:9.9.9-alpine nginx -t;compose $CP/.env -p openmake-artifact-viewer up -d src=$CSRC data=$CP/data/artifact-viewer;"
eq "ctr: 설정 cksum 은 compose 파일 다음 nginx.conf" "$(mkdir -p "$CP/infra/artifact-viewer" && printf 'services: {}\n' > "$CP/infra/artifact-viewer/docker-compose.yml" && printf 'server {}\n' > "$CP/infra/artifact-viewer/nginx.conf" && viewer_src_hash "$CP")" "$CSRC"
eq "ctr: 설정이 그대로면(라벨 = 지금 cksum) 다시 올리지 않는다" "$(ctr_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' 'openmake-artifact-viewer|__SRC__')" "info;inspect;|0"
ok "ctr: 설정이 그대로면 아무것도 출력하지 않는다" '[[ ! -s "$CP/out" ]]'
eq "ctr: nginx.conf 등이 바뀌었으면(라벨이 옛 cksum) 새 이미지로 nginx -t 를 본 뒤 새 cksum 으로 다시 올린다" "$(ctr_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' 'openmake-artifact-viewer|1-2')" "$CTR_REUP|0"
ok "ctr: 다시 올렸으면 알린다" 'grep -q "OK.*artifact-viewer 컨테이너 설정 반영.*nginx:9.9.9-alpine" "$CP/out"'
eq "ctr: 라벨이 없는 컨테이너(이 기능 전에 띄움)도 한 번 다시 올린다" "$(ctr_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' 'openmake-artifact-viewer|')" "$CTR_REUP|0"
eq "ctr: .env 의 데이터 경로로 올린다" "$(ctr_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\nARTIFACT_VIEWER_DATA_DIR=data/pub\n' 'openmake-artifact-viewer|1-2' | tr ';' '\n' | grep ' up -d ' | sed 's/.* data=//')" "$CP/data/pub"
eq "ctr: 손으로 띄운 뷰어(ARTIFACT_VIEWER_ENABLED=true 만)는 docker 를 부르지도 않는다" "$(ctr_probe 'ARTIFACT_VIEWER_ENABLED=true\nPORT=52416\n' 'artifact-viewer|')" "|0"
ok "ctr: 손으로 띄운 뷰어는 아무것도 출력하지 않는다" '[[ ! -s "$CP/out" ]]'
eq "ctr: 뷰어를 켜지 않은 환경은 docker 를 부르지 않는다" "$(ctr_probe 'PORT=52416\n' 'openmake-artifact-viewer|1-2')" "|0"
eq "ctr: :52416 이 아니면 docker 를 부르지 않는다" "$(ctr_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52417\n' 'openmake-artifact-viewer|1-2')" "|0"
eq "ctr: 키가 있어도 omk 프로젝트가 아닌 컨테이너(손으로 띄운 compose)는 건드리지 않는다" "$(ctr_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' 'artifact-viewer|')" "info;inspect;|0"
ok "ctr: omk 것이 아니라는 경고" 'grep -q "WARN.*openmake-artifact-viewer 는 omk 가 띄운 것이 아닙니다.*artifact-viewer" "$CP/out"'
eq "ctr: 컨테이너가 없으면 만들지 않는다" "$(ctr_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' __NONE__)" "info;inspect;|0"
ok "ctr: 컨테이너가 없다는 경고와 다시 띄울 방법" 'grep -q "WARN.*컨테이너(openmake-artifact-viewer)가 없어.*omk env install" "$CP/out"'
eq "ctr: docker 를 쓸 수 없으면 경고만" "$(ctr_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' 'openmake-artifact-viewer|1-2' 1)" "info;|0"
ok "ctr: docker 를 쓸 수 없다는 경고" 'grep -q "WARN.*docker 를 쓸 수 없어 artifact-viewer 컨테이너 설정을" "$CP/out"'
eq "ctr: 새 설정이 nginx -t 를 통과하지 못하면 떠 있는 컨테이너를 그대로 둔다(up 없음, 종료 0)" "$(ctr_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' 'openmake-artifact-viewer|1-2' 0 1 | tr ';' '\n' | grep -c ' up -d ')|$(ctr_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' 'openmake-artifact-viewer|1-2' 0 1 | sed 's/.*|//')" "0|0"
ok "ctr: nginx -t 실패는 nginx 출력과 함께 경고" 'grep -q "WARN.*nginx -t 를 통과하지 못해 떠 있는 컨테이너를 그대로 둡니다.*unknown directive" "$CP/out"'
eq "ctr: 다시 올리기에 실패해도 갱신은 계속(종료 0)" "$(ctr_probe 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' 'openmake-artifact-viewer|1-2' 0 0 1)" "$CTR_REUP|0"
ok "ctr: 다시 올리기 실패는 확인 명령과 함께 경고" 'grep -q "WARN.*컨테이너를 다시 올리지 못했습니다.*compose -p openmake-artifact-viewer" "$CP/out" && ! grep -q "설정 반영" "$CP/out"'
# 설치(viewer_ensure)도 같은 cksum 라벨로 띄운다 — 설치 직후의 update 가 다시 올리지 않게.
VE="$TMP/viewer-src-probe"; mkdir -p "$VE/infra/artifact-viewer"; printf 'OMK_ARTIFACT_VIEWER=1\nPORT=52416\n' > "$VE/.env"
printf 'services: {}\n' > "$VE/infra/artifact-viewer/docker-compose.yml"; printf 'server {}\n' > "$VE/infra/artifact-viewer/nginx.conf"
printf '#!/usr/bin/env bash\nexit 0\n' > "$VE/infra/artifact-viewer/fetch-vendor.sh"
( unset ARTIFACT_VIEWER_DATA_DIR OMK_VIEWER_SRC; docker() { [[ "$1" != compose ]] || printf 'src=%s\n' "${OMK_VIEWER_SRC:-}" >> "$VE/calls"; return 0; }; viewer_ensure "$VE" >/dev/null 2>&1 )
eq "ctr: 설치도 설정 cksum 을 OMK_VIEWER_SRC 로 넘긴다" "$(cat "$VE/calls" 2>/dev/null)" "src=$CSRC"
# 저장소의 compose 파일이 그 값을 라벨로 받는다(손으로 띄우면 빈 값).
ok "ctr: docker-compose.yml 이 OMK_VIEWER_SRC 를 omk.src 라벨로 받는다" 'grep -qF "omk.src: \"\${OMK_VIEWER_SRC:-}\"" "$HERE/../../infra/artifact-viewer/docker-compose.yml"'
ok "ctr: docker-compose.yml 의 container_name 이 omk 가 보는 이름이다" 'grep -qE "^    container_name: $VIEWER_CONTAINER$" "$HERE/../../infra/artifact-viewer/docker-compose.yml"'

# ── dev sync: 로컬 dev 를 origin/dev 로 ff-only 만 (임시 bare 원격, 네트워크 없음) ──
# 0=최신·앞으로 옮김·건너뛸 이유가 없는 경우, 3=옮기지 못함(변경 사항·갈라짐·다른 작업 트리) — 어느 쪽이든 아무것도 지우지 않는다.
dsg() { local r="$1"; shift; git -C "$r" -c user.email=t@example.com -c user.name=t -c commit.gpgsign=false "$@"; }
ds_new() { # → $TMP/ds-<이름>/{origin.git,up,me}  me 는 dev 를 체크아웃한 클론, up 은 원격에 밀어 넣는 다른 클론
    local d="$TMP/ds-$1"; mkdir -p "$d"
    git init -q --bare "$d/origin.git"
    git init -q "$d/up"; dsg "$d/up" checkout -q -b dev
    echo a > "$d/up/f.txt"; dsg "$d/up" add f.txt; dsg "$d/up" commit -q -m one
    dsg "$d/up" remote add origin "$d/origin.git"; dsg "$d/up" push -q origin dev
    git clone -q -b dev "$d/origin.git" "$d/me" 2>/dev/null
    printf '%s' "$d"
}
ds_advance() { echo "$2" >> "$1/up/f.txt"; dsg "$1/up" commit -q -am "$2"; dsg "$1/up" push -q origin dev; }
ds_rev() { git -C "$1" rev-parse --verify -q "${2:-HEAD}"; }
ds_rc() { dev_sync_branch "$@" >/dev/null 2>&1; echo $?; }

D="$(ds_new latest)"; H0="$(ds_rev "$D/me")"
eq "dev sync: 최신 → 종료 0"             "$(ds_rc "$D/me")" "0"
eq "dev sync: 최신 → 그대로"             "$(ds_rev "$D/me")" "$H0"

D="$(ds_new ff)"; ds_advance "$D" two
# shellcheck disable=SC2034  # ok below evaluates this output variable
DS_OUT="$(dev_sync_branch "$D/me" 2>&1)"; DS_RC=$?
eq "dev sync: 뒤처짐·깨끗 → 종료 0"      "$DS_RC" "0"
eq "dev sync: 뒤처짐·깨끗 → ff"          "$(ds_rev "$D/me")" "$(ds_rev "$D/up")"
ok "dev sync: ff 보고에 커밋 수"         '[[ "$DS_OUT" == *"(1커밋)"* ]]'

D="$(ds_new dirty)"; ds_advance "$D" two; H0="$(ds_rev "$D/me")"; echo mine >> "$D/me/f.txt"
eq "dev sync: 추적 파일 수정 → 종료 3"   "$(ds_rc "$D/me")" "3"
eq "dev sync: 추적 파일 수정 → 그대로"   "$(ds_rev "$D/me")" "$H0"
ok "dev sync: 수정 내용 보존"            'grep -q mine "$D/me/f.txt"'

D="$(ds_new untracked)"; ds_advance "$D" two; echo scratch > "$D/me/new.txt"
eq "dev sync: 추적 안 된 파일만 → 종료 0" "$(ds_rc "$D/me")" "0"
eq "dev sync: 추적 안 된 파일만 → ff"    "$(ds_rev "$D/me")" "$(ds_rev "$D/up")"
ok "dev sync: 추적 안 된 파일 보존"      '[[ -f "$D/me/new.txt" ]]'

D="$(ds_new feature)"; dsg "$D/me" checkout -q -b feature/x; ds_advance "$D" two; H0="$(ds_rev "$D/me")"
eq "dev sync: feature 체크아웃 → 종료 0" "$(ds_rc "$D/me")" "0"
eq "dev sync: feature 체크아웃 → dev 포인터만 앞으로" "$(ds_rev "$D/me" refs/heads/dev)" "$(ds_rev "$D/up")"
eq "dev sync: feature 체크아웃 → HEAD 그대로" "$(git -C "$D/me" symbolic-ref --short HEAD)|$(ds_rev "$D/me")" "feature/x|$H0"

D="$(ds_new worktree)"; dsg "$D/me" checkout -q -b feature/x; git -C "$D/me" worktree add -q "$D/wt" dev 2>/dev/null; ds_advance "$D" two; H0="$(ds_rev "$D/me" refs/heads/dev)"
eq "dev sync: 다른 작업 트리의 dev → 종료 3" "$(ds_rc "$D/me")" "3"
eq "dev sync: 다른 작업 트리의 dev → 그대로" "$(ds_rev "$D/me" refs/heads/dev)" "$H0"

D="$(ds_new diverged)"; ds_advance "$D" two; echo local > "$D/me/g.txt"; dsg "$D/me" add g.txt; dsg "$D/me" commit -q -m local; H0="$(ds_rev "$D/me")"
eq "dev sync: 갈라짐 → 종료 3"           "$(ds_rc "$D/me")" "3"
eq "dev sync: 갈라짐 → 그대로"           "$(ds_rev "$D/me")" "$H0"

D="$(ds_new ahead)"; echo local > "$D/me/g.txt"; dsg "$D/me" add g.txt; dsg "$D/me" commit -q -m local; H0="$(ds_rev "$D/me")"
eq "dev sync: 로컬이 앞섬 → 종료 3"      "$(ds_rc "$D/me")" "3"
eq "dev sync: 로컬이 앞섬 → 그대로"      "$(ds_rev "$D/me")" "$H0"

D="$(ds_new noremote)"; ds_advance "$D" two; H0="$(ds_rev "$D/me")"; git -C "$D/me" remote set-url origin "$TMP/없는-원격"
eq "dev sync: 원격 읽지 못함 → 종료 0"   "$(ds_rc "$D/me")" "0"
eq "dev sync: 원격 읽지 못함 → 그대로"   "$(ds_rev "$D/me")" "$H0"

D="$(ds_new nobranch)"; dsg "$D/me" checkout -q -b feature/x; git -C "$D/me" branch -q -D dev; ds_advance "$D" two
eq "dev sync: 로컬 dev 없음 → 종료 0"    "$(ds_rc "$D/me")" "0"
ok "dev sync: 로컬 dev 없음 → 만들지 않음" '! ds_rev "$D/me" refs/heads/dev >/dev/null'

D="$(ds_new noorigin)"
eq "dev sync: origin 에 그 브랜치 없음 → 종료 0" "$(ds_rc "$D/me" release)" "0"

# omk dev sync — 옮기지 못한 경우는 종료 1 로 알린다
D="$(ds_new cmd)"; ds_advance "$D" two; touch "$D/me/openmake_llm.sh"
# shellcheck disable=SC2034  # dev_locate 가 읽는다
eq "dev sync 명령: 뒤처짐 → 종료 0"      "$( ( OMK_DEV_LLM="$D/me"; cmd_dev sync ) >/dev/null 2>&1; echo $?)" "0"
ds_advance "$D" three; echo mine >> "$D/me/f.txt"
# shellcheck disable=SC2034  # dev_locate 가 읽는다
eq "dev sync 명령: 변경 사항 → 종료 1"   "$( ( OMK_DEV_LLM="$D/me"; cmd_dev sync ) >/dev/null 2>&1; echo $?)" "1"

# ── dev up: 마지막으로 설치한 lock·빌드한 packages/ 와 지금을 비교해 반영한다 ──
# (2026-10-31: 동기화로 lock 이 바뀐 채 기동돼 웹 Module not found 500.) 표식은 node_modules 안 — 지우면 같이 사라진다.
# 설치·빌드는 표식만 찍는다. 준비된 클론(.env·node_modules·dist)이라 setup·dist 검사로는 설치·빌드가 돌지 않는다.
du_new() { # $1=이름 → ds_new 클론을 준비된 작업 클론처럼(lock·packages/ 포함, 표식은 없음)
    local d; d="$(ds_new "$1")"
    mkdir -p "$d/up/packages/shared-types/src"; echo '{"v":1}' > "$d/up/package-lock.json"; echo 'export {}' > "$d/up/packages/shared-types/src/index.ts"
    dsg "$d/up" add -A; dsg "$d/up" commit -q -m base; dsg "$d/up" push -q origin dev; dsg "$d/me" pull -q --ff-only
    touch "$d/me/openmake_llm.sh"; : > "$d/me/.env"
    mkdir -p "$d/me/node_modules" "$d/me/packages/shared-types/dist" "$d/me/packages/plugin-contracts/dist"
    printf '%s' "$d"
}
du_push() { # $1=D $2=경로 $3=내용 — up 에서 커밋해 origin/dev 로
    mkdir -p "$(dirname "$1/up/$2")"; echo "$3" > "$1/up/$2"
    dsg "$1/up" add -A; dsg "$1/up" commit -q -m "$2"; dsg "$1/up" push -q origin dev
}
du_lock()  { ( DEV_LLM="$1/me"; dev_lock_hash ); }
du_pkgs()  { ( DEV_LLM="$1/me"; dev_packages_hash ); }
du_mark()  { du_lock "$1" > "$1/me/node_modules/.omk-installed-lock"; du_pkgs "$1" > "$1/me/node_modules/.omk-built-packages"; }   # 지금 상태로 설치·빌드했던 클론
du_lmark() { cat "$1/me/node_modules/.omk-installed-lock" 2>/dev/null; }
du_pmark() { cat "$1/me/node_modules/.omk-built-packages" 2>/dev/null; }
DU_DEPS_RC=0   # 0 이 아니면 가짜 deps_install 이 그 코드로 끝난다(실제는 die)
du_out() { # $1=D 나머지=cmd_dev_up 인자 → 출력 전체(표준 출력)
    local d="$1"; shift
    (
        OMK_ROOT="$TMP/du-sync-root"
        # shellcheck disable=SC2034  # cmd_dev_up 이 읽는다
        dev_locate() { DEV_LLM="$d/me"; DEV_BENCH=""; }
        dev_warn_legacy() { :; }; load_toolchain() { :; }; install_wrapper() { :; }; dev_apply_hosts() { :; }
        dev_compose() { :; }; dev_searxng() { :; }; dev_llm_up() { :; }; cmd_dev_status() { :; }
        cmd_dev_setup() { mkdir -p "$DEV_LLM/node_modules"; echo setup; }
        deps_install() { echo "deps_install $1"; [[ $DU_DEPS_RC -eq 0 ]] || exit "$DU_DEPS_RC"; }
        dev_build_packages() { echo build_packages; }
        cmd_dev_up "$@" 2>/dev/null
    )
}
du_run() { du_out "$@" | grep -E '^(setup|deps_install|build_packages)' | tr '\n' ' '; }   # 찍힌 표식(공백으로 이은 한 줄)
D="$(du_new mk-none)"
eq "dev up: 표식 없음 → 설치 뒤 빌드(각 1회)"  "$(du_run "$D" deps)" "deps_install $D/me build_packages "
eq "dev up: 설치 뒤 lock 표식 기록"           "$(du_lmark "$D")" "$(du_lock "$D")"
eq "dev up: 빌드 뒤 packages 표식 기록"       "$(du_pmark "$D")" "$(du_pkgs "$D")"
ok "dev up: lock 표식은 해시"                  '[[ "$(du_lmark "$D")" =~ ^[0-9a-f]{40}$ ]]'
eq "dev up: 표식 = 지금 → 설치·빌드 없음"      "$(du_run "$D" deps)" ""

D="$(du_new mk-sync)"; du_mark "$D"; du_push "$D" package-lock.json '{"v":2}'
eq "dev up: 동기화로 lock 바뀜 → 설치만"       "$(du_run "$D" deps)" "deps_install $D/me "
eq "dev up: 동기화로 HEAD 이동"               "$(ds_rev "$D/me")" "$(ds_rev "$D/up")"
eq "dev up: 새 lock 으로 표식 갱신"            "$(du_lmark "$D")" "$(du_lock "$D")"

D="$(du_new mk-manual)"; du_mark "$D"; echo '{"v":3}' > "$D/me/package-lock.json"; dsg "$D/me" commit -q -am "손으로 pull·브랜치 전환"
eq "dev up --no-sync: 손으로 바꾼 lock → 설치" "$(du_run "$D" deps --no-sync)" "deps_install $D/me "

D="$(du_new mk-fail)"; du_mark "$D"; du_push "$D" package-lock.json '{"v":2}'; L0="$(du_lmark "$D")"
DU_DEPS_RC=2
eq "dev up: 설치 실패 → 빌드·기동 전에 멈춤"   "$(du_run "$D" deps)" "deps_install $D/me "
eq "dev up: 설치 실패 → 표식 그대로"           "$(du_lmark "$D")" "$L0"
DU_DEPS_RC=0
eq "dev up: 실패 뒤 다시 실행 → 다시 설치"      "$(du_run "$D" deps)" "deps_install $D/me "
eq "dev up: 다시 설치 성공 → 표식 갱신"         "$(du_lmark "$D")" "$(du_lock "$D")"

D="$(du_new mk-pkgs)"; du_mark "$D"; du_push "$D" packages/shared-types/src/index.ts 'export const x = 1'
eq "dev up: packages/ 바뀜 → 빌드만"           "$(du_run "$D" deps)" "build_packages "
eq "dev up: 빌드 뒤 packages 표식 갱신"         "$(du_pmark "$D")" "$(du_pkgs "$D")"

D="$(du_new mk-wt)"; du_mark "$D"; echo 'export const y = 2' > "$D/me/packages/shared-types/src/index.ts"
eq "dev up: packages/ 커밋 안 한 수정 → 빌드"   "$(du_run "$D" deps --no-sync)" "build_packages "
eq "dev up: 그 수정 그대로 → 다시 빌드 안 함"   "$(du_run "$D" deps --no-sync)" ""

D="$(du_new mk-both)"; du_mark "$D"; du_push "$D" package-lock.json '{"v":2}'; du_push "$D" packages/shared-types/src/index.ts 'export const z = 3'
eq "dev up: lock·packages/ 같이 → 설치 뒤 빌드" "$(du_run "$D" deps)" "deps_install $D/me build_packages "

D="$(du_new mk-setup)"; rm -rf "$D/me/node_modules"; du_push "$D" package-lock.json '{"v":2}'
eq "dev up: 첫 설치(setup) → 중복 설치·빌드 없음" "$(du_run "$D" deps)" "setup "
eq "dev up: setup 뒤 lock 표식 기록"            "$(du_lmark "$D")" "$(du_lock "$D")"
eq "dev up: setup 뒤 packages 표식 기록"        "$(du_pmark "$D")" "$(du_pkgs "$D")"
eq "dev up: setup 다음 실행 → 설치·빌드 없음"    "$(du_run "$D" deps)" ""

D="$(du_new mk-dirty)"; du_mark "$D"; echo '{"v":"mine"}' > "$D/me/package-lock.json"
eq "dev up: 커밋 안 한 lock 변경 → 설치 안 함"   "$(du_run "$D" deps --no-sync)" ""
eq "dev up: 커밋 안 한 lock 변경 → 내용 보존"    "$(cat "$D/me/package-lock.json")" '{"v":"mine"}'
# 손으로 pull 해 lock 이 바뀌었는데(표식과 다름) 작업 트리 lock 도 더럽다 — 건너뛰고 경로·정리 방법을 알린 뒤, 정리하면 다음 실행이 설치한다
D="$(du_new mk-dirty2)"; du_mark "$D"; L0="$(du_lmark "$D")"
echo '{"v":2}' > "$D/me/package-lock.json"; dsg "$D/me" commit -q -am pull; echo '{"v":"npm"}' > "$D/me/package-lock.json"
# shellcheck disable=SC2034  # ok below evaluates this output variable
DU_OUT="$(du_out "$D" deps --no-sync)"
ok "dev up: 더러운 lock → 설치 안 함"            '[[ "$DU_OUT" != *deps_install* ]]'
ok "dev up: 더러운 lock → 경고에 경로"           '[[ "$DU_OUT" == *"자동 설치를 건너뜁니다: package-lock.json"* ]]'
ok "dev up: 더러운 lock → 정리 방법 안내(클론 경로)" '[[ "$DU_OUT" == *"git -C \"$D/me\" checkout -- package-lock.json"* ]]'
eq "dev up: 건너뛰면 표식 그대로"               "$(du_lmark "$D")" "$L0"
git -C "$D/me" checkout -q -- package-lock.json
eq "dev up: lock 정리 뒤 다음 실행 → 설치"        "$(du_run "$D" deps --no-sync)" "deps_install $D/me "

# 'omk dev setup' 을 따로 돌린 뒤의 'dev up' — setup 이 표식을 남겨 다시 설치·빌드하지 않는다
D="$(du_new mk-setup-alone)"; rm -rf "$D/me/node_modules"
printf '#!/usr/bin/env bash\nmkdir -p node_modules\n' > "$D/me/install.sh"; chmod +x "$D/me/install.sh"
(
    OMK_ROOT="$TMP/du-setup-root"
    # shellcheck disable=SC2034  # cmd_dev_setup 이 읽는다
    dev_locate() { DEV_LLM="$D/me"; DEV_BENCH=""; }
    ensure_git() { :; }; dev_warn_legacy() { :; }; load_toolchain() { :; }; dev_build_packages() { :; }; dev_searxng() { :; }
    stack_ensure() { :; }; omk_docker_host() { :; }; install_wrapper() { :; }
    cmd_dev_setup >/dev/null 2>&1
)
eq "dev setup: lock 표식 기록"                  "$(du_lmark "$D")" "$(du_lock "$D")"
eq "dev setup: packages 표식 기록"              "$(du_pmark "$D")" "$(du_pkgs "$D")"
eq "dev setup 뒤 dev up → 설치·빌드 없음"         "$(du_run "$D" deps --no-sync)" ""

D="$(du_new mk-dist)"; du_mark "$D"; rm -rf "$D/me/packages/plugin-contracts/dist"
eq "dev up: dist 없음 → 빌드(표식과 무관)"       "$(du_run "$D" deps)" "build_packages "

echo ""; echo "omk.test: $PASS passed, $FAIL failed (bash $BASH_VERSION)"
[[ $FAIL -eq 0 ]]
