/**
 * GitHub 저장소 주소 해석.
 *
 * @module schemas/git-ingest.schema
 */

/**
 * 다양한 형식의 git URL 을 { owner, repo } 로 정규화.
 * 지원 형식:
 *   - https://github.com/owner/repo
 *   - https://github.com/owner/repo.git
 *   - https://github.com/owner/repo/tree/branch
 *   - git@github.com:owner/repo.git
 *   - owner/repo (단축형)
 *
 * @returns parsed { owner, repo } 또는 null (실패).
 */
export function parseGitUrl(url: string): { owner: string; repo: string } | null {
    const cleaned = url.trim();
    // git@github.com:owner/repo.git
    const ssh = /^git@github\.com:([^/]+)\/([^/.]+?)(?:\.git)?$/.exec(cleaned);
    if (ssh) return { owner: ssh[1], repo: ssh[2] };
    // https://github.com/owner/repo[.git][/...] — 호스트가 github.com 일 때만(다른 주소의 경로에 든 github.com 은 저장소가 아니다)
    const https = /^(?:(?:git\+)?(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?)?(?:www\.)?github\.com\/([^/\s]+)\/([^/?#\s]+?)(?:\.git)?(?:[/?#]|$)/i.exec(cleaned);
    // 저장소 이름에는 점이 올 수 있다(next.js). 점만으로 된 이름은 경로 이동이라 거절한다
    if (https) return /^\.+$/.test(https[2]) ? null : { owner: https[1], repo: https[2] };
    // owner/repo 단축형
    const short = /^([a-zA-Z0-9_-]+)\/([a-zA-Z0-9._-]+)$/.exec(cleaned);
    if (short) return { owner: short[1], repo: short[2] };
    return null;
}
