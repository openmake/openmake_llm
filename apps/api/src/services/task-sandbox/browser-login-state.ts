/**
 * 공유 브라우저의 로그인 상태 파일(쿠키·localStorage) — 작업 폴더 밖 비공개 폴더의 `<작업>/state.json`.
 *
 * 작업 폴더에 두면 에이전트의 셸이 쿠키를 읽는다. 폴더 0700·파일 0600, 임시 파일에 다 쓴 뒤 바꿔 끼우고, 심링크는 따라가지
 * 않는다. 로그인 유지(browserPersist)를 끈 설치에서는 저장도 읽기도 하지 않는다. 내용은 로그에 남기지 않는다.
 *
 * @module services/task-sandbox/browser-login-state
 */
import { constants } from 'fs';
import { lstat, mkdir, open, readdir, rm, stat } from 'fs/promises';
import { join } from 'path';
import { BROWSER_LIFECYCLE, browserLoginStateRoot } from '../../config/agent-task-browser-web';
import { getTaskSandboxConfig, type TaskSandboxConfig } from '../../config/task-sandbox';
import { ensurePrivateRoot, writeFileAtomicNoFollow } from './sandbox-host-write';
import { sanitizeId } from './sandbox-docker-cli';

type StateConfig = Pick<TaskSandboxConfig, 'workspaceRoot' | 'browserPersist'>;
const STATE_FILE = 'state.json';
const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT';

function stateDir(taskId: string, cfg: StateConfig): string {
    const name = sanitizeId(taskId);
    if (/^\.+$/.test(name)) throw new Error('작업 id 로 폴더를 정할 수 없습니다');
    return join(browserLoginStateRoot(cfg.workspaceRoot), name);
}

export async function writeLoginState(taskId: string, state: unknown, cfg: StateConfig = getTaskSandboxConfig()): Promise<boolean> {
    if (!cfg.browserPersist) return false;
    const body = JSON.stringify(state);
    if (Buffer.byteLength(body) > BROWSER_LIFECYCLE.LOGIN_STATE_MAX_BYTES) return false;
    await ensurePrivateRoot(browserLoginStateRoot(cfg.workspaceRoot), 'TASK_SANDBOX_BROWSER_STATE_ROOT');
    const dir = stateDir(taskId, cfg);
    await mkdir(dir, { mode: 0o700 }).catch((e: unknown) => { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; });
    if (!(await lstat(dir)).isDirectory()) throw new Error('로그인 상태 폴더가 폴더가 아닙니다');
    await writeFileAtomicNoFollow(join(dir, STATE_FILE), body, { mode: 0o600 });
    return true;
}

/** 저장된 로그인 상태 — 없거나 쓰지 않는 설치면 undefined, 읽지 못하거나 깨졌으면 던진다 */
export async function readLoginState(taskId: string, cfg: StateConfig = getTaskSandboxConfig()): Promise<unknown | undefined> {
    if (!cfg.browserPersist) return undefined;
    let fh;
    try {
        fh = await open(join(stateDir(taskId, cfg), STATE_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (e) {
        if (missing(e)) return undefined;
        throw e;
    }
    try {
        const st = await fh.stat();
        if (!st.isFile() || st.size > BROWSER_LIFECYCLE.LOGIN_STATE_MAX_BYTES) throw new Error('로그인 상태 파일이 올바르지 않습니다');
        return JSON.parse(await fh.readFile('utf8')) as unknown;
    } finally {
        await fh.close();
    }
}

export async function removeLoginState(taskId: string, cfg: StateConfig = getTaskSandboxConfig()): Promise<void> {
    await rm(stateDir(taskId, cfg), { recursive: true, force: true });
}

/** 이어가기 — 앞 작업의 로그인 상태를 후속 작업에 옮긴다(없으면 아무것도 하지 않는다). 읽거나 쓰지 못하면 던진다 */
export async function copyLoginState(fromTaskId: string, toTaskId: string, cfg: StateConfig = getTaskSandboxConfig()): Promise<void> {
    const state = await readLoginState(fromTaskId, cfg);
    if (state !== undefined && !await writeLoginState(toTaskId, state, cfg)) throw new Error('로그인 상태를 옮기지 못했습니다');
}

/** 작업 공간이 이미 없는 오래된 로그인 상태를 지운다 — 작업 공간을 지울 때 함께 지우지 못한 것(중단·권한 오류)의 마무리 */
export async function reapStaleLoginStates(
    nowMs: number, cfg: Pick<TaskSandboxConfig, 'workspaceRoot' | 'workspaceTtlMs'>,
): Promise<number> {
    const root = browserLoginStateRoot(cfg.workspaceRoot);
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    let removed = 0;
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const dir = join(root, entry.name);
        try {
            if (nowMs - (await stat(dir)).mtimeMs <= cfg.workspaceTtlMs) continue;
            if (await stat(join(cfg.workspaceRoot, entry.name)).then(() => true, (e: unknown) => !missing(e))) continue;
            await rm(dir, { recursive: true, force: true });
            removed++;
        } catch { /* 다음 주기에 다시 본다 */ }
    }
    return removed;
}
