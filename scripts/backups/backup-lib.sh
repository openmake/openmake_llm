#!/usr/bin/env bash
# db-backup.sh·db-restore.sh·prune-update-backups.sh 공용 — 백업 파일 이름 규칙 한 곳.
#   <db>[-<instance>]-YYYYmmdd-HHMMSS.dump              매일·손으로 뜬 백업
#   <db>[-<instance>]-YYYYmmdd-HHMMSS.pre-update.dump   새 판을 올리기 전에 뜬 백업(omk env update)
# 정리·최신 선택은 이 모양에 **정확히** 맞는 파일만 고른다 — 접두어(`<db>-*`)로 고르면 같은 BACKUP_DIR 를 쓰는
# 다른 인스턴스(openmake_llm-staging-…, qa 와 qa-2)의 백업까지 걸려 남의 백업을 지우거나 복원한다.
# DB·인스턴스 이름은 글자 그대로 견준다(패턴으로 풀지 않는다).

# shellcheck disable=SC2034  # db-backup.sh 가 읽는다
readonly PRE_UPDATE_EXT='.pre-update.dump'

# 이름의 앞부분: backup_prefix <db> [instance]
backup_prefix() { printf '%s%s' "$1" "${2:+-$2}"; }

# 규칙에 맞는 백업의 이름 뒷부분(YYYYmmdd-HHMMSS….dump)을 최근 것부터 한 줄에 하나: backup_tails <dir> <prefix> <daily|pre-update|all>
# 파일은 "<dir>/<prefix>-<뒷부분>" 이다. 뒷부분은 검증한 글자뿐이라 줄로 넘겨도 경로가 갈라지지 않는다. 링크와 폴더는 뺀다.
backup_tails() {
    local dir="$1" prefix="$2" kind="$3" path name tail re
    case "$kind" in
        daily) re='^[0-9]{8}-[0-9]{6}\.dump$' ;;
        pre-update) re='^[0-9]{8}-[0-9]{6}\.pre-update\.dump$' ;;
        *) re='^[0-9]{8}-[0-9]{6}(\.pre-update)?\.dump$' ;;
    esac
    while IFS= read -r -d '' path; do
        name="${path##*/}"; tail="${name#"$prefix"-}"
        [[ "$name" == "$prefix-$tail" && "$tail" =~ $re && -f "$dir/$name" && ! -L "$dir/$name" ]] || continue
        printf '%s\n' "$tail"
    done < <(find "$dir" -maxdepth 1 -type f -print0 2>/dev/null) | LC_ALL=C sort -r
}

# 보존 기간(일)을 넘긴 매일 백업의 뒷부분: backup_expired <dir> <prefix> <days>. 기간이 숫자가 아니면 아무것도 고르지 않는다
backup_expired() {
    local tail
    [[ "$3" =~ ^[0-9]{1,5}$ ]] || { printf '[WARN]  BACKUP_RETENTION_DAYS 가 숫자가 아닙니다(%s) — 기간으로는 지우지 않습니다\n' "$3" >&2; return 0; }
    while IFS= read -r tail; do
        [[ -z "$(find "$1/$2-$tail" -maxdepth 0 -type f -mtime "+$3" 2>/dev/null)" ]] || printf '%s\n' "$tail"
    done < <(backup_tails "$1" "$2" daily)
}

# .env 에서 키 하나만 추출(전체 source 안 함) — 양끝 공백과 감싼 따옴표만 벗긴다. 경로 안의 공백은 그대로 둔다
env_line() {
    local v
    [[ -f "$REPO_ROOT/.env" ]] || return 0
    v="$(grep -E "^$1=" "$REPO_ROOT/.env" 2>/dev/null | tail -1 | cut -d= -f2- || true)"
    v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
    if [[ "$v" =~ ^\"(.*)\"$ || "$v" =~ ^\'(.*)\'$ ]]; then v="${BASH_REMATCH[1]}"; fi
    printf '%s' "$v"
}
