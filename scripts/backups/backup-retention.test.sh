#!/usr/bin/env bash
# db-backup.sh 보존 정리·db-restore.sh --latest 가 같은 BACKUP_DIR 의 다른 인스턴스 백업을 건드리지 않는지 —
# 실제 DB·docker 를 쓰지 않는다. 임시 레포 자리에 두 스크립트를 복사하고, PATH 앞의 가짜 docker 가 덤프 바이트만 내준다.
#   bash scripts/backups/backup-retention.test.sh      # macOS 기본 bash 3.2 에서도 통과해야 한다
set -uo pipefail
export LC_ALL=C   # 글롭 정렬 순서를 OS·로캘과 무관하게
HERE="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

PASS=0; FAIL=0
eq() { if [[ "$2" == "$3" ]]; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); printf 'FAIL %s\n  expected: %s\n  actual:   %s\n' "$1" "$3" "$2"; fi; }

REPO="$TMP/repo"; mkdir -p "$REPO/scripts/backups"
mkdir -p "$REPO/scripts/lib"; cp "$HERE/../lib/colima.sh" "$REPO/scripts/lib/"
cp "$HERE/db-backup.sh" "$HERE/db-restore.sh" "$HERE/backup-lib.sh" "$HERE/prune-update-backups.sh" "$REPO/scripts/backups/"
BIN="$TMP/bin"; mkdir -p "$BIN"
# 가짜 docker — 대상 컨테이너가 떠 있다고 답하고, pg_dump 는 바이트를 내고, pg_restore --list 는 성공한다
cat > "$BIN/docker" <<'EOS'
#!/usr/bin/env bash
case "$1" in
    ps) printf 'openmake-postgres\nopenmake-staging-postgres\nopenmake-qa-postgres\n' ;;
    exec) if [[ " $* " == *" pg_dump "* ]]; then printf 'PGDMP'; elif [[ "${2:-}" == "-i" ]]; then cat >/dev/null; fi ;;
esac
exit 0
EOS
chmod +x "$BIN/docker"

OLD='202601010000'   # 보존기간(기본 14일)을 넘긴 시각
BK="$TMP/backups"
seed() {
    rm -rf "$BK"; mkdir -p "$BK"
    local f
    for f in openmake_llm-20260101-000000.dump openmake_llm-staging-20260101-000000.dump \
             openmake_llm-qa-20260101-000000.dump openmake_llm-qa-2-20260101-000000.dump \
             openmake_llm-manual.dump; do
        : > "$BK/$f"; touch -t "$OLD" "$BK/$f"
    done
}
# 오늘 만든 백업을 뺀 남은 파일 이름(정렬, 공백 구분)
remaining() {
    local f today; today="-$(date +%Y%m%d)-"
    for f in "$BK"/*; do f="${f##*/}"; [[ "$f" == *"$today"* ]] || printf '%s ' "$f"; done
}
today_count() { local n=0 f; for f in "$BK/$1-$(date +%Y%m%d)-"*.dump; do [[ -e "$f" ]] && n=$((n+1)); done; echo "$n"; }
backup() { PATH="$BIN:$PATH" BACKUP_DIR="$BK" DOCKER_HOST=unix:///nonexistent OMK_INSTANCE="$1" bash "$REPO/scripts/backups/db-backup.sh" </dev/null >/dev/null 2>&1; }

# ── 기본 인스턴스의 정리는 자기 백업만 지운다(종전: openmake_llm-*.dump 라 staging·qa 백업까지 지웠다) ──
seed; backup ""
eq "default: 다른 인스턴스·수동 이름은 남는다" "$(remaining)" \
   "openmake_llm-manual.dump openmake_llm-qa-2-20260101-000000.dump openmake_llm-qa-20260101-000000.dump openmake_llm-staging-20260101-000000.dump "

# ── qa 의 정리는 qa-2 를 지우지 않는다 ──
seed; backup qa
eq "qa: qa-2 는 남는다" "$(remaining)" \
   "openmake_llm-20260101-000000.dump openmake_llm-manual.dump openmake_llm-qa-2-20260101-000000.dump openmake_llm-staging-20260101-000000.dump "

# ── 오늘 만든 백업은 그 인스턴스 이름으로 남는다 ──
eq "qa: 새 백업 1개" "$(today_count openmake_llm-qa)" "1"

# ── restore --latest 는 이 인스턴스의 최신 백업만 고른다(종전: 폴더 전체의 최신 *.dump) ──
latest() { PATH="$BIN:$PATH" BACKUP_DIR="$BK" OMK_INSTANCE="$1" bash "$REPO/scripts/backups/db-restore.sh" --latest --dry-run </dev/null 2>&1 | sed -n 's/^\[INFO\]  복원 대상: \([^ ]*\).*/\1/p'; }
seed
touch -t 202601020000 "$BK/openmake_llm-20260101-000000.dump"
touch -t 202601030000 "$BK/openmake_llm-staging-20260101-000000.dump"   # 폴더 전체로는 이게 최신
eq "restore default: staging 이 더 최신이어도 자기 것" "$(latest "")" "$BK/openmake_llm-20260101-000000.dump"
eq "restore staging" "$(latest staging)" "$BK/openmake_llm-staging-20260101-000000.dump"
rm -f "$BK"/openmake_llm-2026*.dump
eq "restore default: 자기 백업이 없으면 남의 것을 고르지 않는다" "$(latest "")" ""

# ── 올리기 전 백업: 표시를 남기고 그때는 아무것도 지우지 않는다. 표시가 있으면 보존 기간으로도 지우지 않는다 ──
seed; BACKUP_PRE_UPDATE=1 backup ""
eq "올리기 전: 오래된 것도 그대로" "$(remaining)" \
   "openmake_llm-20260101-000000.dump openmake_llm-manual.dump openmake_llm-qa-2-20260101-000000.dump openmake_llm-qa-20260101-000000.dump openmake_llm-staging-20260101-000000.dump "
eq "올리기 전: 새 덤프에 표시" "$(for f in "$BK"/openmake_llm-"$(date +%Y%m%d)"-*.dump.pre-update; do [[ -f "$f" && -f "${f%.pre-update}" ]] && echo 1; done)" "1"
seed; : > "$BK/openmake_llm-20260101-000000.dump.pre-update"; backup ""
eq "매일 백업: 표시가 있는 오래된 덤프는 남긴다" "$([[ -f "$BK/openmake_llm-20260101-000000.dump" ]] && echo 1)" "1"
eq "매일 백업에는 표시가 없다" "$(find "$BK" -name "openmake_llm-$(date +%Y%m%d)-*.pre-update" | wc -l | tr -d ' ')" "0"

# ── 정리: 표시가 있는 자기 덤프만 이름의 시각 순서로 세고, 지운 것을 알린다 ──
pre() { : > "$BK/$1"; : > "$BK/$1.pre-update"; }
seed_pre() {
    seed; local d
    for d in 1 2 3 4 5 6 7; do pre "openmake_llm-2026020$d-000000.dump"; done
    touch -t 202701010000 "$BK/openmake_llm-20260201-000000.dump"      # 수정 시각은 최신이어도 이름이 가장 오래됐다
    : > "$BK/openmake_llm-20260108-000000.dump"                         # 매일 백업
    pre openmake_llm-manual.dump; pre openmake_llm-qa-20260101-000000.dump
    : > "$TMP/outside.dump"; ln -sf "$TMP/outside.dump" "$BK/openmake_llm-20250101-000000.dump"; : > "$BK/openmake_llm-20250101-000000.dump.pre-update"
}
prune() { BACKUP_DIR="$BK" OMK_INSTANCE="" BACKUP_KEEP_PRE_UPDATE="${1-}" bash "$REPO/scripts/backups/prune-update-backups.sh" </dev/null 2>&1; }
pre_left() { local f; for f in "$BK"/openmake_llm-2026020*.dump; do [[ -e "$f" ]] && printf '%s' "${f: -13:1}"; done; }
others() { local f n=0; for f in "$BK"/openmake_llm-{20260108-000000,manual,qa-20260101-000000,20260101-000000,20250101-000000}.dump "$TMP/outside.dump"; do [[ -e "$f" ]] && n=$((n+1)); done; echo "$n"; }
seed_pre; out="$(prune)"
eq "정리: 기본은 최근 5개" "$(pre_left)" "34567"
eq "정리: 매일 백업·손으로 둔 것·다른 인스턴스·링크는 그대로" "$(others)" "6"
eq "정리: 표시도 함께 지운다" "$(find "$BK" -name 'openmake_llm-2026020*.pre-update' | wc -l | tr -d ' ')" "5"
eq "정리: 지운 파일을 알린다" "$(grep -c '삭제: .*openmake_llm-2026020[12]-000000.dump$' <<<"$out")" "2"
seed_pre; prune 2 >/dev/null; eq "정리: 개수를 바꾼다" "$(pre_left)" "67"
seed_pre; prune 0 >/dev/null; eq "정리: 0 은 지우지 않는다" "$(pre_left)" "1234567"
seed_pre; out="$(prune abc)"; eq "정리: 숫자가 아니면 지우지 않고 알린다" "$(pre_left)|$(grep -c WARN <<<"$out")" "1234567|1"
seed_pre; printf 'BACKUP_KEEP_PRE_UPDATE=3\n' > "$REPO/.env"; prune >/dev/null; rm -f "$REPO/.env"; eq "정리: .env 의 개수" "$(pre_left)" "567"

printf 'backup-retention.test: %d passed, %d failed\n' "$PASS" "$FAIL"
[[ "$FAIL" -eq 0 ]]
