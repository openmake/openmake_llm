/**
 * GitHub REST API client for Skill ingest.
 *
 * - resolveRef(): branch/tag → commit SHA
 * - listTree(): tree API → blob 엔트리 배열
 * - fetchFile(): raw content (text only)
 *
 * @module agents/git-ingest/git-fetcher
 */
import { EXTENSION_INGEST } from '../../config/constants';
import { getConfig } from '../../config/env';
import { createLogger } from '../../utils/logger';

const GITHUB_API = 'https://api.github.com';
const logger = createLogger('GitFetcher');

/** git tree mode — 심링크 blob. 내용이 본문이 아니라 대상 경로라 raw fetch 로 설치할 수 없다. */
const GIT_SYMLINK_MODE = '120000';

export interface TreeEntry {
    path: string;
    sha: string;
    size: number;
    type: 'blob' | 'tree';
    /** git 심링크(mode 120000) — 탐지에서 제외한다 (postiz `skills/postiz/SKILL.md` 실사례, 2026-08-29) */
    symlink?: boolean;
}

export interface TreeResult {
    sha: string;
    entries: TreeEntry[];
    truncated: boolean;
    rateLimitRemaining: number;
}

/**
 * Headers (real fetch) 또는 Map (test mock) 양쪽에서 안전하게 헤더 추출.
 */
function readHeader(headers: unknown, name: string): string {
    const h = headers as { get?: (n: string) => string | null };
    if (typeof h?.get === 'function') {
        return h.get(name) ?? '';
    }
    return '';
}

/** 한도가 풀릴 때까지 남은 분 — GitHub 이 준 대기 초(retry-after)나 풀리는 시각(x-ratelimit-reset). 둘 다 없으면 null */
function limitWaitMinutes(headers: unknown): number | null {
    const retryAfter = Number(readHeader(headers, 'retry-after'));
    const resetAt = Number(readHeader(headers, 'x-ratelimit-reset'));
    const seconds = retryAfter > 0 ? retryAfter : resetAt > 0 ? resetAt - Date.now() / 1000 : NaN;
    return Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds / 60)) : null;
}

/** `/repos/{owner}/{repo}/…` 경로의 저장소 */
function repoOfPath(path: string): { owner: string; repo: string } | null {
    const m = /^\/repos\/([^/]+)\/([^/?]+)/.exec(path);
    return m ? { owner: decodeURIComponent(m[1]), repo: decodeURIComponent(m[2]) } : null;
}

/**
 * 토큰 선택 규칙:
 * - 호출자(사용자·카탈로그 원본)가 준 accessToken 이 있으면 그것만 쓴다(종전).
 * - 없으면 서버 공용 토큰(GIT_INGEST_GITHUB_TOKEN)을 쓴다 — 비인증 한도(서버 IP 당 시간 60회)가 여러 사용자의
 *   설치·미리보기·카탈로그 동기화에 공유돼 곧바로 GITHUB_RATE_LIMITED 가 나기 때문(2026-11-29 실측).
 *   단 **공개 저장소에만**: 서버 토큰이 볼 수 있는 비공개 저장소를 아무 사용자나 설치·열람하지 못하게, 첫 호출 전에
 *   저장소 공개 여부를 확인하고 비공개면 토큰이 없을 때와 같은 REPO_NOT_FOUND 로 막는다.
 * - 서버 토큰이 거절되면(401 — 만료·폐기) 그 인스턴스는 비인증으로 이어 간다(설치가 토큰 사고로 멈추지 않게).
 */
export class GitFetcher {
    private token: string | undefined;
    private serverToken: boolean;
    /** 저장소별 공개 확인 결과(서버 토큰 사용 시) — 같은 인스턴스 안에서 1회 */
    private publicChecks = new Map<string, Promise<void>>();
    private readonly timeoutMs: number;

    constructor(opts: { accessToken?: string; timeoutMs?: number } = {}) {
        this.timeoutMs = opts.timeoutMs ?? EXTENSION_INGEST.fetchTimeoutMs;
        const own = opts.accessToken?.trim();
        const server = own ? '' : getConfig().gitIngestGithubToken.trim();
        this.token = own || server || undefined;
        this.serverToken = !own && !!server;
    }

    private async rawReq(path: string, withAuth: boolean): Promise<Response> {
        const headers: Record<string, string> = {
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
        };
        if (withAuth && this.token) headers['Authorization'] = `Bearer ${this.token}`;
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
            return await fetch(`${GITHUB_API}${path}`, { headers, signal: controller.signal });
        } finally { clearTimeout(tid); }
    }

    /** 서버 토큰이 401 이면 이 인스턴스에서 버리고 비인증으로 전환 — true 면 호출자가 다시 시도 */
    private dropRejectedServerToken(status: number): boolean {
        if (status !== 401 || !this.serverToken) return false;
        logger.warn('GIT_INGEST_GITHUB_TOKEN 이 GitHub 에서 거절됐습니다(401) — 비인증 호출로 계속합니다. 토큰을 갱신하세요.');
        this.token = undefined;
        this.serverToken = false;
        this.publicChecks.clear();
        return true;
    }

    /** 서버 토큰을 쓰는 동안 비공개 저장소 접근 차단 — 토큰 없을 때와 같은 결과(REPO_NOT_FOUND) */
    private assertPublicRepo(owner: string, repo: string): Promise<void> {
        if (!this.serverToken) return Promise.resolve();
        const key = `${owner}/${repo}`.toLowerCase();
        // 저장소 키는 소문자(GitHub 은 대소문자 무시), 요청 경로는 호출자 표기 그대로
        let check = this.publicChecks.get(key);
        if (!check) {
            check = (async () => {
                const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
                const res = await this.rawReq(path, true);
                if (this.dropRejectedServerToken(res.status)) return;
                if (res.status === 404) throw new Error(`REPO_NOT_FOUND: ${path}`);
                if (!res.ok) {
                    this.throwRateLimited(res);
                    throw new Error(`UPSTREAM_FETCH_FAIL: ${res.status} ${path}`);
                }
                const data = await res.json() as { private?: boolean; visibility?: string };
                if (data.private !== false || (data.visibility && data.visibility !== 'public')) {
                    throw new Error(`REPO_NOT_FOUND: ${path}`);
                }
            })();
            this.publicChecks.set(key, check);
            // 비공개·없음(REPO_NOT_FOUND)은 캐시해 다시 묻지 않고, 그 밖의 실패(네트워크·한도)는 다음 호출이 다시 확인
            check.catch((e: unknown) => {
                if (!(e instanceof Error && e.message.startsWith('REPO_NOT_FOUND'))) this.publicChecks.delete(key);
            });
        }
        return check;
    }

    private throwRateLimited(res: Response): void {
        if (res.status === 403 || res.status === 429) {
            const rem = readHeader(res.headers, 'x-ratelimit-remaining');
            if (rem === '0' || res.status === 429) {
                const minutes = limitWaitMinutes(res.headers);
                const hint = this.token ? '' : ' 이 서버에는 공용 GitHub 토큰(GIT_INGEST_GITHUB_TOKEN)이 없어 서버 전체가 시간당 60회까지만 조회합니다.';
                throw new Error(`GITHUB_RATE_LIMITED: GitHub 조회 한도를 넘었습니다. ${minutes ? `약 ${minutes}분` : '잠시'} 뒤에 다시 시도하거나 접근 토큰을 넣어 주세요.${hint}`);
            }
        }
    }

    private async req(path: string): Promise<Response> {
        const target = repoOfPath(path);
        if (target) await this.assertPublicRepo(target.owner, target.repo);
        let res = await this.rawReq(path, true);
        if (this.dropRejectedServerToken(res.status)) res = await this.rawReq(path, false);
        if (res.status === 404) throw new Error(`REPO_NOT_FOUND: ${path}`);
        this.throwRateLimited(res);
        if (!res.ok) throw new Error(`UPSTREAM_FETCH_FAIL: ${res.status} ${path}`);
        return res;
    }

    /** branch/tag/SHA → 완전한 commit SHA. 7+ chars hex 면 그대로 반환 (GitHub 자동 확장). */
    async resolveRef(owner: string, repo: string, ref: string): Promise<string> {
        if (/^[0-9a-f]{7,40}$/i.test(ref)) return ref;
        // GitHub API 는 `/git/refs/heads/HEAD` 를 인식 못 함 (404). HEAD 면 default_branch 조회 후 그 이름으로 재시도.
        const effectiveRef = ref === 'HEAD' || !ref ? await this.getDefaultBranch(owner, repo) : ref;
        const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
        let data: { object?: { sha: string; type?: string } };
        try {
            const res = await this.req(`${repoPath}/git/refs/heads/${encodeURIComponent(effectiveRef)}`);
            data = await res.json() as typeof data;
        } catch (e) {
            // 브랜치가 아니면 태그 폴백 (릴리스 태그 고정 ref — marketplace 엔트리 등)
            if (!(e instanceof Error && e.message.startsWith('REPO_NOT_FOUND'))) throw e;
            const res = await this.req(`${repoPath}/git/refs/tags/${encodeURIComponent(effectiveRef)}`);
            data = await res.json() as typeof data;
        }
        if (!data.object?.sha) throw new Error(`INVALID_REF: ${ref}`);
        // annotated tag 는 tag object 를 가리킴 — commit sha 로 역참조
        if (data.object.type === 'tag') {
            const res = await this.req(`${repoPath}/git/tags/${data.object.sha}`);
            const tagData = await res.json() as { object?: { sha: string } };
            if (!tagData.object?.sha) throw new Error(`INVALID_REF: ${ref} (annotated tag dereference 실패)`);
            return tagData.object.sha;
        }
        return data.object.sha;
    }

    /** 저장소의 default branch (예: main, master) 이름 조회 */
    async getDefaultBranch(owner: string, repo: string): Promise<string> {
        const res = await this.req(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
        const data = await res.json() as { default_branch?: string };
        if (!data.default_branch) throw new Error(`NO_DEFAULT_BRANCH: ${owner}/${repo}`);
        return data.default_branch;
    }

    /**
     * 저장소 전체 tree (blob entries only).
     * @param maxEntries blob 엔트리 상한 — 초과/truncated 시 throw (거대 repo DoS 방어).
     */
    async listTree(owner: string, repo: string, sha: string, maxEntries: number = 10_000): Promise<TreeResult> {
        const res = await this.req(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(sha)}?recursive=1`);
        const data = await res.json() as { sha: string; tree: Array<{ path: string; sha: string; size?: number; type: string; mode?: string }>; truncated: boolean };
        // GitHub 가 거대 tree(>100k entries / >7MB)에 truncated=true 를 주므로, 불완전+거대 tree 는 거부.
        if (data.truncated) {
            throw new Error(`REPO_TOO_LARGE: tree truncated by GitHub (${owner}/${repo}@${sha})`);
        }
        const entries: TreeEntry[] = (data.tree || [])
            .filter(e => e.type === 'blob')
            .map(e => ({ path: e.path, sha: e.sha, size: e.size ?? 0, type: 'blob' as const, ...(e.mode === GIT_SYMLINK_MODE ? { symlink: true } : {}) }));
        if (entries.length > maxEntries) {
            throw new Error(`REPO_TOO_LARGE: ${entries.length} blobs > ${maxEntries} (${owner}/${repo})`);
        }
        const rem = parseInt(readHeader(res.headers, 'x-ratelimit-remaining') || '0', 10) || 0;
        return { sha: data.sha, entries, truncated: data.truncated, rateLimitRemaining: rem };
    }

    /** raw 응답 — 상태·content-length 상한까지 확인한 것 */
    private async rawFile(owner: string, repo: string, sha: string, path: string, maxBytes: number): Promise<Response> {
        const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(sha)}/${path.split('/').map(encodeURIComponent).join('/')}`;
        await this.assertPublicRepo(owner, repo);
        const headers: Record<string, string> = {};
        if (this.token) headers['Authorization'] = `Bearer ${this.token}`;
        const signal = AbortSignal.timeout(this.timeoutMs);
        let res = await fetch(rawUrl, { headers, signal });
        if (this.dropRejectedServerToken(res.status)) res = await fetch(rawUrl, { signal });
        if (!res.ok) throw new Error(`UPSTREAM_FETCH_FAIL: ${res.status} ${rawUrl}`);
        // 1차: content-length 헤더로 빠른 차단 (있을 때만)
        const cl = parseInt(readHeader(res.headers, 'content-length') || '0', 10);
        if (cl > maxBytes) throw new Error(`FILE_TOO_LARGE: ${cl} > ${maxBytes} (${path})`);
        return res;
    }

    /** raw content 바이트 그대로(바이너리 안전) — maxBytes 초과 시 throw */
    async fetchBytes(owner: string, repo: string, sha: string, path: string, maxBytes: number): Promise<Buffer> {
        const res = await this.rawFile(owner, repo, sha, path, maxBytes);
        const body = res.body as AsyncIterable<Uint8Array> | null;
        const chunks: Uint8Array[] = [];
        let total = 0;
        const add = (chunk: Uint8Array) => {
            total += chunk.length;
            if (total > maxBytes) throw new Error(`FILE_TOO_LARGE: >${maxBytes} (${path})`);
            chunks.push(chunk);
        };
        if (body && typeof (body as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function') {
            for await (const chunk of body) add(chunk);
        } else {
            add(new Uint8Array(await res.arrayBuffer()));
        }
        return Buffer.concat(chunks);
    }

    /** raw content (UTF-8 text) — binary 미지원, maxBytes 초과 시 throw */
    async fetchFile(owner: string, repo: string, sha: string, path: string, maxBytes: number = 256 * 1024): Promise<string> {
        const res = await this.rawFile(owner, repo, sha, path, maxBytes);
        // 2차: 헤더가 없거나 거짓일 수 있으므로 스트림으로 누적 바이트 상한 강제 (OOM 방지).
        const body = res.body as AsyncIterable<Uint8Array> | null;
        if (body && typeof (body as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function') {
            const chunks: Uint8Array[] = [];
            let total = 0;
            for await (const chunk of body) {
                total += chunk.length;
                if (total > maxBytes) throw new Error(`FILE_TOO_LARGE: >${maxBytes} (${path})`);
                chunks.push(chunk);
            }
            return Buffer.concat(chunks).toString('utf8');
        }
        // fallback: body 미제공(test mock 등) — 읽은 뒤 byte 길이 사후 검증
        const text = await res.text();
        const bytes = Buffer.byteLength(text, 'utf8');
        if (bytes > maxBytes) throw new Error(`FILE_TOO_LARGE: ${bytes} > ${maxBytes} (${path})`);
        return text;
    }
}
