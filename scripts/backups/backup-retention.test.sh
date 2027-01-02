#!/usr/bin/env bash
# db-backup.sh 보존 정리·db-restore.sh --latest 가 같은 BACKUP_DIR 의 다른 인스턴스 백업을 건드리지 않는지 —
# 실제 DB·docker 를 쓰지 않는다. 임시 레포 자리에 두 스크립트를 복사하고, PATH 앞의 가짜 docker 가 덤프 바이트만 내준다.
#   bash scripts/backups/backup-retention.test.sh      # macOS 기본 bash 3.2 에서도 통과해야 한다
set -uo pipefail
export LC_ALL=C   # 글롭 정렬 순서를 OS·로캘과 무관하게
HERE="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
TMP="$(cd -P "$(mktemp -d)" && pwd -P)"; trap 'rm -rf "$TMP"' EXIT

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

# ── 올리기 전 백업: 이름으로 구분하고, 그때는 아무것도 지우지 않는다 ──
ALL_SEED="openmake_llm-20260101-000000.dump openmake_llm-manual.dump openmake_llm-qa-2-20260101-000000.dump openmake_llm-qa-20260101-000000.dump openmake_llm-staging-20260101-000000.dump "
count() { find "$BK" -maxdepth 1 -name "$1" | wc -l | tr -d ' '; }
seed; BACKUP_SKIP_PRUNE=1 BACKUP_PRE_UPDATE=1 backup ""
eq "올리기 전: 오래된 것도 그대로" "$(remaining)" "$ALL_SEED"
eq "올리기 전: 이름으로 구분한다" "$(count "openmake_llm-$(date +%Y%m%d)-??????.pre-update.dump")|$(count "openmake_llm-$(date +%Y%m%d)-??????.dump")" "1|0"
seed; : > "$BK/openmake_llm-20260102-000000.pre-update.dump"; touch -t "$OLD" "$BK/openmake_llm-20260102-000000.pre-update.dump"; backup ""
eq "매일 백업의 기간 정리는 올리기 전 백업을 지우지 않는다" "$(count 'openmake_llm-2026010*')" "1"

# ── 새로 만들기: 이미 있는 파일도 링크의 대상도 덮지 않는다 — 다음 초로 미룬다 ──
cat > "$BIN/date" <<'EOS'
#!/usr/bin/env bash
if [[ -n "${FAKE_DATES:-}" && "$*" == "+%Y%m%d-%H%M%S" ]]; then
    n="$(cat "$FAKE_DATES")"; echo $((n + 1)) > "$FAKE_DATES"; [[ "$n" -ge 3 ]] && echo 20270101-000002 || echo 20270101-000001
else exec /bin/date "$@"; fi
EOS
chmod +x "$BIN/date"
seed; echo 1 > "$TMP/dates"; echo keep > "$BK/openmake_llm-20270101-000001.dump"; FAKE_DATES="$TMP/dates" backup ""
eq "같은 초: 먼저 있던 백업은 그대로, 새 백업은 다음 초" "$(cat "$BK/openmake_llm-20270101-000001.dump")|$(cat "$BK/openmake_llm-20270101-000002.dump")" "keep|PGDMP"
seed; echo 1 > "$TMP/dates"; echo keep > "$TMP/target"; ln -s "$TMP/target" "$BK/openmake_llm-20270101-000001.dump"; FAKE_DATES="$TMP/dates" backup ""
eq "같은 이름의 링크: 대상을 비우지 않는다" "$(cat "$TMP/target")|$(cat "$BK/openmake_llm-20270101-000002.dump")" "keep|PGDMP"
seed; echo 1 > "$TMP/dates"; ln -s "$TMP/made" "$BK/openmake_llm-20270101-000001.dump"; FAKE_DATES="$TMP/dates" backup ""
eq "끊긴 링크: 따라가 만들지 않는다" "$([[ -e "$TMP/made" ]] && echo 만듦)|$(count '*-000002.dump')" "|1"

# ── 올리기가 성공한 뒤의 정리 ──
seed_pre() {
    seed; local d
    for d in 1 2 3 4 5 6 7; do : > "$BK/openmake_llm-2026020$d-000000.pre-update.dump"; done
    touch -t 202701010000 "$BK/openmake_llm-20260201-000000.pre-update.dump"   # 수정 시각은 최신이어도 이름이 가장 오래됐다
}
prune() { BACKUP_DIR="${PRUNE_DIR-$BK}" OMK_INSTANCE="${PRUNE_INSTANCE:-}" POSTGRES_DB="${PRUNE_DB:-}" BACKUP_KEEP_PRE_UPDATE="${1-}" bash "$REPO/scripts/backups/prune-update-backups.sh" </dev/null 2>&1; }
pre_left() { local f; for f in "$BK"/openmake_llm-2026020*.pre-update.dump; do [[ -e "$f" ]] || continue; f="${f##*-2026020}"; printf '%s' "${f%%-*}"; done; }
seed_pre; out="$(prune)"
eq "정리: 올리기 전 백업은 최근 5개" "$(pre_left)" "34567"
eq "정리: 지운 파일을 하나씩 알린다" "$(grep -c '삭제(.*openmake_llm-2026020[12]-000000.pre-update.dump$' <<<"$out")" "2"
seed_pre; prune 2 >/dev/null; eq "정리: 개수를 바꾼다" "$(pre_left)" "67"
seed_pre; prune 0 >/dev/null; eq "정리: 0 은 올리기 전 백업을 지우지 않는다" "$(pre_left)" "1234567"
seed_pre; out="$(prune abc)"; eq "정리: 개수가 숫자가 아니면 지우지 않고 알린다" "$(pre_left)|$(grep -c WARN <<<"$out")" "1234567|1"
seed_pre; printf 'BACKUP_KEEP_PRE_UPDATE="3"\n' > "$REPO/.env"; prune >/dev/null; rm -f "$REPO/.env"; eq "정리: .env 의 개수(따옴표)" "$(pre_left)" "567"

# 매일 백업 예약이 없는 환경 — 이름이 옛 규칙인 덤프는 이 정리가 기간으로 지운다
seed; : > "$BK/openmake_llm-20260108-000000.dump"; out="$(prune)"
eq "정리: 기간을 넘긴 옛 덤프를 지우고 기간 안의 것과 남의 것은 남긴다" "$(remaining)" "openmake_llm-20260108-000000.dump ${ALL_SEED#* }"
eq "정리: 기간으로 지운 것도 알린다" "$(grep -c '14일 지남.*openmake_llm-20260101-000000.dump$' <<<"$out")" "1"
ago() { touch -t "$(/bin/date -v-"$1"d +%Y%m%d%H%M 2>/dev/null || /bin/date -d "$1 days ago" +%Y%m%d%H%M)" "$2"; }
seed; : > "$BK/openmake_llm-20260108-000000.dump"; ago 6 "$BK/openmake_llm-20260108-000000.dump"; : > "$BK/openmake_llm-20260109-000000.dump"; ago 2 "$BK/openmake_llm-20260109-000000.dump"
BACKUP_RETENTION_DAYS=3 prune >/dev/null; eq "정리: 정한 기간(3일)을 쓴다" "$(count 'openmake_llm-20260108-*')|$(count 'openmake_llm-20260109-*')" "0|1"
seed; BACKUP_RETENTION_DAYS=x prune >/dev/null; eq "정리: 기간이 숫자가 아니면 기간으로 지우지 않는다" "$(remaining)" "$ALL_SEED"

# 폴더 이름이 줄바꿈으로 끝나면 백업도 정리도 하지 않는다 — 이름이 비슷한 옆 폴더도 그대로다
ODD="$TMP/odd
"; mkdir "$ODD" "$TMP/odd"; ln -s "$ODD" "$TMP/oddlink"; : > "$TMP/odd/openmake_llm-20260101-000000.pre-update.dump"; : > "$TMP/odd/openmake_llm-20260102-000000.pre-update.dump"
for d in "$TMP/oddlink" "$ODD"; do ( BK="$d"; backup "" ) >/dev/null 2>&1 && odd="$odd+"; PRUNE_DIR="$d" prune 1 >/dev/null && odd="$odd+"; done
eq "제어 문자가 든 폴더: 거절하고 아무 파일도 바꾸지 않는다" "${odd:-}|$(find "$TMP/odd" "$ODD" -type f | wc -l | tr -d ' ')" "|2"

# CDPATH 쪽에 같은 이름의 폴더가 있어도 도는 곳의 폴더만 쓴다
mkdir -p "$TMP/here/rel" "$TMP/there/rel"; for d in here there; do : > "$TMP/$d/rel/openmake_llm-20260101-000000.dump"; touch -t "$OLD" "$TMP/$d/rel/openmake_llm-20260101-000000.dump"; done
( cd "$TMP/here" && export CDPATH="$TMP/there" && BK=rel backup "" )
eq "CDPATH: 상대 폴더는 도는 곳에서 푼다" "$(find "$TMP/here/rel" -name '*-20260101-*' | wc -l | tr -d ' ')|$(find "$TMP/here/rel" -type f | wc -l | tr -d ' ')|$(find "$TMP/there" -type f | sed 's#.*/##')" "0|1|openmake_llm-20260101-000000.dump"

seed_pre; mkdir -p "$TMP/there/scripts/backups"; printf 'BACKUP_KEEP_PRE_UPDATE=1\n' > "$TMP/there/.env"; printf 'BACKUP_KEEP_PRE_UPDATE=2\n' > "$REPO/.env"
( cd "$REPO" && CDPATH="$TMP/there" BACKUP_DIR="$BK" bash scripts/backups/prune-update-backups.sh </dev/null >/dev/null 2>&1 ); rm -f "$REPO/.env"
eq "CDPATH: 정리는 자기 설치 폴더의 .env 를 읽는다" "$(pre_left)" "67"

# 이름과 경로 — 규칙에 정확히 맞는 일반 파일만, 확정한 폴더 안에서만
seed_pre; : > "$TMP/victim.pre-update.dump"; : > "$TMP/outside"
NL="$BK/openmake_llm-20250101-000000.pre-update.dump
victim.pre-update.dump"; : > "$NL"
ln -s "$TMP/outside" "$BK/openmake_llm-20250103-000000.pre-update.dump"; mkdir "$BK/openmake_llm-20250102-000000.pre-update.dump"
: > "$BK/openmake_llm-20250104-000000-keep.pre-update.dump"; : > "$BK/openmake_llm-qa-20250105-000000.pre-update.dump"
( cd "$TMP" && prune 1 >/dev/null )
eq "정리: 줄바꿈 이름·링크·폴더·남의 이름은 그대로" "$(pre_left)|$([[ -e "$NL" ]] && echo 1)|$([[ -e "$TMP/victim.pre-update.dump" && -e "$TMP/outside" ]] && echo 1)|$(count 'openmake_llm-2025010[234]*')|$(count 'openmake_llm-qa-20250105*')" "7|1|1|3|1"
seed_pre; out="$(PRUNE_DB='openmake_*' prune 1)"; eq "정리: DB 이름을 패턴으로 풀지 않는다" "$(pre_left)|$out" "1234567|"
seed_pre; PRUNE_INSTANCE='*' prune 1 >/dev/null; eq "정리: 인스턴스를 패턴으로 풀지 않는다" "$(pre_left)|$(count 'openmake_llm-qa-20260101*')" "1234567|1"
seed_pre; ln -sfn "$BK" "$TMP/link"; ( cd "$TMP" || exit; PRUNE_DIR=backups prune 1; PRUNE_DIR="$TMP/link" prune 1; PRUNE_DIR="" prune 1 ) >/dev/null; eq "정리: 확정하지 않은 경로(상대·링크·빈 값)에서는 지우지 않는다" "$(pre_left)" "1234567"

# 복원은 올리기 전 백업도 고른다
seed; : > "$BK/openmake_llm-20260301-000000.pre-update.dump"; eq "restore: 올리기 전 백업이 가장 최근이면 그것" "$(latest "")" "$BK/openmake_llm-20260301-000000.pre-update.dump"
mkdir -p "$TMP/with space"; : > "$TMP/with space/openmake_llm-20260401-000000.dump"; printf 'BACKUP_DIR=%s \n' "$TMP/with space" > "$REPO/.env"
eq ".env 경로 안의 공백은 그대로 둔다" "$(BACKUP_DIR='' OMK_INSTANCE='' bash "$REPO/scripts/backups/db-restore.sh" --latest --dry-run </dev/null 2>&1 | grep -cF "복원 대상: $TMP/with space/openmake_llm-20260401-000000.dump (")" "1"; rm -f "$REPO/.env"

printf 'backup-retention.test: %d passed, %d failed\n' "$PASS" "$FAIL"
[[ "$FAIL" -eq 0 ]]
