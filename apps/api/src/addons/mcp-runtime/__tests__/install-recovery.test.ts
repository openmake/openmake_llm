/**
 * 깨진 npx 캐시를 치운 뒤 설치하며 띄우는 컨테이너 — 누구의 상한을 올리고, 무엇이 평소와 다른가.
 */
import { raisesInstallMemory } from '../install-recovery';
import { buildDockerArgs, type SandboxConfig } from '../sandbox-docker';
import { toUserPoolClientConfig } from '../runtime-boot';

const cfg: SandboxConfig = {
    enabled: true, dockerPath: '/usr/bin/docker', image: 'img', cacheVolume: 'c', memory: '512m', pidsLimit: 256,
    cpus: '1.0', user: '1000:1000', readonly: true, ownerPid: 4321, userEgress: true,
};

const valuesOf = (args: string[], flag: string): string[] => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));

describe('raisesInstallMemory', () => {
    const raises = (memory: string, command: string | null = 'npx', over: Partial<SandboxConfig> = {}): boolean =>
        raisesInstallMemory({ command, args: ['-y', 'agentdb@3.10.1'] }, { ...cfg, memory, ...over });

    it('격리해 띄우는 npx 서버이고 상한이 실제로 커질 때만이다', () => {
        expect(raises('512m')).toBe(true);
        for (const memory of ['2g', '2048m', '3g', '0']) expect(raises(memory)).toBe(false);
        for (const command of ['uvx', 'node', 'sh', null]) expect(raises('512m', command)).toBe(false);
        expect(raises('512m', 'npx', { enabled: false })).toBe(false);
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

    it('설치용은 메모리 상한만 다르다 — 네트워크·권한·사용자·볼륨·환경은 평소와 같다', () => {
        const input = { command: 'npx', args: ['-y', 'ruflo'], env: { A: 'b' }, serverId: 's', network: 'none' as const, startId: 'x' };
        const plain = buildDockerArgs(input, cfg);
        const installing = buildDockerArgs({ ...input, installing: true }, cfg);
        expect(valuesOf(installing, '--label')).toContain('openmake.startId=x');
        expect(installing.map((a) => (a === '2g' ? '512m' : a))).toEqual(plain);
    });

    it('감독기의 설정이 클라이언트 설정까지 간다', () => {
        const base = { id: 's', user_id: 'u', name: 'n', transport_type: 'stdio' as const, command: 'npx', args: [] };
        expect(toUserPoolClientConfig({ ...base, installing: true, startId: 'x' })).toMatchObject({ installing: true, startId: 'x' });
        expect(toUserPoolClientConfig(base).installing).toBeUndefined();
    });
});
