/**
 * 설치하다 메모리 상한에 걸려 죽은 서버 — docker 의 기록으로 알아보고, 끊긴 것이 확인된 npx 설치 하나만 치운다.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { clearInterruptedInstall, installTarget, INTERRUPTED_INSTALL_SCRIPT, npxInstallEntry, ranOutOfMemory } from '../install-recovery';
import { buildDockerArgs, type SandboxConfig } from '../sandbox-docker';
import { toUserPoolClientConfig } from '../runtime-boot';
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

describe('npxInstallEntry', () => {
    it('npx 가 만드는 폴더 이름과 같다 (npm 11.21.3 실측)', () => {
        expect(npxInstallEntry('npx', ['-y', 'cowsay@1.6.0'])).toBe('e3e1d528ee105f80');
        expect(npxInstallEntry('npx', ['-y', 'agentdb@3.10.1', 'mcp', 'start'])).toBe('6a39ee5cfaebd648');
        expect(npxInstallEntry('npx', ['--yes', '--package=agentdb@3.10.1', '-c', 'agentdb mcp'])).toBe('6a39ee5cfaebd648');
    });

    it('패키지가 여럿이면 차례와 상관없이 같다', () => {
        const entry = npxInstallEntry('npx', ['-p', 'b', '--package', '@s/a@^1.0.0', 'run']);
        expect(entry).toMatch(/^[0-9a-f]{16}$/);
        expect(npxInstallEntry('npx', ['-p', '@s/a@^1.0.0', '-p', 'b', 'run'])).toBe(entry);
    });

    it.each([
        ['uvx', ['mcp-server-fetch']], ['node', ['a.js']], ['sh', ['-c', 'npx -y a']], ['npx', []], ['npx', ['-y', './local']], ['npx', ['-y', '/abs']],
        ['npx', ['-y', 'file:x']], ['npx', ['-y', 'https://h.example/a.tgz']], ['npx', ['-y', 'user/repo']], ['npx', ['-p', 'a', '-p', '.', 'run']],
    ])('%s %j 은 정하지 않는다', (command, args) => {
        expect(npxInstallEntry(command, args)).toBeUndefined();
    });
});

describe('installTarget', () => {
    const target = (memory: string, args = ['-y', 'agentdb@3.10.1']): string | undefined => installTarget({ command: 'npx', args }, { config: () => ({ ...cfg, memory }) });

    it('상한이 올라갈 때만 대상이다 — 이미 같거나 크거나 없으면 아니다', () => {
        expect(target('512m')).toBe('6a39ee5cfaebd648');
        for (const memory of ['2g', '2048m', '3g', '0']) expect(target(memory)).toBeUndefined();
        expect(installTarget({ command: 'uvx', args: ['a'] }, { config })).toBeUndefined();
        expect(installTarget({ command: null, args: null }, { config })).toBeUndefined();
    });
});

describe('INTERRUPTED_INSTALL_SCRIPT', () => {
    let root: string;
    beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'npx-clean-'))); });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
    const at = (...p: string[]): string => path.join(root, ...p);
    const run = (dir: string, entry: string, lock = ''): string => execFileSync('sh', ['-c', INTERRUPTED_INSTALL_SCRIPT, 'sh', at(dir), entry, lock], { encoding: 'utf8' }).trim();

    it('잠금이 남은 폴더 하나만 지운다', () => {
        for (const d of ['_npx/aa/concurrency.lock', '_npx/aa/node_modules/x', '_npx/bb/concurrency.lock', '_npx/cc/node_modules', '_npx/.cleared-aa/old']) fs.mkdirSync(at(d), { recursive: true });
        fs.writeFileSync(at('_npx/file'), '');
        const lock = run('_npx', 'aa');
        expect(lock).toMatch(/^\d+ \d+$/);
        expect(fs.existsSync(at('_npx/aa'))).toBe(true);
        expect(run('_npx', 'aa', lock)).toBe('cleared');
        expect(fs.readdirSync(at('_npx')).sort()).toEqual(['bb', 'cc', 'file']);
    });

    it('끝난 설치(잠금 없음)나 없는 폴더는 그대로다', () => {
        fs.mkdirSync(at('_npx/aa/node_modules'), { recursive: true });
        for (const entry of ['aa', 'bb']) expect([run('_npx', entry), run('_npx', entry, '1 1')]).toEqual(['', '']);
        expect(run('none', 'aa')).toBe('');
        expect(fs.readdirSync(at('_npx/aa'))).toEqual(['node_modules']);
    });

    it('잠금이 그사이 바뀌었으면(다른 npx 가 잡았으면) 지우지 않는다', () => {
        fs.mkdirSync(at('_npx/aa/concurrency.lock'), { recursive: true });
        fs.utimesSync(at('_npx/aa/concurrency.lock'), 1000, 1000);
        const lock = run('_npx', 'aa');
        fs.utimesSync(at('_npx/aa/concurrency.lock'), 1001, 1001);
        expect(run('_npx', 'aa', lock)).toBe('');
        expect(fs.existsSync(at('_npx/aa/concurrency.lock'))).toBe(true);
    });

    it('설치 폴더·그 위의 폴더·잠금이 링크면 아무것도 하지 않는다', () => {
        for (const d of ['out/aa/concurrency.lock', 'out/_npx/aa/concurrency.lock', '_npx/bb']) fs.mkdirSync(at(d), { recursive: true });
        fs.symlinkSync(at('out'), at('link'));
        fs.symlinkSync(at('out/aa'), at('_npx/aa'));
        fs.symlinkSync(at('out/aa/concurrency.lock'), at('_npx/bb/concurrency.lock'));
        for (const [dir, entry] of [['link', 'aa'], ['link/_npx', 'aa'], ['_npx', 'aa'], ['_npx', 'bb']]) expect(run(dir, entry)).toBe('');
        expect([fs.existsSync(at('out/aa/concurrency.lock')), fs.existsSync(at('out/_npx/aa/concurrency.lock'))]).toEqual([true, true]);
    });
});

describe('clearInterruptedInstall', () => {
    /** 정리 컨테이너의 답(잠금 보기 → 지우기)과 볼륨을 쓰는 컨테이너를 정한다 */
    function docker(over: { lock?: string; users?: string; cleared?: string; fail?: 'inspect' | 'users' | 'clear'; stuck?: boolean } = {}) {
        const log: string[] = [];
        const dockerExec = jest.fn(async (_d: string, args: string[]): Promise<string> => {
            const step = args[0] === 'run' ? (args[args.length - 1] === '' ? 'inspect' : 'clear') : valuesOf(args, '--filter').some((f) => f.startsWith('volume=')) ? 'users' : args[0];
            log.push(step);
            if (step === over.fail) throw new Error(`${step} failed`);
            if (step === 'inspect') return `${over.lock ?? '7 100'}\n`;
            if (step === 'users') return `${over.users ?? ''}\n`;
            if (step === 'clear') return `${over.cleared ?? 'cleared'}\n`;
            return step === 'ps' && over.stuck ? 'cc\n' : '';
        });
        return { log, dockerExec, clear: (stopped = () => false) => clearInterruptedInstall('srv-1', 'abc', stopped, { config, dockerExec, sleep: async () => undefined }) };
    }

    it('잠금을 보고, 볼륨을 쓰는 컨테이너가 없음을 본 뒤, 그 잠금일 때만 지운다 — 정리 컨테이너마다 없어진 것을 확인한다', async () => {
        const t = docker();
        await expect(t.clear()).resolves.toBe(true);
        expect(t.log).toEqual(['inspect', 'ps', 'users', 'clear', 'ps']);
        const runs = t.dockerExec.mock.calls.map(([, args]) => args).filter((a) => a[0] === 'run');
        expect(runs.map((a) => a.slice(-4))).toEqual(['', '7 100'].map((lock) => ['sh', '/home/node/.cache/npm/_npx', 'abc', lock]));
        for (const a of runs) {
            expect(a.slice(0, 8)).toEqual(['run', '--rm', '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges']);
            expect([a.includes('--read-only'), valuesOf(a, '-v')]).toEqual([true, ['c-srv-1:/home/node/.cache']]);
            expect(valuesOf(a, '--label')).toContain('openmake.installing=true');
        }
        // 이 프로세스의 것만이 아니라 그 볼륨을 쓰는 모든 컨테이너를 본다
        expect(t.dockerExec.mock.calls[2][1]).toEqual(['ps', '-aq', '--filter', 'volume=c-srv-1']);
    });

    it('끊긴 설치가 아니면 지우지 않는다', async () => {
        const t = docker({ lock: '' });
        await expect(t.clear()).resolves.toBe(false);
        expect(t.log).toEqual(['inspect', 'ps']);
    });

    it('같은 볼륨을 쓰는 컨테이너가 있거나, 멈췄거나, 잠금이 바뀌었으면 지우지 않는다', async () => {
        const used = docker({ users: 'dd' });
        await expect(used.clear()).resolves.toBe(false);
        const stopped = docker();
        await expect(stopped.clear(() => true)).resolves.toBe(false);
        for (const t of [used, stopped]) expect(t.log).toEqual(['inspect', 'ps', 'users']);
        await expect(docker({ cleared: '' }).clear()).resolves.toBe(false);
    });

    it.each(['inspect', 'users', 'clear'] as const)('%s 가 실패하면 알 수 없으므로 던진다', async (fail) => {
        await expect(docker({ fail }).clear()).rejects.toThrow(`${fail} failed`);
    });

    it('정리 컨테이너가 사라지지 않으면 던진다', async () => {
        await expect(docker({ stuck: true }).clear()).rejects.toThrow(/사라지지 않는다/);
    });

    it('격리를 쓰지 않으면 하지 않는다', async () => {
        const dockerExec = jest.fn();
        await expect(clearInterruptedInstall('s', 'abc', () => false, { config: () => ({ ...cfg, enabled: false }), dockerExec })).resolves.toBe(false);
        expect(dockerExec).not.toHaveBeenCalled();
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

    it('설치용은 메모리 상한과 라벨만 다르다 — 네트워크·권한·사용자·볼륨·환경은 평소와 같다', () => {
        const input = { command: 'npx', args: ['-y', 'ruflo'], env: { A: 'b' }, serverId: 's', network: 'none' as const, startId: 'x' };
        const plain = buildDockerArgs(input, cfg);
        const installing = buildDockerArgs({ ...input, installing: true }, cfg);
        const label = installing.indexOf('openmake.installing=true');
        expect(installing[label - 1]).toBe('--label');
        installing.splice(label - 1, 2);
        expect(installing.map((a) => (a === '2g' ? '512m' : a))).toEqual(plain);
    });

    it('감독기의 설정이 클라이언트 설정까지 간다', () => {
        const base = { id: 's', user_id: 'u', name: 'n', transport_type: 'stdio' as const, command: 'npx', args: [] };
        expect(toUserPoolClientConfig({ ...base, installing: true, startId: 'x' })).toMatchObject({ installing: true, startId: 'x' });
        expect(toUserPoolClientConfig(base).installing).toBeUndefined();
    });
});
