import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLoginState, writeLoginState } from './browser-login-state';

describe('로그인 상태 — 폴더 검사', () => {
    let base: string;
    let cfg: { workspaceRoot: string; browserPersist: boolean };
    const root = () => `${cfg.workspaceRoot}-browser-state`;
    const prevRoot = process.env.TASK_SANDBOX_BROWSER_STATE_ROOT;

    beforeAll(() => { delete process.env.TASK_SANDBOX_BROWSER_STATE_ROOT; });
    afterAll(() => { if (prevRoot !== undefined) process.env.TASK_SANDBOX_BROWSER_STATE_ROOT = prevRoot; });
    beforeEach(async () => {
        base = await mkdtemp(join(tmpdir(), 'omk-login-state-'));
        cfg = { workspaceRoot: join(base, 'ws'), browserPersist: true };
    });
    afterEach(async () => { await rm(base, { recursive: true, force: true }); });

    it('쓴 상태를 그대로 읽는다', async () => {
        expect(await writeLoginState('task-a', { cookies: [1] }, cfg)).toBe(true);
        expect(await readLoginState('task-a', cfg)).toEqual({ cookies: [1] });
        expect(await readLoginState('task-none', cfg)).toBeUndefined();
    });

    it('작업별 폴더가 심링크면 가리킨 곳의 상태를 읽지 않는다', async () => {
        await writeLoginState('task-a', { cookies: ['a'] }, cfg);
        const other = join(base, 'elsewhere');
        await mkdir(other, { mode: 0o700 });
        await writeFile(join(other, 'state.json'), JSON.stringify({ cookies: ['foreign'] }), { mode: 0o600 });
        await symlink(other, join(root(), 'task-b'));
        await expect(readLoginState('task-b', cfg)).rejects.toThrow('실제 폴더가 아닙니다');
    });

    it('상태 루트가 심링크면 읽지 않는다', async () => {
        const real = join(base, 'real-root');
        await mkdir(join(real, 'task-a'), { recursive: true, mode: 0o700 });
        await writeFile(join(real, 'task-a', 'state.json'), JSON.stringify({ cookies: ['x'] }), { mode: 0o600 });
        await symlink(real, root());
        await expect(readLoginState('task-a', cfg)).rejects.toThrow('실제 폴더가 아닙니다');
    });

    it('다른 계정에 열린 기존 작업 폴더는 읽거나 쓸 때 0700 으로 맞춘다', async () => {
        await writeLoginState('task-a', { cookies: [] }, cfg);
        const dir = join(root(), 'task-a');
        await chmod(dir, 0o755);
        await readLoginState('task-a', cfg);
        expect((await stat(dir)).mode & 0o777).toBe(0o700);
        await chmod(dir, 0o775);
        await writeLoginState('task-a', { cookies: [] }, cfg);
        expect((await stat(dir)).mode & 0o777).toBe(0o700);
    });
});
