/**
 * 설치하다 메모리 상한에 걸려 죽은 서버 — docker 의 oom 기록으로 알아보고, 끝나지 않은 npx 설치만 치운다.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { clearUnfinishedInstalls, ranOutOfMemory, UNFINISHED_NPX_CLEANUP_SCRIPT } from '../install-recovery';
import { buildDockerArgs, type SandboxConfig } from '../sandbox-docker';
import { toUserPoolClientConfig } from '../runtime-boot';
import { MCP_RUNNER_CACHE_REPAIR } from '../../../config/mcp-runner-cache';
import { MCP_INSTALL_RECOVERY } from '../../../config/mcp-install-recovery';

const cfg: SandboxConfig = {
    enabled: true, dockerPath: '/usr/bin/docker', image: 'img', cacheVolume: 'c', memory: '512m', pidsLimit: 256,
    cpus: '1.0', user: '1000:1000', readonly: true, ownerPid: 4321, userEgress: true,
};
const config = () => cfg;
const valuesOf = (args: string[], flag: string): string[] => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));

describe('ranOutOfMemory', () => {
    it('이 프로세스가 띄운 그 서버의 컨테이너에, 시작한 뒤 남은 oom 기록만 묻는다', async () => {
        const dockerExec = jest.fn().mockResolvedValue('oom\n');
        const before = Date.now();
        await expect(ranOutOfMemory('../x', before, { config, dockerExec })).resolves.toBe(true);
        const [docker, args, timeout] = dockerExec.mock.calls[0] as [string, string[], number];
        expect([docker, args[0], timeout]).toEqual(['/usr/bin/docker', 'events', MCP_INSTALL_RECOVERY.EVENTS_TIMEOUT_MS]);
        expect(valuesOf(args, '--filter')).toEqual(['event=oom', 'label=openmake.serverId=.._x', 'label=openmake.pid=4321']);
        // `{{.ID}}` 는 docker 판에 따라 없는 필드라 명령이 실패한다(29 실측)
        expect(valuesOf(args, '--format')).toEqual(['{{.Action}}']);
        // 컨테이너에 실제로 붙이는 라벨과 같아야 찾는다
        const labels = valuesOf(buildDockerArgs({ command: 'npx', args: ['-y', 'a'], serverId: '../x', network: 'none' }, cfg), '--label');
        for (const f of valuesOf(args, '--filter').slice(1)) expect(labels).toContain(f.replace(/^label=/, ''));
        // 도커가 VM 안에서 돌면 시계가 조금 다르다 — 양쪽에 여유를 둔다. 끝이 없으면 명령이 끝나지 않는다
        const [since, until] = [Number(valuesOf(args, '--since')[0]) * 1000, Number(valuesOf(args, '--until')[0]) * 1000];
        expect(before - since).toBe(MCP_INSTALL_RECOVERY.CLOCK_MARGIN_MS);
        expect(until).toBeGreaterThanOrEqual(before + MCP_INSTALL_RECOVERY.CLOCK_MARGIN_MS);
        expect(until).toBeLessThan(before + MCP_INSTALL_RECOVERY.CLOCK_MARGIN_MS + 5000);
    });

    it('기록이 없거나, 묻지 못하거나, 격리를 쓰지 않으면 아니다', async () => {
        await expect(ranOutOfMemory('s', 0, { config, dockerExec: jest.fn().mockResolvedValue('\n') })).resolves.toBe(false);
        await expect(ranOutOfMemory('s', 0, { config, dockerExec: jest.fn().mockRejectedValue(new Error('no daemon')) })).resolves.toBe(false);
        const dockerExec = jest.fn();
        for (const off of [{ enabled: false }, { dockerPath: null }]) {
            await expect(ranOutOfMemory('s', 0, { config: () => ({ ...cfg, ...off }), dockerExec })).resolves.toBe(false);
        }
        expect(dockerExec).not.toHaveBeenCalled();
    });
});

describe('clearUnfinishedInstalls', () => {
    it('네트워크·권한 없는 일회용 컨테이너에 그 서버의 캐시 볼륨만 붙인다', async () => {
        const dockerExec = jest.fn().mockResolvedValue('');
        await clearUnfinishedInstalls('srv-1', { config, dockerExec });
        const [, args, timeout] = dockerExec.mock.calls[0] as [string, string[], number];
        expect(timeout).toBe(MCP_RUNNER_CACHE_REPAIR.TIMEOUT_MS);
        expect(args.slice(0, 8)).toEqual(['run', '--rm', '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges']);
        expect(valuesOf(args, '-v')).toEqual(['c-srv-1:/home/node/.cache']);
        expect(args).toContain('--read-only');
        expect(args.slice(args.indexOf('--entrypoint'))).toEqual(['--entrypoint', 'sh', 'img', '-c', UNFINISHED_NPX_CLEANUP_SCRIPT, 'sh', '/home/node/.cache/npm/_npx']);
    });

    it('package.json 이 없는 설치만 지운다 — 끝난 설치와 링크가 가리키는 곳은 그대로다', () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'npx-clean-')));
        try {
            const npx = path.join(root, '_npx');
            for (const d of ['done', 'half', 'half two']) fs.mkdirSync(path.join(npx, d, 'node_modules'), { recursive: true });
            fs.writeFileSync(path.join(npx, 'done/package.json'), '{}');
            fs.mkdirSync(path.join(root, 'outside'));
            fs.writeFileSync(path.join(root, 'outside/keep'), 'x');
            fs.symlinkSync(path.join(root, 'outside'), path.join(npx, 'link'));
            const clean = (dir: string): void => { execFileSync('sh', ['-c', UNFINISHED_NPX_CLEANUP_SCRIPT, 'sh', dir]); };
            clean(npx);
            expect(fs.readdirSync(npx)).toEqual(['done']);
            expect(fs.readFileSync(path.join(root, 'outside/keep'), 'utf8')).toBe('x');
            // 비었거나 없는 폴더에서도 끝난다
            fs.rmSync(path.join(npx, 'done'), { recursive: true });
            clean(npx);
            clean(path.join(root, 'none'));
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('설치를 마칠 때의 메모리 상한', () => {
    const limits = (args: string[], installing?: boolean, memory = '512m'): string[] => {
        const a = buildDockerArgs({ command: 'npx', args, serverId: 's', network: 'none', installing }, { ...cfg, memory });
        return ['--memory', '--memory-swap', '--pids-limit'].map((k) => a[a.indexOf(k) + 1]);
    };

    it('installing 일 때만 2g — 평소 상한은 그대로고 swap 은 계속 막는다', () => {
        expect(limits(['-y', 'ruflo'])).toEqual(['512m', '512m', '256']);
        expect(limits(['-y', 'ruflo'], true)).toEqual(['2g', '2g', '256']);
        expect(limits(['-y', 'agentic-flow@3.5.5'], true)).toEqual(['2g', '2g', '256']);
        expect(limits(['-y', 'chrome-devtools-mcp'], true)).toEqual(['2g', '2g', '512']);
    });

    it('평소 상한이 더 크거나 없으면 그 값을 쓰고, env 로 바꾼다', () => {
        for (const bigger of ['3g', '0']) expect(limits(['-y', 'ruflo'], true, bigger)).toEqual([bigger, bigger, '256']);
        try {
            process.env.MCP_SANDBOX_INSTALL_MEMORY = '3g';
            expect(limits(['-y', 'ruflo'], true)[0]).toBe('3g');
            process.env.MCP_SANDBOX_INSTALL_MEMORY = 'lots';
            expect(limits(['-y', 'ruflo'], true)[0]).toBe('2g');
        } finally {
            delete process.env.MCP_SANDBOX_INSTALL_MEMORY;
        }
    });

    it('감독기의 설정이 클라이언트 설정까지 간다', () => {
        const base = { id: 's', user_id: 'u', name: 'n', transport_type: 'stdio' as const, command: 'npx', args: [] };
        expect(toUserPoolClientConfig({ ...base, installing: true }).installing).toBe(true);
        expect(toUserPoolClientConfig(base).installing).toBeUndefined();
    });
});
