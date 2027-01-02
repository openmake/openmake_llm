#!/usr/bin/env bash
# ==============================================================================
# 올리기 전 백업의 정리 — 표시(.pre-update)가 있는 덤프를 최근 N개만 남긴다.
#
# omk env update 가 올리기를 끝내고 지금 도는 서버를 확인한 뒤에 부른다. 실패한 올리기에서는 부르지 않는다.
# 표시가 없는 것(매일 백업, 손으로 둔 파일), 다른 DB·인스턴스의 것, 링크는 건드리지 않는다.
#
# 환경변수 (셸 > .env > 기본값): BACKUP_DIR · OMK_INSTANCE · POSTGRES_DB — db-backup.sh 와 같다
#   BACKUP_KEEP_PRE_UPDATE   남길 개수 (기본 5). 0 은 지우지 않는다
# ==============================================================================
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly REPO_ROOT
# shellcheck source=scripts/backups/backup-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

INSTANCE="${OMK_INSTANCE:-$(env_line OMK_INSTANCE)}"
PG_DB="${POSTGRES_DB:-$(env_line POSTGRES_DB)}"
DIR="${BACKUP_DIR:-$(env_line BACKUP_DIR)}"; DIR="${DIR:-$REPO_ROOT/backups}"
KEEP="${BACKUP_KEEP_PRE_UPDATE:-$(env_line BACKUP_KEEP_PRE_UPDATE)}"; KEEP="${KEEP:-5}"

if [[ ! "$KEEP" =~ ^[0-9]{1,6}$ ]]; then
    printf '[WARN]  BACKUP_KEEP_PRE_UPDATE 가 숫자가 아닙니다(%s) — 아무것도 지우지 않습니다\n' "$KEEP"; exit 0
fi
KEEP=$((10#$KEEP))
[[ "$KEEP" -gt 0 && -d "$DIR" ]] || exit 0

deleted=0
# 이름의 날짜·시각 순서로 최근 것부터 — 복사하며 바뀐 수정 시각을 믿지 않는다
while IFS= read -r f; do
    rm -f "$f" "$f$PRE_UPDATE_SUFFIX"
    printf '[INFO]  오래된 올리기 전 백업 삭제: %s\n' "$f"
    deleted=$((deleted + 1))
done < <(find "$DIR" -maxdepth 1 -name "$(backup_name_glob "${PG_DB:-openmake_llm}" "$INSTANCE")" -type f 2>/dev/null \
    | while IFS= read -r f; do [[ ! -f "$f$PRE_UPDATE_SUFFIX" ]] || printf '%s\n' "$f"; done \
    | LC_ALL=C sort -r | tail -n "+$((KEEP + 1))")
[[ "$deleted" -eq 0 ]] || printf '[OK]    올리기 전 백업 %d개 삭제 (최근 %d개 보존)\n' "$deleted" "$KEEP"
