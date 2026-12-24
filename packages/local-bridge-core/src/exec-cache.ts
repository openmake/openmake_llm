/**
 * 허용한 명령의 전용 도구 캐시 — 연결 폴더마다 하나(`~/.openmake/exec-cache/<키>`). 왜 나누는지는 constants 의 EXEC_CACHE_SUBPATH.
 *
 * 이 폴더 안은 샌드박스 안의 자식이 마음대로 바꾼다. 그래서 샌드박스 밖의 코어가 그 안을 만지는 일(폴더·링크 만들기, 오래된 것 지우기)은 모두
 * 연 폴더 기준으로 한다(held-dir.ts) — 심링크를 심어 두어도 그 너머를 건드리지 않는다. 키가 되는 폴더 자신은 샌드박스가 옮기지 못한다(sandbox.ts).
 */
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { EXEC_CACHE_DIR_ENV, EXEC_CACHE_ENV, EXEC_CACHE_KEEP_MS, EXEC_CACHE_KEY_LENGTH, EXEC_CACHE_LINKS, EXEC_CACHE_SHARED_TMP_SUFFIX, EXEC_CACHE_SUBPATH, EXEC_CACHE_TMP, EXEC_TMP_KEEP_MS } from './constants';
import { HeldDir } from './held-dir';

const fsp = fs.promises;
const KEY_RE = new RegExp(`^[0-9a-f]{${EXEC_CACHE_KEY_LENGTH}}(${EXEC_CACHE_SHARED_TMP_SUFFIX})?$`);

/** 전용 캐시들을 모아 두는 폴더 — 환경변수로 옮길 수 있다(절대경로만). */
export function execCacheBase(home: string, override = process.env[EXEC_CACHE_DIR_ENV]): string {
    return override && path.isAbsolute(override) ? path.join(override) : path.join(home, EXEC_CACHE_SUBPATH);
}

/** 이 연결 폴더(실경로)의 전용 캐시. */
export function execCacheDir(base: string, root: string): string {
    return path.join(base, createHash('sha256').update(root).digest('hex').slice(0, EXEC_CACHE_KEY_LENGTH));
}

/** 도구를 전용 캐시로 보내는 환경변수. */
export function execCacheEnv(dir: string): Record<string, string> {
    return Object.fromEntries(Object.entries(EXEC_CACHE_ENV).map(([k, v]) => [k, v.replace('{cache}', dir)]));
}

/** 연결할 때 — 모으는 폴더를 만들고 이 폴더의 캐시 자리를 실경로로 돌려준다. 만들 수 없으면 만들었을 자리(그 명령의 캐시 쓰기만 실패한다). */
export function locateExecCache(home: string, root: string): string {
    const base = execCacheBase(home);
    try {
        fs.mkdirSync(base, { recursive: true, mode: 0o700 });
        return execCacheDir(fs.realpathSync.native(base), root);
    } catch { return execCacheDir(base, root); }
}

/** 명령을 띄우기 직전 — 캐시·임시 폴더와 사용자 설정 링크를 갖춘다. 이미 있으면 확인만 한다. */
export async function readyExecCache(home: string, dir: string): Promise<void> {
    await fsp.mkdir(dir, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'EEXIST') throw e; });
    const now = new Date();
    await fsp.utimes(dir, now, now); // 마지막으로 쓴 때 — pruneExecCaches 가 본다
    const held = await HeldDir.open(dir);
    if (!held) return;
    try {
        await (await held.makeChild(EXEC_CACHE_TMP)).close();
        for (const [sub, from, names] of EXEC_CACHE_LINKS) {
            const child = await held.makeChild(sub);
            try {
                for (const name of names) {
                    const target = path.join(home, from, name);
                    if (fs.existsSync(target)) await child.symlink(target, name);
                }
            } finally { await child.close(); }
        }
    } finally { await held.close(); }
}

/** 임시 폴더 하나에서 오래된 것을 지운다. */
async function pruneTmp(tmp: HeldDir, before: number): Promise<void> {
    try {
        for (const name of await tmp.names()) if (await tmp.olderThan(name, before)) await tmp.remove(name, true);
    } finally { await tmp.close(); }
}

/** 연결 뒤 첫 명령 때 뒤에서 — 오래 쓰지 않은 다른 폴더의 캐시와, 이 폴더의 오래된 임시 파일을 지운다. */
export async function pruneExecCaches(dir: string, now = Date.now()): Promise<void> {
    const base = await HeldDir.open(path.dirname(dir));
    if (!base) return;
    const [mine, shared] = [path.basename(dir), path.basename(dir) + EXEC_CACHE_SHARED_TMP_SUFFIX];
    try {
        const names = await base.names();
        for (const name of names) {
            if (KEY_RE.test(name) && name !== mine && name !== shared && await base.olderThan(name, now - EXEC_CACHE_KEEP_MS)) await base.remove(name, true);
        }
        if (names.includes(shared)) await pruneTmp(await base.makeChild(shared), now - EXEC_TMP_KEEP_MS);
        if (!names.includes(mine)) return;
        const own = await base.makeChild(mine);
        try { await pruneTmp(await own.makeChild(EXEC_CACHE_TMP), now - EXEC_TMP_KEEP_MS); } finally { await own.close(); }
    } finally { await base.close(); }
}
