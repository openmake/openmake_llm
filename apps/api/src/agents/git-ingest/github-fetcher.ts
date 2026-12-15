/**
 * GitHub 저장소 읽기 — 사용자가 접근 토큰을 주지 않았으면 공개 읽기(github-public), 안 되면 API(GitFetcher).
 *
 * 토큰 없는 API 는 서버 전체가 시간당 60회라 설치 몇십 번이면 막힌다. 공개 읽기는 토큰을 쓰지 않으므로 서버 공용 토큰이
 * 볼 수 있는 비공개 저장소가 새지 않는다.
 *
 * @module agents/git-ingest/github-fetcher
 */
import { EXTENSION_INGEST } from '../../config/constants';
import { GitFetcher, type TreeResult } from './git-fetcher';
import type { GithubArchive } from './github-archive';
import { downloadGithubArchive, listGithubRefs, type GithubRef } from './github-public';

const BRANCH = 'refs/heads/';
const TAG = 'refs/tags/';
const COMMIT_RE = /^[0-9a-f]{7,40}$/i;

export class GithubFetcher extends GitFetcher {
    private readonly readsPublic: boolean;
    private readonly refs = new Map<string, ReturnType<typeof listGithubRefs>>();
    private readonly archives = new Map<string, Promise<GithubArchive | null>>();

    constructor(opts: { accessToken?: string } = {}) {
        super(opts);
        this.readsPublic = !opts.accessToken?.trim() && EXTENSION_INGEST.githubArchiveMaxBytes > 0;
    }

    /** null 이면 API 로 읽는다 */
    private async publicRefs(owner: string, repo: string, names: readonly string[]): Promise<GithubRef[] | null> {
        if (!this.readsPublic) return null;
        const key = [owner, repo, ...names].join(' ');
        const asked = this.refs.get(key) ?? listGithubRefs(owner, repo, names);
        this.refs.set(key, asked);
        const refs = await asked;
        if (refs === 'missing') throw new Error(`REPO_NOT_FOUND: ${owner}/${repo}`);
        return refs;
    }

    private async head(owner: string, repo: string): Promise<GithubRef | null> {
        const refs = await this.publicRefs(owner, repo, ['HEAD']);
        if (refs?.length === 0) throw new Error(`NO_DEFAULT_BRANCH: ${owner}/${repo}`);
        return refs?.[0] ?? null;
    }

    override async resolveRef(owner: string, repo: string, ref: string): Promise<string> {
        if (COMMIT_RE.test(ref)) return super.resolveRef(owner, repo, ref);
        if (ref === 'HEAD' || !ref) return (await this.head(owner, repo))?.commit ?? super.resolveRef(owner, repo, ref);
        const names = [BRANCH + ref, TAG + ref];
        const refs = await this.publicRefs(owner, repo, names);
        if (!refs) return super.resolveRef(owner, repo, ref);
        const found = names.flatMap((name) => refs.filter((r) => r.name === name))[0];
        if (!found) throw new Error(`REPO_NOT_FOUND: ${owner}/${repo} ${ref}`);
        return found.commit;
    }

    override async getDefaultBranch(owner: string, repo: string): Promise<string> {
        const target = (await this.head(owner, repo))?.target;
        return target?.startsWith(BRANCH) ? target.slice(BRANCH.length) : super.getDefaultBranch(owner, repo);
    }

    private archive(owner: string, repo: string, sha: string): Promise<GithubArchive | null> {
        const key = `${owner}/${repo}@${sha}`;
        const loading = this.archives.get(key) ?? this.loadArchive(owner, repo, sha);
        this.archives.set(key, loading);
        return loading;
    }

    private async loadArchive(owner: string, repo: string, sha: string): Promise<GithubArchive | null> {
        const [archive, attributes] = await Promise.all([
            downloadGithubArchive(owner, repo, sha),
            super.fetchFile(owner, repo, sha, '.gitattributes', EXTENSION_INGEST.markdownMaxBytes).catch(() => ''),
        ]);
        if (archive === 'missing') throw new Error(`REPO_NOT_FOUND: ${owner}/${repo}@${sha}`);
        // 압축본에서 빼라고 적은 파일이 있으면 저장소와 다르다
        return /\bexport-ignore\b/.test(attributes) ? null : archive;
    }

    override async listTree(owner: string, repo: string, sha: string, maxEntries: number = 10_000): Promise<TreeResult> {
        const archive = this.readsPublic ? await this.archive(owner, repo, sha) : null;
        if (!archive) return super.listTree(owner, repo, sha, maxEntries);
        if (archive.entries.length > maxEntries) throw new Error(`REPO_TOO_LARGE: ${archive.entries.length} blobs > ${maxEntries} (${owner}/${repo})`);
        return { sha: archive.commit, entries: archive.entries, truncated: false, rateLimitRemaining: -1 };
    }

    /** 받아 둔 압축본에서만 꺼낸다 — 파일 하나를 읽자고 저장소를 받지 않는다 */
    override async fetchFile(owner: string, repo: string, sha: string, path: string, maxBytes: number = EXTENSION_INGEST.markdownMaxBytes): Promise<string> {
        const archive = await this.archives.get(`${owner}/${repo}@${sha}`);
        return archive ? archive.text(path, maxBytes) : super.fetchFile(owner, repo, sha, path, maxBytes);
    }

    override async fetchBytes(owner: string, repo: string, sha: string, path: string, maxBytes: number): Promise<Buffer> {
        const archive = await this.archives.get(`${owner}/${repo}@${sha}`);
        return archive ? archive.bytes(path, maxBytes) : super.fetchBytes(owner, repo, sha, path, maxBytes);
    }
}
