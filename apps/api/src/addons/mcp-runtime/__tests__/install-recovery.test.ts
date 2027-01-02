/**
 * 설치하다 메모리 상한에 걸려 죽은 서버 — docker 의 oom 기록으로 알아보고, 끝나지 않은 npx 설치만 치운다.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { clearUnfinishedInstalls, ranOutOfMemory, removeContainers, UNFINISHED_NPX_CLEANUP_SCRIPT } from '../install-recovery';
import { buildDockerArgs, MCP_SANDBOX_INSTALLING_LABEL as INSTALLING, sandboxStartLabel, type SandboxConfig } from '../sandbox-docker';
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
    it('이번 시작이 띄운 컨테이너에, 시작한 뒤 남은 기록만 묻는다', async () => {
        const dockerExec = jest.fn().mockResolvedValue('aa oom <no value>\naa die 137\n');
        const before = Date.now();
        await expect(ranOutOfMemory('start-1', before, { config, dockerExec })).resolves.toBe(true);
        const [docker, args, timeout] = dockerExec.mock.calls[0] as [string, string[], number];
        expect([docker, args[0], timeout]).toEqual(['/usr/bin/docker', 'events', MCP_INSTALL_RECOVERY.DOCKER_TIMEOUT_MS]);
        expect(valuesOf(args, '--filter')).toEqual(['event=oom', 'event=die', 'event=kill', 'label=openmake.startId=start-1']);
        // `{{.ID}}` 는 docker 판에 따라 없는 필드라 명령이 실패한다(29 실측)
        expect(valuesOf(args, '--format')).toEqual(['{{.Actor.ID}} {{.Action}} {{.Actor.Attributes.exitCode}}']);
        // 컨테이너에 실제로 붙이는 라벨과 같아야 찾는다
        const labels = valuesOf(buildDockerArgs({ command: 'npx', args: ['-y', 'a'], serverId: 's', network: 'none', startId: 'start-1' }, cfg), '--label');
        for (const f of valuesOf(args, '--filter').filter((v) => v.startsWith('label='))) expect(labels).toContain(f.replace(/^label=/, ''));
        // 도커가 VM 안에서 돌면 시계가 조금 다르다 — 양쪽에 여유를 둔다. 끝이 없으면 명령이 끝나지 않는다
        const [since, until] = [Number(valuesOf(args, '--since')[0]) * 1000, Number(valuesOf(args, '--until')[0]) * 1000];
        expect(before - since).toBe(MCP_INSTALL_RECOVERY.CLOCK_MARGIN_MS);
        expect(until).toBeGreaterThanOrEqual(before + MCP_INSTALL_RECOVERY.CLOCK_MARGIN_MS);
        expect(until).toBeLessThan(before + MCP_INSTALL_RECOVERY.CLOCK_MARGIN_MS + 5000);
    });

    it.each([
        ['살아 있는 컨테이너의 자식만 죽었다', 'aa oom <no value>\n', true],
        ['docker 가 oom 기록을 빠뜨렸다 — 아무도 죽이지 않았는데 137 로 끝났다', 'aa die 137\n', true],
        ['다른 이유로 끝났다', 'aa die 1\n', false],
        ['밖에서 죽였다', 'aa kill <no value>\naa die 137\n', false],
        ['밖에서 죽인 것은 다른 컨테이너다', 'bb kill <no value>\naa die 137\nbb die 143\n', true],
    ])('%s', async (_name, events, expected) => {
        await expect(ranOutOfMemory('s', 0, { config, dockerExec: jest.fn().mockResolvedValue(events) })).resolves.toBe(expected);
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
            // 그 폴더나 위의 폴더가 링크면 가리키는 곳을 건드리지 않는다
            fs.mkdirSync(path.join(root, 'outside/_npx/theirs'), { recursive: true });
            fs.mkdirSync(path.join(root, 'outside/mine'));
            fs.symlinkSync(path.join(root, 'outside'), path.join(root, 'npx-link'));
            clean(path.join(root, 'npx-link'));
            clean(path.join(root, 'npx-link/_npx'));
            expect(fs.readdirSync(path.join(root, 'outside')).sort()).toEqual(['_npx', 'keep', 'mine']);
            expect(fs.readdirSync(path.join(root, 'outside/_npx'))).toEqual(['theirs']);
            // 비었거나 없는 폴더에서도 끝난다
            fs.rmSync(path.join(npx, 'done'), { recursive: true });
            clean(npx);
            clean(path.join(root, 'none'));
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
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

    const LIST = ['ps', '-aq', '--filter', 'label=openmake.installing=true', '--filter', 'label=openmake.pid=4321'];

    it('이 프로세스가 설치하려고 띄운 컨테이너만 찾아 없애고, 없어진 것을 확인한다', async () => {
        const dockerExec = jest.fn().mockResolvedValueOnce('aa\nbb\n').mockResolvedValueOnce('').mockResolvedValueOnce('\n');
        await removeContainers(INSTALLING, { config, dockerExec });
        expect(dockerExec.mock.calls.map((c) => c[1])).toEqual([LIST, ['rm', '-f', 'aa', 'bb'], LIST]);
        // 설치할 때만 붙는 라벨이다 — 평소 컨테이너는 걸리지 않는다
        const labels = (installing?: boolean) => valuesOf(buildDockerArgs({ command: 'npx', args: ['-y', 'a'], serverId: 's', network: 'none', installing }, cfg), '--label');
        for (const l of LIST.filter((a) => a.startsWith('label='))) expect(labels(true)).toContain(l.replace(/^label=/, ''));
        expect(labels().join()).not.toContain('installing');
    });

    it('이미 사라지는 중이라 지우기가 실패해도 없어졌으면 된다', async () => {
        const dockerExec = jest.fn().mockResolvedValueOnce('aa\n').mockRejectedValueOnce(new Error('removal already in progress')).mockResolvedValueOnce('');
        await expect(removeContainers(INSTALLING, { config, dockerExec })).resolves.toBeUndefined();
    });

    it('끝내 남아 있거나 확인하지 못하면 던진다 — 다음 설치와 겹치지 않게', async () => {
        const sleep = jest.fn().mockResolvedValue(undefined);
        const stuck = jest.fn(async (_d: string, args: string[]) => (args[0] === 'ps' ? 'aa\n' : ''));
        await expect(removeContainers(INSTALLING, { config, dockerExec: stuck, sleep })).rejects.toThrow(/aa/);
        await expect(removeContainers(INSTALLING, { config, dockerExec: jest.fn().mockRejectedValue(new Error('no daemon')), sleep })).rejects.toThrow('no daemon');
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
        expect(toUserPoolClientConfig({ ...base, installing: true, startId: 'x' })).toMatchObject({ installing: true, startId: 'x' });
        expect(toUserPoolClientConfig(base).installing).toBeUndefined();
    });
});
