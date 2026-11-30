/**
 * 공개 저장소 읽기 — ref 는 git 프로토콜로, 파일은 압축본으로 받는다. 둘 다 GitHub API 조회 한도와 무관하고 접근 토큰을 쓰지 않는다.
 *
 * 없거나 비공개면 'missing', 읽지 못하면 null(부르는 쪽이 API 로 읽는다).
 *
 * @module agents/git-ingest/github-public
 */
import { EXTENSION_INGEST } from '../../config/constants';
import { createLogger } from '../../utils/logger';
import { readBodyCapped } from './capped-body';
import { GithubArchive } from './github-archive';

const logger = createLogger('GithubPublic');

const segments = (text: string): string => text.split('/').map(encodeURIComponent).join('/');
const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function dropBody(res: Response): Promise<void> {
    await res.body?.cancel().catch(() => undefined);
}

// ── ref: git 프로토콜 v2 의 ls-refs ────────────────────────────────────────────

/** `target` 은 이 ref 가 가리키는 ref(HEAD → 기본 브랜치), `commit` 은 태그 객체를 풀어 얻은 커밋 */
export interface GithubRef { name: string; commit: string; target?: string }

const FLUSH = '0000';
const DELIMITER = '0001';
const line = (text: string): string => (Buffer.byteLength(text) + 4).toString(16).padStart(4, '0') + text;

/** 응답의 줄들 — 길이(16진 4자리, 자신 포함) + 본문, FLUSH 에서 끝난다 */
function* linesOf(body: Buffer): Generator<string> {
    for (let at = 0; ;) {
        const size = parseInt(body.toString('latin1', at, at + 4), 16);
        if (!(size > 4)) return;
        yield body.toString('utf8', at + 4, at + size).trimEnd();
        at += size;
    }
}

function parseRef(text: string): GithubRef {
    const [sha, name, ...attributes] = text.split(' ');
    if (!/^[0-9a-f]{40}$/.test(sha) || !name) throw new Error(`ref 목록이 아님: ${text.slice(0, 80)}`);
    const attribute = (key: string) => attributes.find((a) => a.startsWith(`${key}:`))?.slice(key.length + 1);
    const target = attribute('symref-target');
    return { name, commit: attribute('peeled') ?? sha, ...(target ? { target } : {}) };
}

/** 이름이 `prefixes` 중 하나로 시작하는 ref 들 */
export async function listGithubRefs(owner: string, repo: string, prefixes: readonly string[]): Promise<GithubRef[] | 'missing' | null> {
    try {
        const res = await fetch(`https://github.com/${segments(owner)}/${segments(repo)}.git/git-upload-pack`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-git-upload-pack-request', 'Accept': 'application/x-git-upload-pack-result', 'Git-Protocol': 'version=2' },
            body: [line('command=ls-refs\n'), DELIMITER, line('peel\n'), line('symrefs\n'), ...prefixes.map((p) => line(`ref-prefix ${p}\n`)), FLUSH].join(''),
            signal: AbortSignal.timeout(EXTENSION_INGEST.fetchTimeoutMs),
        });
        if (res.status === 401 || res.status === 404) {
            await dropBody(res);
            return 'missing';
        }
        if (!res.ok || !res.headers.get('content-type')?.includes('git-upload-pack-result')) {
            await dropBody(res);
            throw new Error(`HTTP ${res.status}`);
        }
        const body = Buffer.from(await readBodyCapped(res, EXTENSION_INGEST.githubRefsMaxBytes, 'ref 목록'));
        return [...linesOf(body)].map(parseRef);
    } catch (e) {
        logger.info(`ref 를 API 로 읽습니다: ${owner}/${repo} — ${reason(e)}`);
        return null;
    }
}

// ── 파일: codeload 의 zip ─────────────────────────────────────────────────────

/** 커밋 `sha` 의 압축본 */
export async function downloadGithubArchive(owner: string, repo: string, sha: string): Promise<GithubArchive | 'missing' | null> {
    const started = Date.now();
    try {
        const res = await fetch(`https://codeload.github.com/${segments(owner)}/${segments(repo)}/zip/${segments(sha)}`, { signal: AbortSignal.timeout(EXTENSION_INGEST.fetchTimeoutMs) });
        if (!res.ok) {
            await dropBody(res);
            if (res.status === 404) return 'missing';
            throw new Error(`HTTP ${res.status}`);
        }
        const bytes = await readBodyCapped(res, EXTENSION_INGEST.githubArchiveMaxBytes, '압축본');
        const archive = GithubArchive.parse(bytes);
        // 고정한 커밋을 받았을 때만 쓴다 — API 로 읽은 것과 섞여도 같은 커밋이다
        if (!archive?.commit.startsWith(sha.toLowerCase())) throw new Error(archive ? `다른 커밋 ${archive.commit}` : '커밋이 적힌 zip 이 아님');
        logger.info(`압축본: ${owner}/${repo}@${archive.commit.slice(0, 7)} (${bytes.byteLength}B, ${archive.entries.length} files, ${Date.now() - started}ms)`);
        return archive;
    } catch (e) {
        logger.info(`파일을 API 로 읽습니다: ${owner}/${repo}@${sha.slice(0, 7)} — ${reason(e)}`);
        return null;
    }
}
