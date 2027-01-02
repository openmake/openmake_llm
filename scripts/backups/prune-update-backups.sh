#!/usr/bin/env bash
# ==============================================================================
# 올리기가 성공한 뒤의 백업 정리 — omk env update 가 지금 도는 서버를 확인한 다음에만 부른다.
#   올리기 전 백업(….pre-update.dump): 최근 BACKUP_KEEP_PRE_UPDATE 개만 남긴다
#   그 밖의 백업(….dump)             : BACKUP_RETENTION_DAYS 일을 넘긴 것을 지운다
# 이름 규칙에 맞지 않는 것, 다른 DB·인스턴스의 것, 링크는 건드리지 않는다. 지운 파일은 하나씩 알린다.
#
# 환경변수: BACKUP_DIR (필수 — 부르는 쪽이 확정한 물리 절대 경로)
#   아래는 셸 > .env > 기본값: OMK_INSTANCE · POSTGRES_DB · BACKUP_RETENTION_DAYS(14) — db-backup.sh 와 같다
#   BACKUP_KEEP_PRE_UPDATE   남길 개수 (기본 5). 0 은 올리기 전 백업을 지우지 않는다
# ==============================================================================
set -euo pipefail

unset CDPATH   # 상대 경로로 불려도 cd 가 다른 곳의 같은 이름 폴더로 가지 않게
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly REPO_ROOT
# shellcheck source=scripts/backups/backup-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

DIR="${BACKUP_DIR:-}"
if [[ "$DIR" != /* || "$DIR" == *[[:cntrl:]]* ]] || ! ( cd -P "$DIR" 2>/dev/null && [[ "$PWD" == "$DIR" ]] ); then
    printf '[ERR]   BACKUP_DIR 가 확정된 절대 경로가 아닙니다: %s\n' "$DIR" >&2; exit 1
fi
DB="${POSTGRES_DB:-$(env_line POSTGRES_DB)}"
PREFIX="$(backup_prefix "${DB:-openmake_llm}" "${OMK_INSTANCE:-$(env_line OMK_INSTANCE)}")"
DAYS="${BACKUP_RETENTION_DAYS:-$(env_line BACKUP_RETENTION_DAYS)}"
KEEP="${BACKUP_KEEP_PRE_UPDATE:-$(env_line BACKUP_KEEP_PRE_UPDATE)}"; KEEP="${KEEP:-5}"

deleted=0
remove() { # 이유, 이름 뒷부분
    rm -f "$DIR/$PREFIX-$2"
    printf '[INFO]  오래된 백업 삭제(%s): %s\n' "$1" "$DIR/$PREFIX-$2"
    deleted=$((deleted + 1))
}

if [[ ! "$KEEP" =~ ^[0-9]{1,6}$ ]]; then
    printf '[WARN]  BACKUP_KEEP_PRE_UPDATE 가 숫자가 아닙니다(%s) — 올리기 전 백업을 지우지 않습니다\n' "$KEEP"
elif [[ $((10#$KEEP)) -gt 0 ]]; then
    while IFS= read -r tail; do remove "최근 $((10#$KEEP))개 밖" "$tail"; done \
        < <(backup_tails "$DIR" "$PREFIX" pre-update | tail -n "+$((10#$KEEP + 1))")
fi
while IFS= read -r tail; do remove "${DAYS:-14}일 지남" "$tail"; done < <(backup_expired "$DIR" "$PREFIX" "${DAYS:-14}")

[[ "$deleted" -eq 0 ]] || printf '[OK]    오래된 백업 %d개 삭제\n' "$deleted"
