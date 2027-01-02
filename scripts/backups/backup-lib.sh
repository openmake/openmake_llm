#!/usr/bin/env bash
# db-backup.sh·db-restore.sh 공용 — 백업 파일 이름 규칙 한 곳.
# 산출물 이름은 <db>[-<instance>]-YYYYmmdd-HHMMSS.dump 다. 정리·최신 선택은 이 모양에 **정확히** 맞는 파일만 고른다 —
# 접두어(`<db>-*`)로 고르면 같은 BACKUP_DIR 를 쓰는 다른 인스턴스(openmake_llm-staging-…, qa 와 qa-2)의 백업까지 걸려
# 남의 백업을 지우거나 복원한다.

# find -name 패턴: backup_name_glob <db> [instance]
backup_name_glob() {
    local d8='[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]' d6='[0-9][0-9][0-9][0-9][0-9][0-9]'
    printf '%s%s-%s-%s.dump' "$1" "${2:+-$2}" "$d8" "$d6"
}

# 새 판을 올리기 전에 뜬 백업의 표시 — 덤프 옆의 빈 파일. 같은 폴더의 매일 백업과 이름이 같아 이것으로 가른다.
readonly PRE_UPDATE_SUFFIX='.pre-update'

# 파일 목록(한 줄에 하나)에서 올리기 전 백업을 뺀다
skip_pre_update() {
    local f
    while IFS= read -r f; do [[ -e "$f$PRE_UPDATE_SUFFIX" ]] || printf '%s\n' "$f"; done
}

# .env 에서 키 하나만 추출 (openmake_llm.sh 의 env_line 과 동일 규칙 — 전체 source 안 함).
env_line() {
    [[ -f "$REPO_ROOT/.env" ]] || return 0
    grep -E "^$1=" "$REPO_ROOT/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d ' ' || true
}
