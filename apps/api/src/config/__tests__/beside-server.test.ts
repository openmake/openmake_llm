/** 돌고 있는 서버 옆에서 도는 평가 — 서버의 작업·리서치·컨테이너를 정리하지 않고, 서버의 청소에도 걸리지 않는다. */
import { chmod, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Pool } from 'pg';

let base: string;
beforeEach(async () => { jest.resetModules(); base = await mkdtemp(join(tmpdir(), 'omk-beside-')); });
afterEach(() => rm(base, { recursive: true, force: true }));

/** 모듈을 새로 읽는다 — 표시는 프로세스에 한 번 하고 되돌리지 않는다. 서버면 표시하지 않는다 */
async function load(beside: boolean) {
    if (beside) (await import('../beside-server')).runBesideServer();
    const { initSchema } = await import('../../data/models/schema-initializer');
    const sandbox = await import('../../services/task-sandbox/sandbox');
    const { getTaskSandboxConfig } = await import('../task-sandbox');
    // 부른 인자를 적고, 목록을 물으면 서버의 것과 평가의 것을 이름 거르기 없이 낸다
    const bin = join(base, 'docker');
    const log = join(base, 'calls');
    await writeFile(bin, `#!/bin/sh\necho "$*" >> '${log}'\n[ "$1" = ps ] && printf 'omk-task-eval-a\\nomk-eval-eval-b\\n'\nexit 0\n`, 'utf8');
    await chmod(bin, 0o755);
    const cfg = { ...getTaskSandboxConfig(), dockerPath: bin, workspaceRoot: join(base, 'ws') };
    return { initSchema, sandbox, cfg, calls: async () => (await readFile(log, 'utf8')).trim().split('\n') };
}

test('서버는 부팅할 때 정리하고, 옆에서 도는 평가는 DB 에 아무 문장도 보내지 않는다', async () => {
    const query = jest.fn(async () => ({ rowCount: 0, rows: [] }));
    const pool = { query } as unknown as Pool;
    await (await load(true)).initSchema(pool);
    expect(query).not.toHaveBeenCalled();
    jest.resetModules();
    await (await load(false)).initSchema(pool);
    expect(query.mock.calls.map((c: unknown[]) => String(c[0])).join('\n')).toMatch(/UPDATE research_sessions/);
});

test.each([[false, 'omk-task-', 'eval-a'], [true, 'omk-eval-', 'eval-b']])('옆에서 돈다(%s): 컨테이너 이름은 %s 로 시작하고, 남은 것도 제 이름만 찾는다', async (beside, prefix, own) => {
    const { sandbox, cfg, calls } = await load(beside);
    expect(new sandbox.TaskSandbox('t1', cfg).containerName).toBe(`${prefix}t1`);
    expect(await sandbox.listTaskLeftovers('eval-', cfg)).toEqual([own]);
    await sandbox.reapOrphanTaskSandboxes(cfg);
    const filters = (await calls()).filter((c) => c.startsWith('ps')).join('\n');
    expect(filters).toContain(`name=${prefix}`);
    expect(filters).not.toContain(beside ? 'name=omk-task-' : 'name=omk-eval-');
});
