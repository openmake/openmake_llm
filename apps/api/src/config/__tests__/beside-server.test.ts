/** 돌고 있는 서버 옆에서 도는 평가 — 서버의 작업·리서치·컨테이너를 정리하지 않고, 서버의 청소에도 걸리지 않는다. */
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'fs/promises';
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

test('옆에서 도는 평가는 스키마를 다시 적용하지 않는다 — 서버가 쓰는 중인 테이블을 잠그지 않는다', async () => {
    const query = jest.fn(async () => ({ rowCount: 0, rows: [] }));
    const pool = { query } as unknown as Pool;
    await (await load(true)).initSchema(pool);
    expect(query).not.toHaveBeenCalled();
    jest.resetModules();
    await (await load(false)).initSchema(pool);
    expect(query.mock.calls.map((c: unknown[]) => String(c[0])).join('\n')).toMatch(/CREATE TABLE IF NOT EXISTS/);
});

test.each([[false, 'omk-task-', 'eval-a'], [true, 'omk-eval-', 'eval-b']])('옆에서 돈다(%s): 컨테이너 이름은 %s 로 시작하고, 남은 것도 제 이름만 찾는다', async (beside, prefix, own) => {
    const { sandbox, cfg, calls } = await load(beside);
    expect(new sandbox.TaskSandbox('t1', cfg).containerName).toBe(`${prefix}t1`);
    expect(await sandbox.listTaskLeftovers('eval-', cfg)).toEqual([own]);
    const filters = (await calls()).filter((c) => c.startsWith('ps')).join('\n');
    expect(filters).toContain(`name=${prefix}`);
    expect(filters).not.toContain(beside ? 'name=omk-task-' : 'name=omk-eval-');
});

test('서버의 청소는 서버만 한다 — 옆에서 도는 평가가 불러도 docker 에 묻지 않고 폴더도 지우지 않는다', async () => {
    const old = async (cfg: { workspaceRoot: string; workspaceTtlMs: number }) => { await mkdir(join(cfg.workspaceRoot, 'gone'), { recursive: true }); return Date.now() + cfg.workspaceTtlMs * 2; };
    const beside = await load(true);
    const now = await old(beside.cfg);
    expect(await beside.sandbox.reapOrphanTaskSandboxes(beside.cfg)).toBe(0);
    expect(await beside.sandbox.reapStaleWorkspaces(now, beside.cfg)).toBe(0);
    await expect(beside.calls()).rejects.toThrow(/ENOENT/);
    expect(await readdir(beside.cfg.workspaceRoot)).toEqual(['gone']);

    jest.resetModules();
    const server = await load(false);
    await server.sandbox.reapOrphanTaskSandboxes(server.cfg);
    expect((await server.calls()).join('\n')).toMatch(/^ps -aq --filter name=omk-task-/);
});

test.each([[false, 'omk-task-'], [true, 'omk-eval-']])('옆에서 돈다(%s): 동시 실행 수는 %s 컨테이너만 센다', async (beside, prefix) => {
    const { sandbox, cfg } = await load(beside);
    // docker 처럼 이름으로 거른다 — 서버의 것 셋, 평가의 것 하나가 돌고 있다
    await writeFile(cfg.dockerPath, `#!/bin/sh
case "$*" in
  "ps -q --filter name=omk-task-") printf 'a\\nb\\nc\\n' ;;
  "ps -q --filter name=omk-eval-") printf 'd\\n' ;;
  rm*|inspect*) echo "Error: No such container" >&2; exit 1 ;;
esac
exit 0
`, 'utf8');
    const running = prefix === 'omk-task-' ? 3 : 1;
    await expect(new sandbox.TaskSandbox('t1', { ...cfg, maxConcurrent: running }).create()).rejects.toThrow(sandbox.TaskSandboxCapacityError);
    await expect(new sandbox.TaskSandbox('t2', { ...cfg, maxConcurrent: running + 1 }).create()).resolves.toBeUndefined();
});

test('기억을 저장하는 도구는 서버의 작업에만 있다 — 평가에는 승인할 사람이 없다', async () => {
    const names = async () => (await import('../../services/agent-task/memory-save-tool')).createMemorySaveTools('t', { enabled: true, floorActive: true }).map((t) => t.tool.name);
    expect(await names()).toEqual(['memory_save']);
    (await import('../beside-server')).runBesideServer();
    expect(await names()).toEqual([]);
});

test('키-값 저장소를 서버와 나눠 쓰지 않는다 — .env 를 베껴 redis 로 적혀 있어도 메모리를 쓴다', async () => {
    const constructed = jest.fn();
    jest.doMock('../../storage/redis-store', () => ({ RedisStore: class { constructor(url: string) { constructed(url); } } }));
    jest.doMock('../index', () => ({ getConfig: () => ({ storageBackend: 'redis', redisUrl: 'redis://localhost:6379' }) }));
    try {
        const storage = await import('../../storage');
        storage.getKeyValueStore();
        expect(constructed).toHaveBeenCalledTimes(1);
        storage.resetKeyValueStoreForTests();
        (await import('../beside-server')).runBesideServer();
        expect(storage.getKeyValueStore().backend).toBe('memory');
        expect(constructed).toHaveBeenCalledTimes(1);
    } finally {
        jest.dontMock('../../storage/redis-store');
        jest.dontMock('../index');
    }
});
