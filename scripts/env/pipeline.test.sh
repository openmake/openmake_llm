#!/usr/bin/env bash
# shellcheck disable=SC1091,SC2329,SC2034,SC2016 # Fixture overrides are invoked by sourced commands; probe scripts expand later.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
export OMK_ROOT="$TMP/root" OMK_SOURCE_ONLY=1
. "$HERE/omk.sh"
git() { if [[ "${3:-}" == fetch ]]; then return 0; fi; command git "$@"; }
mkdir -p "$OMK_ROOT/staging/llm"
command git -C "$OMK_ROOT/staging/llm" init -q
command git -C "$OMK_ROOT/staging/llm" -c user.name=test -c user.email=t@example.com commit -q --allow-empty -m fixture
sha="$(command git -C "$OMK_ROOT/staging/llm" rev-parse HEAD)"
cmd_env_hold staging
[[ "$(cat "$OMK_ROOT/staging/.pipeline/hold")" == "$sha" ]]
if ( pipeline_update_allowed staging ); then echo 'FAIL: held update allowed'; exit 1; fi
cmd_env_hold staging --release
pipeline_update_allowed staging
mkdir -p "$OMK_ROOT/staging/.pipeline/lock"
if ( pipeline_locked staging true ); then echo 'FAIL: concurrent lock allowed'; exit 1; fi
rmdir "$OMK_ROOT/staging/.pipeline/lock"
if ( pipeline_verify_proof staging "$sha" ); then echo 'FAIL: missing proof allowed'; exit 1; fi
echo 'pipeline shell checks passed'
# 갱신 단계가 실패하면 기억하고, 다음 주기는 HEAD 가 같아도 --redeploy 로 다시 배포한다(성공하면 지운다).
printf 'printf "%%s|%%s\\n" "$*" "${OMK_PIPELINE_RELEASE_SHA:-}" >> "$UPDATE_LOG"; exit "${UPDATE_RC:-0}"\n' > "$TMP/update-probe.sh"
mkdir -p "$OMK_ROOT/online"
(
    SCRIPT_PATH="$TMP/update-probe.sh"; export UPDATE_LOG="$TMP/update-log"
    for e in staging:'' online:"$sha"; do
        env="${e%%:*}" rel="${e#*:}"; : > "$UPDATE_LOG"
        if ( export UPDATE_RC=2; pipeline_update_step "$env" "$rel" ); then echo "FAIL: $env failed update passed"; exit 1; fi
        [[ -f "$(update_failed_marker "$env")" ]] || { echo "FAIL: $env update failure not remembered"; exit 1; }
        pipeline_update_step "$env" "$rel"
        [[ ! -f "$(update_failed_marker "$env")" ]] || { echo "FAIL: $env success kept failure marker"; exit 1; }
        pipeline_update_step "$env" "$rel"
        [[ "$(cat "$UPDATE_LOG")" == "env update $env --yes|$rel"$'\n'"env update $env --yes --redeploy|$rel"$'\n'"env update $env --yes|$rel" ]] || { echo "FAIL: $env retry arguments: $(cat "$UPDATE_LOG")"; exit 1; }
    done
)
echo 'pipeline update failures redeploy on the next run'
# A real fixture checks proof against source, validation, disk and running build IDs.
ldir="$OMK_ROOT/staging/llm"
mkdir -p "$ldir/apps/api/dist"
printf '{"gitHash":"%s"}\n' "$sha" > "$ldir/apps/api/dist/build-info.json"
curl() { printf '{"success":true,"data":{"build":{"gitHash":"%s"}}}\n' "${RUNNING_SHA:-$sha}"; }
cmd_env_hold staging
printf '{"schemaVersion":1,"stage":"staging-validation","sha":"%s","status":"passed","checks":[{"status":"passed"}],"startedAt":"2026-10-20T00:00:00Z","finishedAt":"2026-10-20T00:01:00Z"}\n' "$sha" > "$OMK_ROOT/staging/.pipeline/validation.json"
pipeline_verify_proof staging "$sha"
if ( RUNNING_SHA=abcdef0; pipeline_verify_proof staging "$sha" ) >/dev/null 2>&1; then echo 'FAIL: wrong running SHA allowed'; exit 1; fi
if ( pipeline_verify_proof staging aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ) >/dev/null 2>&1; then echo 'FAIL: stale SHA allowed'; exit 1; fi
printf '{"gitHash":"abcdef0"}' > "$ldir/apps/api/dist/build-info.json"
if ( pipeline_verify_proof staging "$sha" ) >/dev/null 2>&1; then echo 'FAIL: wrong installed build allowed'; exit 1; fi
printf '{"gitHash":"%s"}\n' "$sha" > "$ldir/apps/api/dist/build-info.json"
printf '{"schemaVersion":1,"stage":"staging-validation","sha":"%s","status":"passed","checks":[]}\n' "$sha" > "$OMK_ROOT/staging/.pipeline/validation.json"
if ( pipeline_verify_proof staging "$sha" ) >/dev/null 2>&1; then echo 'FAIL: empty validation allowed'; exit 1; fi
# Pipeline always smokes without a status token and holds the checked SHA.
cmd_env_hold staging --release
command git -C "$ldir" branch -M main
printf 'OMK_TRACK=main\n' > "$ldir/.env"
pipeline_update_step() { printf 'update\n' >> "$TMP/order"; }
cmd_env_smoke() { printf 'smoke\n' >> "$TMP/order"; }
pipeline_validate() { printf 'validate\n' >> "$TMP/order"; }
# 자동 앱 게시는 없어졌다. 서버 .env 에 옛 키(OMK_DESKTOP_PUBLISH=1)가 남아 있어도 게시기를 찾지 않고 검증·hold 까지 간다.
for content in 'OMK_TRACK=main\n' 'OMK_TRACK=main\nOMK_DESKTOP_PUBLISH=1\n'; do
    printf "$content" > "$ldir/.env"; cmd_env_hold staging --release; : > "$TMP/order"
    rc=0; ( node() { printf 'node %s\n' "$*" >> "$TMP/order"; return 1; }; pipeline_run staging ) || rc=$?
    [[ "$rc" == 0 && "$(cat "$TMP/order")" == $'update\nsmoke\nvalidate' ]] || { echo "FAIL: staging ($content) ended with $rc: $(cat "$TMP/order")"; exit 1; }
    [[ "$(cat "$OMK_ROOT/staging/.pipeline/hold")" == "$sha" ]] || { echo "FAIL: staging not held ($content)"; exit 1; }
done
# 승인한 커밋 위에 릴리스 메타데이터만 더한 커밋은 검증 뒤 hold 를 걸지 않는다. 그 밖은 모두 hold.
(
    rel="$OMK_ROOT/rel/llm"; mkdir -p "$rel" "$OMK_ROOT/rel/.pipeline"; command git init -q "$rel"
    commit() { command git -C "$rel" add -A; command git -C "$rel" -c user.name=t -c user.email=t@e commit -qm "$1"; command git -C "$rel" rev-parse HEAD; }
    receipt() { printf '{"schemaVersion":1,"stage":"human-verify","sha":"%s","status":"%s"}\n' "$1" "${2:-passed}" > "$OMK_ROOT/rel/.pipeline/human-verification.json"; }
    printf '{"packages":{".":{}}}\n' > "$rel/release-please-config.json"; printf '{"version":"1.0.0"}\n' > "$rel/package.json"; printf 'old\n' > "$rel/CHANGELOG.md"
    approved="$(commit approved)"
    printf '{"version":"1.0.1"}\n' > "$rel/package.json"; printf 'notes\n' > "$rel/CHANGELOG.md"; released="$(commit release)"
    printf 'code\n' > "$rel/app.js"; coded="$(commit code)"
    if pipeline_release_metadata_only rel "$released"; then echo 'FAIL: no receipt skipped the hold'; exit 1; fi
    receipt "$approved"
    pipeline_release_metadata_only rel "$released" || { echo 'FAIL: release metadata commit held'; exit 1; }
    if pipeline_release_metadata_only rel "$coded"; then echo 'FAIL: code change skipped the hold'; exit 1; fi
    if pipeline_release_metadata_only rel "$approved"; then echo 'FAIL: approved commit itself skipped the hold'; exit 1; fi
    receipt "$released"
    if pipeline_release_metadata_only rel "$approved"; then echo 'FAIL: older commit skipped the hold'; exit 1; fi
    receipt "$approved" failed
    if pipeline_release_metadata_only rel "$released"; then echo 'FAIL: failed receipt skipped the hold'; exit 1; fi
    printf 'broken' > "$OMK_ROOT/rel/.pipeline/human-verification.json"
    if pipeline_release_metadata_only rel "$released"; then echo 'FAIL: broken receipt skipped the hold'; exit 1; fi
    receipt "$approved"
    if ( SCRIPT_DIR="$TMP/nowhere"; pipeline_release_metadata_only rel "$released" ); then echo 'FAIL: missing checker skipped the hold'; exit 1; fi
)
(
    pipeline_release_metadata_only() { [[ "$1 $2" == "staging $sha" ]]; }
    cmd_env_hold staging --release; : > "$TMP/order"
    pipeline_run staging
    [[ "$(cat "$TMP/order")" == $'update\nsmoke\nvalidate' ]] || { echo 'FAIL: release metadata commit skipped validation'; exit 1; }
    [[ ! -f "$OMK_ROOT/staging/.pipeline/hold" ]] || { echo 'FAIL: release metadata commit held'; exit 1; }
)
echo 'pipeline holds everything except release metadata on an approved commit'
# Online chooses once; even if latest changes during update it uses captured commit.
mkdir -p "$OMK_ROOT/online/llm"
command git -C "$OMK_ROOT/online/llm" init -q
online="$OMK_ROOT/online/llm"
command git -C "$online" -c user.name=test -c user.email=t@example.com commit -q --allow-empty -m old
old="$(command git -C "$online" rev-parse HEAD)"
command git -C "$online" -c user.name=test -c user.email=t@example.com commit -q --allow-empty -m release
captured_test="$(command git -C "$online" rev-parse HEAD)"
command git -C "$online" tag v1.0.0
command git -C "$online" reset -q --hard "$old"
printf 'OMK_TRACK=release\nOMK_DESKTOP_PUBLISH=1\n' > "$online/.env"   # 옛 키가 남은 서버
release_gate_fetch() { return 0; }
release_gate_check() { [[ "$2" == "$captured_test" ]]; }
pipeline_update_step() { command git -C "$online" tag -f v1.0.0 "$old" >/dev/null; OMK_PIPELINE_RELEASE_SHA="$2" release_behind "$online"; [[ "$RELEASE_TAG" == "$captured_test" ]]; command git -C "$online" reset -q --hard "$RELEASE_TAG"; }
pipeline_identity() { [[ "$2" == "$captured_test" ]] && printf 'identity\n' >> "$TMP/online-order"; }
rc=0; ( node() { printf 'node %s\n' "$*" >> "$TMP/online-order"; return 1; }; pipeline_run online ) || rc=$?
[[ "$rc" == 0 && "$(cat "$TMP/online-order")" == identity ]] || { echo "FAIL: online ended with $rc: $(cat "$TMP/online-order")"; exit 1; }
# 설치 SHA 확인이 실패하면 그 코드로 끝난다.
command git -C "$online" tag -f v1.0.0 "$captured_test" >/dev/null; : > "$TMP/online-order"
rc=0; ( pipeline_identity() { return 3; }; pipeline_run online ) || rc=$?
[[ "$rc" == 3 ]] || { echo "FAIL: online identity failure ended with $rc"; exit 1; }
# 앞선 설치본은 갱신기를 부르지 않고 멈춘다 — 실패 표식도 남지 않아 되돌린 뒤 쓸데없는 재배포가 없다.
command git -C "$online" tag -f v1.0.0 "$captured_test" >/dev/null; command git -C "$online" reset -q --hard "$captured_test"; : > "$TMP/online-order"
command git -C "$online" -c user.name=test -c user.email=t@example.com commit -q --allow-empty -m direct
if ( pipeline_update_step() { printf 'update\n' >> "$TMP/online-order"; }; pipeline_run online ) >/dev/null 2>&1; then echo 'FAIL: install ahead of the release accepted'; exit 1; fi
[[ ! -s "$TMP/online-order" && ! -f "$(update_failed_marker online)" ]] || { echo 'FAIL: install ahead of the release reached the updater'; exit 1; }
command git -C "$online" reset -q --hard "$captured_test"
release_gate_check() { GATE_REASON=unverified; return 1; }
if ( pipeline_run online ) >/dev/null 2>&1; then echo 'FAIL: unverified release allowed'; exit 1; fi
echo 'pipeline identity, staging and captured release checks passed'
# Release gate rejects functional changes even when a later commit reverts them.
fixture="$TMP/release-gate"; command git init -q "$fixture"
printf '{"version":"1.0.0","dependencies":{"x":"1"}}\n' > "$fixture/package.json"
command git -C "$fixture" add .; command git -C "$fixture" -c user.name=t -c user.email=t@e commit -qm base
base="$(command git -C "$fixture" rev-parse HEAD)"
printf '{"version":"1.0.0","dependencies":{"x":"2"}}\n' > "$fixture/package.json"
command git -C "$fixture" add .; command git -C "$fixture" -c user.name=t -c user.email=t@e commit -qm unsafe
printf '{"version":"1.0.0","dependencies":{"x":"1"}}\n' > "$fixture/package.json"
command git -C "$fixture" add .; command git -C "$fixture" -c user.name=t -c user.email=t@e commit -qm revert
if release_gate_offending "$fixture" "$base" HEAD >/dev/null; then echo 'FAIL: reverted dependency change accepted'; exit 1; fi
# 설치 경로가 심볼릭 링크여도(운영 호스트가 그렇다) 검사가 실제로 돈다 — 막을 것은 막고 통과할 것은 통과시킨다.
ln -s "$HERE/../.." "$TMP/linked"
if ( SCRIPT_DIR="$TMP/linked/scripts/env"; release_gate_offending "$fixture" "$base" HEAD >/dev/null ); then echo 'FAIL: unsafe range accepted through a symlinked install'; exit 1; fi
rel="$OMK_ROOT/rel/llm"; approved="$(command git -C "$rel" rev-parse HEAD~2)"; released="$(command git -C "$rel" rev-parse HEAD~1)"
( SCRIPT_DIR="$TMP/linked/scripts/env"; release_gate_offending "$rel" "$approved" "$released" ) || { echo 'FAIL: release metadata blocked through a symlinked install'; exit 1; }
# 검사기가 그 범위를 통과했다고 적지 않으면 종료 코드 0 이어도 막는다.
mkdir -p "$TMP/silent/pipeline" "$TMP/silent/env"
printf '' > "$TMP/silent/pipeline/github.mjs"
if ( SCRIPT_DIR="$TMP/silent/env"; release_gate_offending "$rel" "$approved" "$released" >/dev/null ); then echo 'FAIL: silent checker accepted'; exit 1; fi
printf 'console.log("Metadata gate passed a..b");\n' > "$TMP/silent/pipeline/github.mjs"
if ( SCRIPT_DIR="$TMP/silent/env"; release_gate_offending "$rel" "$approved" "$released" >/dev/null ); then echo 'FAIL: proof for another range accepted'; exit 1; fi
[[ "$(pm2_names staging)" == *'omk-pipeline-staging'* ]] || { echo 'FAIL: reset/status do not manage pipeline schedule'; exit 1; }
# Update failures cannot fall through to smoke/success, even in conditional callers.
release_gate_check() { return 0; }
pipeline_update_step() { return 2; }
cmd_env_smoke() { touch "$TMP/should-not-smoke"; }
if ( pipeline_run online ); then echo 'FAIL: failed update marked successful'; exit 1; fi
[[ ! -f "$TMP/should-not-smoke" ]] || { echo 'FAIL: smoke ran after failed update'; exit 1; }
pm2() { [[ "$1" != describe ]] || return 1; printf '%s\n' "$@" > "$TMP/pm2-arguments"; }
pipeline_run staging --schedule '0 * * * *'
[[ "$(tail -3 "$TMP/pm2-arguments")" == $'env\npipeline\nstaging' ]]
# 0=발견(실패), 1=없음(통과), 2 이상=검사 자체 오류(실패) — if 문은 127(도구 없음)도 '없음'으로 삼킨다
found=0; grep -Eq -- '--report|env update' "$TMP/pm2-arguments" || found=$?
[[ "$found" == 1 ]] || { echo "FAIL: schedule invokes partial flow (grep status $found)"; exit 1; }
echo 'pipeline schedules invoke the full flow without requiring status credentials'
