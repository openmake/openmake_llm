/**
 * 깨진 실행기 캐시 정리 — 서버별 캐시 볼륨의 `npm/_npx/<해시>/` 하나만, 같은 런타임 이미지의 일회용 컨테이너로 (2026-12-20).
 * 인자는 고정 조립이고, 바뀌는 값은 서버 id(볼륨 이름 규칙이 안전화)와 다시 검사한 16진 해시뿐이다.
 */
import { buildRunnerCacheRepairArgs, repairBrokenRunnerCache } from '../runner-cache-repair';
import { withStderrCause } from '../connect-error';
import type { SandboxConfig } from '../sandbox-docker';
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

describe('buildRunnerCacheRepairArgs — 고정 조립', () => {
    it('네트워크·권한 없이, 같은 비root 사용자·읽기 전용 rootfs 로, 그 서버 캐시 볼륨 하나만 붙여 그 폴더 하나만 지운다', () => {
        expect(buildRunnerCacheRepairArgs('srv-1', 'd48a43ed96baaf3a', cfg)).toEqual([
            'run', '--rm', '--network', 'none',
            '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
            '--pids-limit', String(MCP_RUNNER_CACHE_REPAIR.PIDS_LIMIT),
            '--memory', MCP_RUNNER_CACHE_REPAIR.MEMORY, '--memory-swap', MCP_RUNNER_CACHE_REPAIR.MEMORY,
            '--cpus', MCP_RUNNER_CACHE_REPAIR.CPUS,
            '--user', '1000:1000', '--read-only',
            '--label', 'openmake.role=mcp-sandbox', '--label', 'openmake.pid=4321',
            '-v', 'openmake-mcp-cache-srv-1:/home/node/.cache',
            '--entrypoint', 'rm',
            'openmake-mcp-runtime:latest', '-rf', '--', '/home/node/.cache/npm/_npx/d48a43ed96baaf3a',
        ]);
    });

    it('서버 id 의 위험한 글자는 볼륨 이름 규칙(서버를 띄울 때와 같은)이 안전화한다', () => {
        const args = buildRunnerCacheRepairArgs('../x:/etc', 'abc', cfg);
        expect(args[args.indexOf('-v') + 1]).toBe('openmake-mcp-cache-.._x__etc:/home/node/.cache');
    });

    it.each(['', '..', '.', 'abc/def', '../abc', 'ABC', 'xyz', 'abc ', `${'a'.repeat(65)}`, 'abc\n'])('16진 한 단계가 아닌 이름(%j)은 조립하지 않는다', (entry) => {
        expect(() => buildRunnerCacheRepairArgs('srv-1', entry, cfg)).toThrow(/지울 수 없는 실행기 캐시 폴더 이름/);
    });
});

describe('repairBrokenRunnerCache', () => {
    it('깨진 npx 캐시 — 정리 컨테이너를 한 번 돌리고 치운 폴더 이름을 돌려준다', async () => {
        const dockerExec = jest.fn().mockResolvedValue(undefined);
        await expect(repairBrokenRunnerCache('srv-1', BROKEN, { config: () => cfg, dockerExec })).resolves.toEqual({ repaired: true, entry: 'd48a43ed96baaf3a' });
        expect(dockerExec).toHaveBeenCalledTimes(1);
        expect(dockerExec).toHaveBeenCalledWith('/usr/local/bin/docker', buildRunnerCacheRepairArgs('srv-1', 'd48a43ed96baaf3a', cfg), MCP_RUNNER_CACHE_REPAIR.TIMEOUT_MS);
    });

    it('샌드박스가 꺼진 설치(호스트 npx)는 건드리지 않고 이유만 돌려준다', async () => {
        const dockerExec = jest.fn();
        const hostBroken = brokenAt('/Users/someone/.npm/_npx/0f1e2d3c/package.json');
        await expect(repairBrokenRunnerCache('srv-1', hostBroken, { config: () => ({ ...cfg, enabled: false, dockerPath: null }), dockerExec }))
            .resolves.toEqual({ repaired: false, reason: 'sandbox_off' });
        expect(dockerExec).not.toHaveBeenCalled();
    });

    it('출력의 캐시 폴더가 컨테이너의 npm 캐시가 아니면 지우지 않는다', async () => {
        const dockerExec = jest.fn();
        await expect(repairBrokenRunnerCache('srv-1', brokenAt('/root/.npm/_npx/0f1e2d3c/package.json'), { config: () => cfg, dockerExec }))
            .resolves.toEqual({ repaired: false, reason: 'outside_sandbox_cache', detail: '/root/.npm' });
        expect(dockerExec).not.toHaveBeenCalled();
    });

    it('docker 를 못 찾으면 지우지 않는다', async () => {
        const dockerExec = jest.fn();
        await expect(repairBrokenRunnerCache('srv-1', BROKEN, { config: () => ({ ...cfg, dockerPath: null }), dockerExec }))
            .resolves.toEqual({ repaired: false, reason: 'docker_unavailable' });
        expect(dockerExec).not.toHaveBeenCalled();
    });

    it('정리 컨테이너가 실패해도 throw 하지 않고 failed 를 돌려준다', async () => {
        const dockerExec = jest.fn().mockRejectedValue(new Error('Unable to find image'));
        await expect(repairBrokenRunnerCache('srv-1', BROKEN, { config: () => cfg, dockerExec }))
            .resolves.toEqual({ repaired: false, reason: 'failed', detail: 'Unable to find image' });
    });

    it('깨진 npx 캐시가 아닌 실패는 아무것도 하지 않는다', async () => {
        const dockerExec = jest.fn();
        const other = withStderrCause(new Error('MCP error -32000: Connection closed'), 'Error: Cannot find module \'/app/index.js\'');
        await expect(repairBrokenRunnerCache('srv-1', other, { config: () => cfg, dockerExec })).resolves.toEqual({ repaired: false, reason: 'not_broken_npx_cache' });
        expect(dockerExec).not.toHaveBeenCalled();
    });
});
