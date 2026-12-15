/**
 * 계획 — 동봉 파일로 실행하는 MCP 서버(`node ${CLAUDE_PLUGIN_ROOT}/server.mjs`).
 *
 * 어느 파일을 쓰는지 정적으로 알 수 없으므로 플러그인 폴더를 통째로 고정 커밋에서 받는다. 상한(INSTALL_MCP_BUNDLE)을 넘으면
 * 크기와 상한을 밝혀 막는다 — 일부만 담지 않는다. 실행할 스크립트가 폴더 밖(`..`)·심볼릭 링크면 막는다. 폴더 안의 다른
 * 심볼릭 링크는 담을 수 없어 이름을 밝혀 알린다(그 파일이 필요한 서버는 연결 시험에서 실패가 보인다).
 *
 * 같은 계획의 서버들은 같은 플러그인 폴더를 쓴다 — 한 번만 받는다. 받은 내용은 계획 본문이 아니라 내용 해시 저장소에 둔다
 * (계획을 다 만든 뒤 plan.ts 가 `bundleBlobs` 로 꺼내 저장한다).
 *
 * @module install/plan-bundle
 */
import { INSTALL_MCP_BUNDLE } from '../config/install';
import { bundleDigest, isSafeBundlePath, sha256Hex, type McpBundleFileRef } from '../runtime-ports/mcp-bundle';
import type { InstallBlob } from './blob-repository';
import { componentProblem, mapConcurrent, type PlanContext } from './plan-context';
import type { InstallNotice, PlanMcpBundle } from './types';

/** 알림에 이름을 늘어놓는 수 */
const NAMES_SHOWN = 5;
const MIB = 1024 * 1024;

interface Collected {
    files: McpBundleFileRef[];
    contents: Map<string, Buffer>;
    digest: string;
    totalBytes: number;
    /** 담지 못한 심볼릭 링크(플러그인 폴더 기준) */
    links: string[];
}

/** 업데이트 확인(probe) — 담을 파일의 경로만 */
interface Listed {
    listed: ReadonlySet<string>;
}

type Outcome = Collected | Listed | { problem: InstallNotice };

const collected = new WeakMap<PlanContext, Promise<Outcome>>();
/** 받은 파일을 실제로 쓰는 서버가 있는 계획 — 막힌 서버만 있으면 저장하지 않는다 */
const used = new WeakSet<PlanContext>();

const megabytes = (bytes: number): string => `${(bytes / MIB).toFixed(1)}MB`;
const listed = (names: readonly string[]): string =>
    `${names.slice(0, NAMES_SHOWN).join(', ')}${names.length > NAMES_SHOWN ? ` 외 ${names.length - NAMES_SHOWN}개` : ''}`;
/** 화면 언어와 상관없이 덧붙일 이름 목록 */
const listedDetail = (names: readonly string[]): string =>
    `${names.slice(0, NAMES_SHOWN).join(', ')}${names.length > NAMES_SHOWN ? ` +${names.length - NAMES_SHOWN}` : ''}`;

/** 보여 줄 커밋 — 저장소 커밋 앞 12자(내용 해시 원본은 머리를 뗀다) */
const shortCommit = (commit: string): string => commit.replace(/^sha256:/, '').slice(0, 12);

/** 원본 안 플러그인 폴더(끝 '/' 없음) */
const rootOf = (ctx: PlanContext): string => ctx.source.files.root.replace(/\/+$/, '');

async function collect(ctx: PlanContext): Promise<Outcome> {
    const { files } = ctx.source;
    const prefix = files.root;
    const under = files.entries.filter((e) => e.type === 'blob' && e.path.startsWith(prefix) && e.path.length > prefix.length);
    // 링크인 폴더 아래 파일은 링크를 따라간 것이다 — 담지 않는다
    const linkSet = new Set(under.filter((e) => e.symlink).map((e) => e.path));
    const underLink = (path: string): boolean => path.split('/').some((_, i, parts) => i > 0 && linkSet.has(parts.slice(0, i).join('/')));
    const links = under.filter((e) => e.symlink || underLink(e.path)).map((e) => e.path.slice(prefix.length));
    const regular = under.filter((e) => !e.symlink && !underLink(e.path));
    const unsafe = regular.map((e) => e.path.slice(prefix.length)).filter((p) => !isSafeBundlePath(p));
    if (unsafe.length > 0) {
        return { problem: { code: 'MCP_BUNDLE_PATH_INVALID', message: `플러그인 폴더에 담을 수 없는 경로가 있습니다: ${listed(unsafe)}`, detail: listedDetail(unsafe) } };
    }
    const { MAX_FILES, MAX_BYTES } = INSTALL_MCP_BUNDLE;
    const listedBytes = regular.reduce((n, e) => n + Math.max(0, e.size || 0), 0);
    if (regular.length > MAX_FILES || listedBytes > MAX_BYTES) return tooLarge(regular.length, listedBytes);
    // 업데이트 확인은 막히는지만 본다 — 내용은 실제로 설치할 계획에서 받는다
    if (ctx.probe) return { listed: new Set(regular.map((e) => e.path.slice(prefix.length))) };
    const read = files.readBytes;
    if (!read) return { problem: { code: 'MCP_BUNDLE_UNREADABLE', message: '이 원본에서는 플러그인 폴더의 파일을 받을 수 없습니다' } };
    const contents = new Map<string, Buffer>();
    const refs = await mapConcurrent(regular, async (e): Promise<McpBundleFileRef | InstallNotice> => {
        const path = e.path.slice(prefix.length);
        try {
            const content = await read.call(files, e.path, MAX_BYTES);
            const sha256 = sha256Hex(content);
            contents.set(sha256, content);
            return { path, sha256, size: content.length };
        } catch (err) {
            const notice = componentProblem(err);
            return { code: 'MCP_BUNDLE_UNREADABLE', message: `동봉 파일 ${path} 을(를) 받지 못했습니다 — ${notice.message}`, detail: path };
        }
    });
    const failed = refs.find((r): r is InstallNotice => 'code' in r);
    if (failed) return { problem: failed };
    const ok = refs as McpBundleFileRef[];
    const totalBytes = ok.reduce((n, f) => n + f.size, 0);
    if (totalBytes > MAX_BYTES) return tooLarge(ok.length, totalBytes);
    return { files: ok.sort((a, b) => (a.path < b.path ? -1 : 1)), contents, digest: bundleDigest(ok), totalBytes, links };
}

function tooLarge(count: number, bytes: number): { problem: InstallNotice } {
    const { MAX_FILES, MAX_BYTES } = INSTALL_MCP_BUNDLE;
    return {
        problem: {
            code: 'MCP_BUNDLE_TOO_LARGE',
            message: `플러그인 폴더가 상한을 넘어 동봉 파일로 실행할 수 없습니다 — 파일 ${count}개·${megabytes(bytes)}`
                + `(상한 ${MAX_FILES}개·${megabytes(MAX_BYTES)}, INSTALL_MCP_BUNDLE_MAX_FILES·INSTALL_MCP_BUNDLE_MAX_BYTES)`,
            // 화면 언어와 상관없이 보일 값 — 파일 수/상한 · 크기/상한
            detail: `${count}/${MAX_FILES} · ${megabytes(bytes)}/${megabytes(MAX_BYTES)}`,
        },
    };
}

function collectOnce(ctx: PlanContext): Promise<Outcome> {
    let found = collected.get(ctx);
    if (!found) {
        found = collect(ctx);
        collected.set(ctx, found);
    }
    return found;
}

/**
 * 스크립트를 실행하는 서버의 동봉 파일. 스크립트 경로는 `bundledScriptOf` 가 정규화한 플러그인 폴더 기준 경로다.
 * 막으면 사유, 아니면 계획에 실을 목록과 설치 화면 안내. 업데이트 확인(probe)은 막히지 않는다는 것만 — 목록이 없다(null).
 */
export async function planBundle(ctx: PlanContext, script: string): Promise<{ bundle: PlanMcpBundle | null; notes: InstallNotice[] } | { problem: InstallNotice }> {
    const entry = ctx.source.files.entries.find((e) => e.path === `${ctx.source.files.root}${script}`);
    if (!entry || entry.type !== 'blob') {
        return { problem: { code: 'MCP_BUNDLE_SCRIPT_NOT_FOUND', message: `실행할 파일 ${script} 이(가) 플러그인 폴더에 없습니다`, detail: script } };
    }
    const got = await collectOnce(ctx);
    if ('problem' in got) return got;
    const paths = 'listed' in got ? got.listed : new Set(got.files.map((f) => f.path));
    if (!paths.has(script)) {
        return { problem: { code: 'MCP_BUNDLE_PATH_INVALID', message: `실행할 파일 ${script} 이(가) 심볼릭 링크라 실행하지 않습니다`, detail: script } };
    }
    if ('listed' in got) return { bundle: null, notes: [] };
    const commit = shortCommit(ctx.source.commit);
    const notes: InstallNotice[] = [{
        code: 'MCP_BUNDLED_PROGRAM',
        message: `이 저장소에 든 프로그램(${script})을 샌드박스에서 실행합니다 — 커밋 ${commit}, 파일 ${got.files.length}개·${megabytes(got.totalBytes)}`,
        detail: `${script} · ${commit}`,
    }];
    used.add(ctx);
    if (got.links.length > 0) {
        notes.push({ code: 'MCP_BUNDLE_LINKS_SKIPPED', message: `심볼릭 링크는 담지 않습니다: ${listed(got.links)}`, detail: listedDetail(got.links) });
    }
    return {
        bundle: { digest: got.digest, script, fileCount: got.files.length, totalBytes: got.totalBytes, root: rootOf(ctx), files: got.files },
        notes,
    };
}

/** 이 계획이 받은 동봉 파일 내용 — 계획을 저장하기 전에 내용 해시 저장소에 넣는다. 받지 않았으면 빈 목록 */
export async function bundleBlobs(ctx: PlanContext): Promise<InstallBlob[]> {
    const found = collected.get(ctx);
    if (!found || !used.has(ctx)) return [];
    const got = await found;
    return 'contents' in got ? [...got.contents].map(([sha256, content]) => ({ sha256, content })) : [];
}
