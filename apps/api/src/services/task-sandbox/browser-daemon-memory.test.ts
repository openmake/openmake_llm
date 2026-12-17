/**
 * 공유 브라우저 데몬의 메모리 상한 — TASK_SANDBOX_BROWSER_MEMORY 로 작업 컨테이너(TASK_SANDBOX_MEMORY)와 따로 정한다.
 * 비우면 작업 컨테이너 값을 쓴다. --memory 와 --memory-swap 은 같은 값(swap 없음). 작업 컨테이너 인자는 바뀌지 않는다.
 */
import { getTaskSandboxConfig } from '../../config/task-sandbox';
import { buildBrowserDaemonRunArgs } from './browser-daemon-args';
import { buildRunArgs } from './sandbox-docker-cli';

const ENV_KEYS = ['TASK_SANDBOX_MEMORY', 'TASK_SANDBOX_BROWSER_MEMORY'] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => { for (const k of ENV_KEYS) saved[k] = process.env[k]; });
afterEach(() => {
    for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
    }
});

/** 인자 목록에서 플래그 바로 뒤의 값 */
const valueOf = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
function argsWith(env: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
    for (const k of ENV_KEYS) {
        if (env[k] === undefined) delete process.env[k];
        else process.env[k] = env[k];
    }
    const cfg = { ...getTaskSandboxConfig(), egressProxyEnabled: false, browserNetwork: 'bridge', workspaceRoot: '/srv/omk-ws' };
    return { daemon: buildBrowserDaemonRunArgs('task-1', cfg, { guardEnv: [] }), sandbox: buildRunArgs('omk-task-1', '/srv/omk-ws/task-1', cfg) };
}

describe('공유 브라우저 데몬 메모리 상한', () => {
    it('TASK_SANDBOX_BROWSER_MEMORY 를 주면 데몬만 그 값을 쓰고, --memory-swap 도 같은 값이다', () => {
        const { daemon, sandbox } = argsWith({ TASK_SANDBOX_MEMORY: '1g', TASK_SANDBOX_BROWSER_MEMORY: '768m' });
        expect([valueOf(daemon, '--memory'), valueOf(daemon, '--memory-swap')]).toEqual(['768m', '768m']);
        expect([valueOf(sandbox, '--memory'), valueOf(sandbox, '--memory-swap')]).toEqual(['1g', '1g']);
        expect(daemon.filter((a) => a === '--memory')).toHaveLength(1);
    });

    it.each([['없으면', undefined], ['비어 있으면', ''], ['공백뿐이면', '  ']])('브라우저 값이 %s 작업 컨테이너 값(TASK_SANDBOX_MEMORY)을 쓴다', (_label, browserMemory) => {
        const { daemon } = argsWith({ TASK_SANDBOX_MEMORY: '2g', TASK_SANDBOX_BROWSER_MEMORY: browserMemory });
        expect([valueOf(daemon, '--memory'), valueOf(daemon, '--memory-swap')]).toEqual(['2g', '2g']);
    });

    it('둘 다 없으면 기본 1g', () => {
        const { daemon, sandbox } = argsWith({});
        expect(valueOf(daemon, '--memory')).toBe('1g');
        expect(valueOf(sandbox, '--memory')).toBe('1g');
    });
});
