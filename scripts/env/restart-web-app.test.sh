#!/usr/bin/env bash
# openmake_llm.sh restart 가 백엔드와 프론트를 함께 다시 띄우는지 — 실제 PM2·docker·네트워크를 건드리지 않는다.
# 종전엔 API 만 다시 띄워 .env 변경이 화면 서버(openmake-next)에 닿지 않았다(2026-11-30 운영).
#   bash scripts/env/restart-web-app.test.sh      # macOS 기본 bash 3.2 에서도 통과해야 한다
set -uo pipefail
HERE="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
ROOT="$HERE/../.."
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

PASS=0; FAIL=0
eq() { if [[ "$2" == "$3" ]]; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); printf 'FAIL %s\n  expected: %s\n  actual:   %s\n' "$1" "$3" "$2"; fi; }

# ── 가짜 실행 파일: pm2 는 바꾸는 호출(delete·start·restart)만 기록하고, start 때 받은 환경 값도 남긴다 ──
BIN="$TMP/bin"; mkdir -p "$BIN"
cat > "$BIN/pm2" <<'EOF'
#!/usr/bin/env bash
case "${1:-}" in
    jlist) printf '%s\n' "$FAKE_JLIST" ;;
    delete|restart) echo "$*" >> "$FAKE_LOG" ;;
    start)
        echo "$* probe=${PROBE:-}" >> "$FAKE_LOG"
        if [[ -n "${FAKE_FAIL_APP:-}" && "${*: -1}" == "$FAKE_FAIL_APP" ]]; then exit 1; fi ;;
esac
exit 0
EOF
for name in curl docker git lsof node; do printf '#!/usr/bin/env bash\nexit 0\n' > "$BIN/$name"; done
chmod +x "$BIN"/*

HOOK="$TMP/hook.sh"
cat > "$HOOK" <<'EOF'
wait_for_app_with_logs() { return "${FAKE_WAIT_RC:-0}"; }
show_status() { return 0; }
follow_logs_if_tty() { return 0; }
EOF
APP="$TMP/app root"; mkdir -p "$APP/scripts/lib" "$APP/apps/api/dist" "$APP/apps/web/.next"
cp "$ROOT/scripts/lib/colima.sh" "$APP/scripts/lib/"
: > "$APP/apps/api/dist/cli.js"; : > "$APP/apps/web/.next/BUILD_ID"; : > "$APP/ecosystem.config.js"
awk -v hook="$HOOK" '$0 == "main \"$@\"" { print ". \"" hook "\"" } { print }' "$ROOT/openmake_llm.sh" > "$APP/openmake_llm.sh"

LOG="$TMP/calls.log"
run() { # $1=.env 내용 $2=jlist $3=명령 → "종료 코드|완료 문구 수|pm2 호출"
    printf '%s\n' "$1" > "$APP/.env"; : > "$LOG"
    local out rc
    out="$( cd "$APP" && unset OMK_INSTANCE PORT COMPOSE_FILE PROBE
        PATH="$BIN:$PATH" FAKE_LOG="$LOG" FAKE_JLIST="$2" "$BASH" "$APP/openmake_llm.sh" "$3" </dev/null 2>&1 )"
    rc=$?
    printf '%s|%s|%s' "$rc" "$(printf '%s\n' "$out" | grep -c '앱 재시작 완료')" "$(tr '\n' ';' < "$LOG")"
}
API='{"name":"openmake-llm"}'; WEB='{"name":"openmake-next"}'
up() { printf 'delete %s;start ecosystem.config.js --only %s probe=new;' "$1" "$1"; }

eq "restart: 백엔드 → 프론트, 둘 다 지금 .env 로" "$(run PROBE=new "[$API,$WEB]" restart)" "0|1|$(up openmake-llm)$(up openmake-next)"
eq "프론트 미등록이면 백엔드만" "$(run PROBE=new "[$API]" restart)" "0|1|$(up openmake-llm)"
eq "다른 인스턴스의 프론트는 건드리지 않는다" "$(run PROBE=new "[$API,{\"name\":\"openmake-next-x\"}]" restart)" "0|1|$(up openmake-llm)"
eq "인스턴스: 자기 앱만" "$(run "$(printf 'PROBE=new\nOMK_INSTANCE=x')" "[$API,$WEB,{\"name\":\"openmake-llm-x\"},{\"name\":\"openmake-next-x\"}]" restart)" \
    "0|1|$(up openmake-llm-x)$(up openmake-next-x)"
eq "프론트 재시작 실패 → 2, 완료라고 하지 않는다" "$(export FAKE_FAIL_APP=openmake-next; run PROBE=new "[$API,$WEB]" restart)" \
    "2|0|$(up openmake-llm)$(up openmake-next)"
eq "백엔드 재시작 실패 → 2, 프론트는 그대로" "$(export FAKE_FAIL_APP=openmake-llm; run PROBE=new "[$API,$WEB]" restart)" \
    "2|0|$(up openmake-llm)"
eq "백엔드가 포트를 열지 못하면 실패" "$(export FAKE_WAIT_RC=1; run PROBE=new "[$API,$WEB]" restart)" \
    "1|0|$(up openmake-llm)$(up openmake-next)"
eq "백엔드 미등록이면 ecosystem 전체를 한 번 시작" "$(run PROBE=new "[]" restart)" "0|1|start ecosystem.config.js probe=;"

printf 'restart-web-app: %d passed, %d failed\n' "$PASS" "$FAIL"
[[ $FAIL -eq 0 ]]
