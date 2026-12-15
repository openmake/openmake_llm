/**
 * 동봉 파일로 실행하는 MCP 서버 — 실행 직전 DB(`mcp_server_files`)의 파일을 호스트 폴더에 펼친다.
 *
 * 펼친 폴더는 컨테이너에 읽기 전용으로 마운트한다(sandbox-docker). 원본은 DB 다 — 폴더는 언제 지워도 다음 실행에서 다시 만든다
 * (DB 백업/복원 뒤에도 서버가 뜬다).
 *
 *  - 자리: `<MCP_SANDBOX_BUNDLES.ROOT>/<서버 id>/<지문>/`. 내용이 바뀌면 지문이 바뀌어 새 이름의 폴더가 된다 — Colima(virtiofs)는
 *    덮어쓴 파일을 잠깐 예전 크기로 읽으므로 같은 자리를 고쳐 쓰지 않는다.
 *  - 쓰기: 임시 폴더에 새 파일로만 만들고(`wx` — 있던 파일·링크를 따라가지 않는다) 해시를 확인한 뒤 이름을 바꾼다. 권한은
 *    umask 와 상관없이 폴더 0755·파일 0444 — 컨테이너 계정의 uid 가 앱 계정과 달라도 읽는다.
 *  - 재사용: 있던 폴더는 파일마다 크기·해시·권한을 다시 확인하고, 다르거나 링크·모르는 파일이 있으면 버리고 다시 만든다.
 *  - 경로: 모든 호스트 경로는 realpath 로 뿌리 안인지 확인한다.
 *  - 정리: 서버를 지우면 그 서버 폴더를(runtime.disposeServers·삭제 라우트), 부팅 때는 DB 에 없는 서버의 폴더를 지운다.
 *
 * @module addons/mcp-runtime/bundle-files
 */
import { promises as fs } from 'fs';
import * as path from 'path';
import { MCP_SANDBOX_BUNDLES } from '../../config/mcp-sandbox-bundles';
import type { StoreDb } from '../../runtime-ports/component-stores';
import { bundleDigest, isSafeBundlePath, readBundleMeta, sha256Hex, type McpBundleFileRef } from '../../runtime-ports/mcp-bundle';
import { usesPluginRootVar } from '../../runtime-ports/plugin-path-vars';

const TMP_PREFIX = '.tmp-';
const FILE_MODE = 0o444;
const DIR_MODE = 0o755;

/** 서버 폴더 이름 — docker 식별자와 같은 규칙 */
const dirNameOf = (serverId: string): string => serverId.replace(/[^A-Za-z0-9._-]/g, '_') || 'unknown';

export interface BundleDeps {
    db: StoreDb;
    root?: string;
}

/** realpath 기준으로 target 이 root 안인가 — 아니면 던진다 */
async function assertInside(root: string, target: string): Promise<string> {
    const [r, t] = await Promise.all([fs.realpath(root), fs.realpath(target)]);
    if (t !== r && !t.startsWith(`${r}${path.sep}`)) throw new Error(`MCP_BUNDLE_PATH_ESCAPE: ${target}`);
    return t;
}

const exists = (p: string): Promise<boolean> => fs.lstat(p).then(() => true, () => false);

/** 펼친 폴더의 파일·폴더(뿌리 기준 경로, 뿌리 자신은 '') */
interface Tree { files: string[]; dirs: string[] }

/** 폴더 안을 훑는다 — 링크·특수 파일이 있으면 null */
async function walk(dir: string, prefix = '', out: Tree = { files: [], dirs: [''] }): Promise<Tree | null> {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) {
            out.dirs.push(rel);
            if (!await walk(path.join(dir, e.name), rel, out)) return null;
        } else if (e.isFile()) {
            out.files.push(rel);
        } else {
            return null;
        }
    }
    return out;
}

const modeOf = async (p: string): Promise<number> => (await fs.lstat(p)).mode & 0o777;

/**
 * 컨테이너 계정(--user, 호스트의 앱 계정과 uid 가 다를 수 있다)이 읽을 수 있게 umask 와 상관없이 폴더 0755·파일 0444.
 * mkdtemp 는 0700 으로, mkdir·writeFile 의 mode 는 umask 를 거쳐 만든다.
 */
async function setModes(dir: string, tree: Tree): Promise<void> {
    for (const rel of tree.files) await fs.chmod(path.join(dir, rel), FILE_MODE);
    for (const rel of tree.dirs) await fs.chmod(path.join(dir, rel), DIR_MODE);
}

/** 펼친 폴더가 목록 그대로인가 — 파일 구성·크기·해시·권한 */
async function matches(dir: string, files: readonly McpBundleFileRef[]): Promise<boolean> {
    const found = await walk(dir).catch(() => null);
    if (!found || found.files.length !== files.length) return false;
    const want = new Map(files.map((f) => [f.path, f]));
    for (const rel of found.files) {
        const f = want.get(rel);
        if (!f) return false;
        const content = await fs.readFile(path.join(dir, rel)).catch(() => null);
        if (!content || content.length !== f.size || sha256Hex(content) !== f.sha256) return false;
        if (await modeOf(path.join(dir, rel)) !== FILE_MODE) return false;
    }
    for (const rel of found.dirs) {
        if (await modeOf(path.join(dir, rel)) !== DIR_MODE) return false;
    }
    return true;
}

async function writeFresh(serverDir: string, rows: ReadonlyArray<McpBundleFileRef & { content: Buffer }>): Promise<string> {
    const tmp = await fs.mkdtemp(path.join(serverDir, TMP_PREFIX));
    try {
        for (const f of rows) {
            const target = path.join(tmp, ...f.path.split('/'));
            await fs.mkdir(path.dirname(target), { recursive: true, mode: DIR_MODE });
            await fs.writeFile(target, f.content, { flag: 'wx', mode: FILE_MODE });
        }
        const tree = await walk(tmp);
        if (!tree) throw new Error(`MCP_BUNDLE_INVALID: 펼친 폴더에 링크·특수 파일이 생겼습니다 (${tmp})`);
        await setModes(tmp, tree);
        return tmp;
    } catch (e) {
        await fs.rm(tmp, { recursive: true, force: true });
        throw e;
    }
}

/** 연결할 서버의 실행 설정 — 플러그인 폴더 변수를 쓰는지 본다 */
export interface BundledServerSpec {
    id: string;
    command?: string | null;
    args?: readonly string[] | null;
    env?: Readonly<Record<string, string>> | null;
}

/**
 * 플러그인 폴더(`${CLAUDE_PLUGIN_ROOT}`)를 쓰는 서버 — 설치 때 받아 둔 동봉 파일을 펼친 호스트 폴더.
 * 쓰지 않거나 동봉 파일이 없는 서버는 null(그 변수를 쓰면 샌드박스가 거절한다). deps 를 주지 않으면 앱 풀·기본 자리를 쓴다.
 */
export async function bundleDirFor(server: BundledServerSpec, deps?: BundleDeps): Promise<string | null> {
    const values = [server.command ?? '', ...(server.args ?? []), ...Object.values(server.env ?? {})].map(String);
    if (!usesPluginRootVar(values)) return null;
    return materializeServerBundle(server.id, deps ?? { db: (await import('../../runtime-ports/db-access')).getPool() });
}

/**
 * 서버의 동봉 파일을 펼친 호스트 폴더(realpath). 동봉 파일이 없는 서버는 null.
 * DB 의 파일이 목록·지문과 맞지 않으면 던진다(펼치지 않는다).
 */
export async function materializeServerBundle(serverId: string, deps: BundleDeps): Promise<string | null> {
    const meta = readBundleMeta((await deps.db.query<{ manifest_meta: unknown }>(
        `SELECT manifest_meta FROM mcp_servers WHERE id = $1`, [serverId],
    )).rows[0]?.manifest_meta);
    if (!meta) return null;
    const root = deps.root ?? MCP_SANDBOX_BUNDLES.ROOT;
    await fs.mkdir(root, { recursive: true, mode: DIR_MODE });
    const serverDir = path.join(root, dirNameOf(serverId));
    await fs.mkdir(serverDir, { recursive: true, mode: DIR_MODE });
    await assertInside(root, serverDir);
    const dir = path.join(serverDir, meta.digest);

    const listed = (await deps.db.query<{ rel_path: string; sha256: string; size: number }>(
        `SELECT rel_path, sha256, size FROM mcp_server_files WHERE server_id = $1 ORDER BY rel_path`, [serverId],
    )).rows.map((r) => ({ path: r.rel_path, sha256: r.sha256, size: Number(r.size) }));
    if (listed.length === 0 || bundleDigest(listed) !== meta.digest || !listed.some((f) => f.path === meta.script) || !listed.every((f) => isSafeBundlePath(f.path))) {
        throw new Error(`MCP_BUNDLE_INVALID: 서버 ${serverId} 의 동봉 파일이 설치 기록과 맞지 않습니다 — 확장을 다시 설치하세요`);
    }

    if (await exists(dir)) {
        if (await matches(await assertInside(root, dir), listed)) {
            await removeOtherDigests(serverDir, meta.digest);
            return assertInside(root, dir);
        }
        await fs.rm(dir, { recursive: true, force: true });
    }
    const rows = (await deps.db.query<{ rel_path: string; sha256: string; size: number; content: Buffer }>(
        `SELECT rel_path, sha256, size, content FROM mcp_server_files WHERE server_id = $1`, [serverId],
    )).rows.map((r) => ({ path: r.rel_path, sha256: r.sha256, size: Number(r.size), content: r.content }));
    const bad = rows.find((r) => sha256Hex(r.content) !== r.sha256 || r.content.length !== r.size);
    if (bad || bundleDigest(rows) !== meta.digest) throw new Error(`MCP_BUNDLE_INVALID: 서버 ${serverId} 의 동봉 파일 ${bad?.path ?? ''} 해시가 맞지 않습니다`);

    const tmp = await writeFresh(serverDir, rows);
    try {
        await fs.rename(tmp, dir);
    } catch (e) {
        // 같은 서버를 동시에 띄웠다 — 먼저 만든 쪽을 쓴다
        await fs.rm(tmp, { recursive: true, force: true });
        if (!await exists(dir) || !await matches(dir, listed)) throw e;
    }
    await removeOtherDigests(serverDir, meta.digest);
    return assertInside(root, dir);
}

/** 같은 서버의 예전 지문 폴더·남은 임시 폴더 */
async function removeOtherDigests(serverDir: string, keep: string): Promise<void> {
    const names = await fs.readdir(serverDir).catch(() => [] as string[]);
    await Promise.all(names.filter((n) => n !== keep).map((n) => fs.rm(path.join(serverDir, n), { recursive: true, force: true }).catch(() => undefined)));
}

/** 서버를 지웠다 — 그 서버의 펼친 폴더를 지운다(없으면 아무 일도 없다) */
export async function removeServerBundle(serverId: string, root: string = MCP_SANDBOX_BUNDLES.ROOT): Promise<void> {
    await removeEntry(root, path.join(root, dirNameOf(serverId)));
}

/** 뿌리 아래 항목 하나를 지운다 — 링크면 링크만(따라가지 않는다), 폴더면 뿌리 안인지 확인하고 통째로 */
async function removeEntry(root: string, target: string): Promise<boolean> {
    const st = await fs.lstat(target).catch(() => null);
    if (!st) return false;
    if (st.isSymbolicLink()) {
        await fs.unlink(target);
        return true;
    }
    await assertInside(root, target);
    await fs.rm(target, { recursive: true, force: true });
    return true;
}

/** 부팅 정리 — 동봉 파일이 있는 서버(DB)가 아닌 폴더를 지운다. 지운 수 */
export async function sweepOrphanBundles(deps: BundleDeps): Promise<number> {
    const root = deps.root ?? MCP_SANDBOX_BUNDLES.ROOT;
    if (!await exists(root)) return 0;
    const live = new Set((await deps.db.query<{ id: string }>(
        `SELECT DISTINCT server_id AS id FROM mcp_server_files`, [],
    )).rows.map((r) => dirNameOf(r.id)));
    let removed = 0;
    for (const name of await fs.readdir(root)) {
        if (!live.has(name) && await removeEntry(root, path.join(root, name))) removed += 1;
    }
    return removed;
}
