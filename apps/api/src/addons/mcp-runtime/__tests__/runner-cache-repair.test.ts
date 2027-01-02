/**
 * 깨진 실행기 캐시 정리 — 서버별 캐시 볼륨의 `npm/_npx/<해시>/` 하나만, 같은 런타임 이미지의 일회용 컨테이너로 (2026-12-20).
 * 인자는 고정 조립이고, 바뀌는 값은 서버 id(볼륨 이름 규칙이 안전화)와 다시 검사한 16진 해시뿐이다.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { defaultDockerExec, REMOVE_ENTRY_SCRIPT, removeContainers, repairBrokenRunnerCache, runInRunnerCache, runnerCacheContainerArgs } from '../runner-cache-repair';
import { withStderrCause } from '../connect-error';
import { buildDockerArgs, sandboxStartLabel, type SandboxConfig } from '../sandbox-docker';
import { MCP_RUNNER_CACHE_REPAIR } from '../../../config/mcp-runner-cache';

const cfg: SandboxConfig = {
    enabled: true, dockerPath: '/usr/local/bin/docker', image: 'openmake-mcp-runtime:latest', cacheVolume: 'openmake-mcp-cache',
    memory: '512m', pidsLimit: 256, cpus: '1.0', user: '1000:1000', readonly: true, ownerPid: 4321, userEgress: true,
};

const brokenAt = (path: string): unknown => withStderrCause(
    new Error('MCP error -32000: Connection closed'),
    `npm error code ENOENT\nnpm error path ${path}\nnpm error enoent Could not read package.json: Error: ENOENT: no such file or directory, open '${path}'`,
);
const BROKEN = brokenAt('/home/node/.cache/npm/_npx/d48a43ed96baaf3a/package.json');

const config = () => cfg;
const valuesOf = (args: string[], flag: string): string[] => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
const removal = (serverId: string, entry: string): string[] => runnerCacheContainerArgs(serverId, cfg, REMOVE_ENTRY_SCRIPT, [entry], ['l=1']);

describe('runnerCacheContainerArgs — 고정 조립', () => {
    it('네트워크·권한 없이, 같은 비root 사용자·읽기 전용 rootfs 로, 그 서버 캐시 볼륨 하나만 붙여 그 폴더 하나만 지운다', () => {
        expect(removal('srv-1', 'd48a43ed96baaf3a')).toEqual([
            'run', '--rm', '--network', 'none',
            '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
            '--pids-limit', String(MCP_RUNNER_CACHE_REPAIR.PIDS_LIMIT),
            '--memory', MCP_RUNNER_CACHE_REPAIR.MEMORY, '--memory-swap', MCP_RUNNER_CACHE_REPAIR.MEMORY,
            '--cpus', MCP_RUNNER_CACHE_REPAIR.CPUS,
            '--user', '1000:1000', '--read-only',
            '--label', 'openmake.role=mcp-sandbox', '--label', 'openmake.pid=4321', '--label', 'l=1',
            '-v', 'openmake-mcp-cache-srv-1:/home/node/.cache',
            '--entrypoint', 'sh',
            'openmake-mcp-runtime:latest', '-c', REMOVE_ENTRY_SCRIPT, 'sh', '/home/node/.cache/npm/_npx', 'd48a43ed96baaf3a',
        ]);
    });

    it('그 폴더만 지운다 — 그 폴더가 든 자리가 링크면 아무것도 지우지 않고 실패한다', () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'npx-repair-')));
        try {
            for (const d of ['_npx/abc/node_modules', '_npx/def', 'outside/_npx/abc', 'outside/abc']) fs.mkdirSync(path.join(root, d), { recursive: true });
            fs.symlinkSync(path.join(root, 'outside'), path.join(root, 'link'));
            const remove = (dir: string): unknown => execFileSync('sh', ['-c', REMOVE_ENTRY_SCRIPT, 'sh', path.join(root, dir), 'abc'], { stdio: 'ignore' });
            for (const dir of ['link', 'link/_npx', 'none']) expect(() => remove(dir)).toThrow();
            expect(fs.existsSync(path.join(root, 'outside/abc')) && fs.existsSync(path.join(root, 'outside/_npx/abc'))).toBe(true);
            // 그 폴더 자체가 링크여도 지우지 않는다
            fs.mkdirSync(path.join(root, 'two'));
            fs.symlinkSync(path.join(root, 'outside/abc'), path.join(root, 'two/abc'));
            expect(() => remove('two')).toThrow();
            expect([fs.readdirSync(path.join(root, 'two')), fs.existsSync(path.join(root, 'outside/abc'))]).toEqual([['abc'], true]);
            remove('_npx');
            expect(fs.readdirSync(path.join(root, '_npx'))).toEqual(['def']);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('서버 id 의 위험한 글자는 볼륨 이름 규칙(서버를 띄울 때와 같은)이 안전화한다', () => {
        const args = removal('../x:/etc', 'abc');
        expect(args[args.indexOf('-v') + 1]).toBe('openmake-mcp-cache-.._x__etc:/home/node/.cache');
    });

    it.each(['', '..', '.', 'abc/def', '../abc', 'ABC', 'xyz', 'abc ', `${'a'.repeat(65)}`, 'abc\n'])('16진 한 단계가 아닌 이름(%j)은 조립하지 않는다', (entry) => {
        expect(() => removal('srv-1', entry)).toThrow(/실행기 캐시 폴더 이름이 아니다/);
    });
});

const FAILED = { startId: 'f-1', stopped: () => false };

describe('repairBrokenRunnerCache', () => {
    /** docker 가 본 일을 순서대로 적는다 — 실패한 시작의 컨테이너 수, 볼륨을 쓰는 컨테이너를 정한다 */
    function docker(over: { failed?: string[]; users?: string; fail?: string } = {}) {
        const log: string[] = [];
        const failed = [...(over.failed ?? [''])];
        const dockerExec = jest.fn(async (_d: string, args: string[]): Promise<string> => {
            const filters = valuesOf(args, '--filter');
            const step = args[0] !== 'ps' ? args[0] : filters.includes('label=openmake.startId=f-1') ? '실패한 시작' : filters.some((f) => f.startsWith('volume=')) ? '볼륨' : '정리 확인';
            log.push(step);
            if (step === over.fail) throw new Error(`${step} 실패`);
            if (step === '실패한 시작') return failed.length > 1 ? failed.shift() as string : failed[0];
            return step === '볼륨' ? over.users ?? '' : '';
        });
        return { log, dockerExec, repair: (stopped = () => false) => repairBrokenRunnerCache('srv-1', BROKEN, { ...FAILED, stopped }, { config, dockerExec, sleep: async () => undefined }) };
    }

    it('실패한 시작의 컨테이너가 없어지고 볼륨을 쓰는 것이 없을 때, 그 폴더만 치우고 정리 컨테이너도 없어진 것을 확인한다', async () => {
        const t = docker({ failed: ['aa\n', ''] });
        await expect(t.repair()).resolves.toEqual({ repaired: true, entry: 'd48a43ed96baaf3a' });
        expect(t.log).toEqual(['실패한 시작', 'rm', '실패한 시작', '볼륨', 'run', '정리 확인']);
        const calls = t.dockerExec.mock.calls as unknown as Array<[string, string[], number]>;
        // 이 프로세스의 것만이 아니라 그 볼륨을 쓰는 모든 컨테이너를 본다
        expect(calls[3][1]).toEqual(['ps', '-aq', '--filter', 'volume=openmake-mcp-cache-srv-1']);
        const [docker_, run, timeout] = calls[4];
        expect([docker_, timeout]).toEqual(['/usr/local/bin/docker', MCP_RUNNER_CACHE_REPAIR.TIMEOUT_MS]);
        expect(run.slice(run.indexOf('--entrypoint'))).toEqual(removal('srv-1', 'd48a43ed96baaf3a').slice(run.indexOf('--entrypoint')));
        expect(valuesOf(run, '--label')).toEqual(['openmake.role=mcp-sandbox', 'openmake.pid=4321', expect.stringMatching(/^openmake\.startId=[0-9a-f-]{36}$/)]);
        expect(valuesOf(calls[5][1], '--filter')).toEqual([`label=${valuesOf(run, '--label')[2]}`, 'label=openmake.pid=4321']);
    });

    it('볼륨을 쓰는 컨테이너가 있으면 지우지 않는다', async () => {
        const t = docker({ users: 'dd\nee\n' });
        await expect(t.repair()).resolves.toEqual({ repaired: false, reason: 'in_use', detail: 'dd ee' });
        expect(t.log).not.toContain('run');
    });

    it('지우기 전에 멈췄으면 지우지 않는다', async () => {
        const t = docker();
        await expect(t.repair(() => true)).resolves.toEqual({ repaired: false, reason: 'stopped' });
        expect(t.log).not.toContain('run');
    });

    it.each(['실패한 시작', '볼륨'])('%s 을 확인하지 못하면 지우지 않는다', async (fail) => {
        const t = docker({ fail });
        await expect(t.repair()).resolves.toEqual({ repaired: false, reason: 'failed', detail: `${fail} 실패` });
        expect(t.log).not.toContain('run');
    });

    it('실패한 시작의 컨테이너가 사라지지 않으면 지우지 않는다', async () => {
        const t = docker({ failed: ['aa'] });
        await expect(t.repair()).resolves.toMatchObject({ repaired: false, reason: 'failed' });
        expect(t.log).not.toContain('run');
    });

    it('샌드박스가 꺼진 설치(호스트 npx)는 건드리지 않고 이유만 돌려준다', async () => {
        const dockerExec = jest.fn();
        const hostBroken = brokenAt('/Users/user/.npm/_npx/0f1e2d3c/package.json');
        await expect(repairBrokenRunnerCache('srv-1', hostBroken, FAILED, { config: () => ({ ...cfg, enabled: false, dockerPath: null }), dockerExec }))
            .resolves.toEqual({ repaired: false, reason: 'sandbox_off' });
        expect(dockerExec).not.toHaveBeenCalled();
    });

    it('출력의 캐시 폴더가 컨테이너의 npm 캐시가 아니면 지우지 않는다', async () => {
        const dockerExec = jest.fn();
        await expect(repairBrokenRunnerCache('srv-1', brokenAt('/root/.npm/_npx/0f1e2d3c/package.json'), FAILED, { config: () => cfg, dockerExec }))
            .resolves.toEqual({ repaired: false, reason: 'outside_sandbox_cache', detail: '/root/.npm' });
        expect(dockerExec).not.toHaveBeenCalled();
    });

    it('docker 를 못 찾으면 지우지 않는다', async () => {
        const dockerExec = jest.fn();
        await expect(repairBrokenRunnerCache('srv-1', BROKEN, FAILED, { config: () => ({ ...cfg, dockerPath: null }), dockerExec }))
            .resolves.toEqual({ repaired: false, reason: 'docker_unavailable' });
        expect(dockerExec).not.toHaveBeenCalled();
    });

    it('정리 컨테이너가 실패해도 throw 하지 않고 failed 를 돌려준다', async () => {
        const dockerExec = jest.fn().mockRejectedValue(new Error('Unable to find image'));
        await expect(repairBrokenRunnerCache('srv-1', BROKEN, FAILED, { config: () => cfg, dockerExec }))
            .resolves.toEqual({ repaired: false, reason: 'failed', detail: 'Unable to find image' });
    });

    it('깨진 npx 캐시가 아닌 실패는 아무것도 하지 않는다', async () => {
        const dockerExec = jest.fn();
        const other = withStderrCause(new Error('MCP error -32000: Connection closed'), 'Error: Cannot find module \'/app/index.js\'');
        await expect(repairBrokenRunnerCache('srv-1', other, FAILED, { config: () => cfg, dockerExec })).resolves.toEqual({ repaired: false, reason: 'not_broken_npx_cache' });
        expect(dockerExec).not.toHaveBeenCalled();
    });
});

describe('defaultDockerExec', () => {
    it('종료 신호를 무시하는 명령도 제한 시간에 끝낸다', async () => {
        await expect(defaultDockerExec('/bin/sh', ['-c', 'trap "" TERM; i=0; while [ $i -lt 50 ]; do i=$((i+1)); sleep 0.1; done'], 200)).rejects.toThrow();
    }, 3000);
});

describe('runInRunnerCache', () => {
    it('명령이 실패해도 그 컨테이너가 없어진 것을 확인한 뒤에 실패한다', async () => {
        const log: string[] = [];
        let left = 'cc\n';
        const dockerExec = jest.fn(async (_d: string, args: string[]) => {
            log.push(args[0]);
            if (args[0] === 'run') throw new Error('timed out');
            if (args[0] === 'rm') { left = ''; return ''; }
            return left;
        });
        await expect(runInRunnerCache('s', 'true', ['abc'], { config, dockerExec })).rejects.toThrow('timed out');
        expect(log).toEqual(['run', 'ps', 'rm', 'ps']);
    });

    it('명령이 끝났어도 컨테이너가 남으면 실패다', async () => {
        const dockerExec = jest.fn(async (_d: string, args: string[]) => (args[0] === 'ps' ? 'cc\n' : 'out'));
        await expect(runInRunnerCache('s', 'true', ['abc'], { config, dockerExec, sleep: async () => undefined })).rejects.toThrow(/사라지지 않는다: cc/);
    });
});

describe('removeContainers', () => {
    it('실패한 시작의 컨테이너는 그 시작의 라벨로만 찾는다 — 같은 서버의 다른 시작은 걸리지 않는다', async () => {
        const dockerExec = jest.fn().mockResolvedValue('');
        await removeContainers(sandboxStartLabel('mine'), { config, dockerExec });
        const wanted = valuesOf(dockerExec.mock.calls[0][1] as string[], '--filter').map((f) => f.replace(/^label=/, ''));
        expect(wanted).toEqual(['openmake.startId=mine', 'openmake.pid=4321']);
        const found = (startId: string): boolean => {
            const labels = valuesOf(buildDockerArgs({ command: 'npx', args: ['-y', 'a'], serverId: 's', network: 'none', startId }, cfg), '--label');
            return wanted.every((w) => labels.includes(w));
        };
        expect([found('mine'), found('other')]).toEqual([true, false]);
    });

    const MINE = sandboxStartLabel('mine');
    const LIST = ['ps', '-aq', '--filter', `label=${MINE}`, '--filter', 'label=openmake.pid=4321'];

    it('찾은 것을 없애고, 없어진 것을 확인한다', async () => {
        const dockerExec = jest.fn().mockResolvedValueOnce('aa\nbb\n').mockResolvedValueOnce('').mockResolvedValueOnce('\n');
        await removeContainers(MINE, { config, dockerExec });
        expect(dockerExec.mock.calls.map((c) => c[1])).toEqual([LIST, ['rm', '-f', 'aa', 'bb'], LIST]);
    });

    it('이미 사라지는 중이라 지우기가 실패해도 없어졌으면 된다', async () => {
        const dockerExec = jest.fn().mockResolvedValueOnce('aa\n').mockRejectedValueOnce(new Error('removal already in progress')).mockResolvedValueOnce('');
        await expect(removeContainers(MINE, { config, dockerExec })).resolves.toBeUndefined();
    });

    it('끝내 남아 있거나 확인하지 못하면 던진다 — 다음 설치와 겹치지 않게', async () => {
        const sleep = jest.fn().mockResolvedValue(undefined);
        const stuck = jest.fn(async (_d: string, args: string[]) => (args[0] === 'ps' ? 'aa\n' : ''));
        await expect(removeContainers(MINE, { config, dockerExec: stuck, sleep })).rejects.toThrow(/aa/);
        await expect(removeContainers(MINE, { config, dockerExec: jest.fn().mockRejectedValue(new Error('no daemon')), sleep })).rejects.toThrow('no daemon');
    });

    it.each([['docker 를 찾지 못하면', { dockerPath: null }], ['격리가 꺼져 있으면', { enabled: false }]])('%s 조회하지 못한 것이므로 던진다', async (_name, over) => {
        const dockerExec = jest.fn().mockResolvedValue('');
        await expect(removeContainers(MINE, { config: () => ({ ...cfg, ...over }), dockerExec })).rejects.toThrow(/확인하지 못했다/);
        expect(dockerExec).not.toHaveBeenCalled();
    });
});
