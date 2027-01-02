/**
 * W3 S2 — 운영(NODE_ENV=production)에서 MCP 샌드박스 기본 ON.
 * E1 — 사용자 MCP 서버는 환경과 무관하게 비격리 spawn 거부. E9 — 사용자 서버엔 host-gateway 미부여.
 */
import { releaseClock } from '../release-clock';
import { buildSandboxedCommand, defaultSandboxConfig, MCP_SANDBOX_EGRESS_REQUIRED_MESSAGE, MCP_SANDBOX_REQUIRED_MESSAGE, type SandboxConfig } from '../sandbox-docker';
import { MCPLifecycleSupervisor } from '../lifecycle-supervisor';
import { UserMCPPool } from '../user-pool';
import { recordSecurityAudit } from '../../../runtime-ports/audit-port';

jest.mock('../../../runtime-ports/audit-port', () => ({ recordSecurityAudit: jest.fn().mockResolvedValue(undefined) }));

const cfg = (over: Partial<SandboxConfig> = {}): SandboxConfig => ({
    enabled: true,
    dockerPath: '/usr/local/bin/docker',
    image: 'openmake-mcp-runtime:latest',
    cacheVolume: 'openmake-mcp-cache',
    memory: '512m',
    pidsLimit: 256,
    cpus: '1.0',
    user: '1000:1000',
    readonly: false,
    ownerPid: 12345,
    userEgress: true,
    egress: { network: 'omk-egress-internal', proxyUrl: 'http://omk-egress-proxy:8888' },
    ...over,
});

const input = { command: 'npx', args: ['-y', 'pkg'], serverId: 's1' };

describe('MCP 샌드박스 운영 기본값·사용자 서버 격리 (S2)', () => {
    const savedNodeEnv = process.env.NODE_ENV;
    const savedEnabled = process.env.MCP_SANDBOX_ENABLED;
    afterEach(() => {
        process.env.NODE_ENV = savedNodeEnv;
        if (savedEnabled === undefined) delete process.env.MCP_SANDBOX_ENABLED;
        else process.env.MCP_SANDBOX_ENABLED = savedEnabled;
    });

    it('(a) production·샌드박스 꺼짐·사용자 서버 → MCP_SANDBOX_REQUIRED 로 거부', () => {
        process.env.NODE_ENV = 'production';
        let err: unknown;
        try { buildSandboxedCommand({ ...input, ownerScope: 'user' }, cfg({ enabled: false })); } catch (e) { err = e; }
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toBe(MCP_SANDBOX_REQUIRED_MESSAGE);
        expect((err as { code?: string }).code).toBe('MCP_SANDBOX_REQUIRED');
        // docker 부재도 같은 거부
        expect(() => buildSandboxedCommand({ ...input, ownerScope: 'user' }, cfg({ dockerPath: null })))
            .toThrow(MCP_SANDBOX_REQUIRED_MESSAGE);
    });

    it('(b) production·샌드박스 꺼짐·관리자 전역 서버 → 비격리 원본 그대로', () => {
        process.env.NODE_ENV = 'production';
        const r = buildSandboxedCommand({ ...input, ownerScope: 'global' }, cfg({ enabled: false }));
        expect(r).toEqual({ command: 'npx', args: ['-y', 'pkg'], sandboxed: false });
    });

    it('(c) production 사용자 서버는 network=host opt-out 을 무시하고 격리한다', () => {
        process.env.NODE_ENV = 'production';
        const r = buildSandboxedCommand({ ...input, network: 'host', ownerScope: 'user' }, cfg());
        expect(r.sandboxed).toBe(true);
        expect(r.command).toBe('/usr/local/bin/docker');
        // host opt-out 은 egress 프록시 경유로 격리(호스트 네트워크를 주지 않는다)
        expect(r.args.join(' ')).toContain('--network omk-egress-internal');
        // 전역 서버의 host opt-out 은 종전대로 비격리
        expect(buildSandboxedCommand({ ...input, network: 'host', ownerScope: 'global' }, cfg()).sandboxed).toBe(false);
    });

    it('(d) test 환경에서도 샌드박스 꺼짐·사용자 서버 → MCP_SANDBOX_REQUIRED 로 거부 (E1 — 환경 무관)', () => {
        process.env.NODE_ENV = 'test';
        let err: unknown;
        try { buildSandboxedCommand({ ...input, ownerScope: 'user' }, cfg({ enabled: false })); } catch (e) { err = e; }
        expect((err as { code?: string }).code).toBe('MCP_SANDBOX_REQUIRED');
        expect((err as Error).message).toBe(MCP_SANDBOX_REQUIRED_MESSAGE);
        expect(() => buildSandboxedCommand({ ...input, ownerScope: 'user' }, cfg({ dockerPath: null })))
            .toThrow(MCP_SANDBOX_REQUIRED_MESSAGE);
        // network=host opt-out 도 사용자 서버에는 적용되지 않는다
        const r = buildSandboxedCommand({ ...input, network: 'host', ownerScope: 'user' }, cfg());
        expect(r.sandboxed).toBe(true);
        expect(r.args.join(' ')).toContain('--network omk-egress-internal');
    });

    it('(d1) userEgress:false 면 사용자 서버도 종전 bridge 로 격리한다', () => {
        const r = buildSandboxedCommand({ ...input, network: 'host', ownerScope: 'user' }, cfg({ userEgress: false, egress: undefined }));
        expect(r.sandboxed).toBe(true);
        expect(r.args.join(' ')).toContain('--network bridge');
    });

    it('(d2) test 환경·샌드박스 꺼짐·관리자 전역 서버 → 종전대로 비격리', () => {
        process.env.NODE_ENV = 'test';
        const r = buildSandboxedCommand({ ...input, ownerScope: 'global' }, cfg({ enabled: false }));
        expect(r).toEqual({ command: 'npx', args: ['-y', 'pkg'], sandboxed: false });
        expect(buildSandboxedCommand({ ...input, network: 'host', ownerScope: 'global' }, cfg()).sandboxed).toBe(false);
    });

    it('(d3) loopback 인자: 사용자 서버엔 --add-host 를 주지 않고, 전역 서버엔 준다 (E9)', () => {
        const loop = { command: 'npx', args: ['http://localhost:1'], serverId: 's1' };
        const user = buildSandboxedCommand({ ...loop, ownerScope: 'user' }, cfg());
        expect(user.args).not.toContain('--add-host');
        const global = buildSandboxedCommand({ ...loop, ownerScope: 'global' }, cfg());
        expect(global.args.join(' ')).toContain('--add-host host.docker.internal:host-gateway');
    });

    it('(d4) 사용자 서버는 loopback 을 host.docker.internal 로 치환하지 않는다(command·args·env), 전역 서버는 치환 (E3)', () => {
        const loop = {
            command: 'http://localhost:52418/bin', args: ['--url', 'http://localhost:52418'],
            env: { API_URL: 'http://127.0.0.1:52418' }, serverId: 's1',
        };
        const user = buildSandboxedCommand({ ...loop, ownerScope: 'user' }, cfg());
        expect(user.args).toContain('http://localhost:52418');
        expect(user.args).toContain('http://localhost:52418/bin');
        expect(user.env).toEqual({ API_URL: 'http://127.0.0.1:52418' });
        expect(user.args.join(' ')).not.toContain('host.docker.internal');
        const global = buildSandboxedCommand({ ...loop, ownerScope: 'global' }, cfg());
        expect(global.args).toContain('http://host.docker.internal:52418');
        expect(global.args).toContain('http://host.docker.internal:52418/bin');
        expect(global.env).toEqual({ API_URL: 'http://host.docker.internal:52418' });
    });

    it('(e) production 에서 MCP_SANDBOX_ENABLED 미설정 → 켜짐, false 명시 → 꺼짐 (test 미설정은 종전 꺼짐)', () => {
        process.env.NODE_ENV = 'production';
        delete process.env.MCP_SANDBOX_ENABLED;
        expect(defaultSandboxConfig().enabled).toBe(true);
        process.env.MCP_SANDBOX_ENABLED = 'false';
        expect(defaultSandboxConfig().enabled).toBe(false);
        process.env.NODE_ENV = 'test';
        delete process.env.MCP_SANDBOX_ENABLED;
        expect(defaultSandboxConfig().enabled).toBe(false);
        // NODE_ENV 를 빠뜨렸거나 다른 이름을 쓴 서버는 운영과 같다
        process.env.NODE_ENV = 'staging';
        expect(defaultSandboxConfig().enabled).toBe(true);
        delete process.env.NODE_ENV;
        expect(defaultSandboxConfig().enabled).toBe(true);
    });

    it('(f) 사용자 서버 spawn 이 MCP_SANDBOX_REQUIRED 로 거부되면 mcp_server.spawn_refused 감사 1건', async () => {
        const repo = {
            getServerById: jest.fn().mockResolvedValue({
                id: 's-9', user_id: 'u-1', name: 's', transport_type: 'stdio', command: 'echo', args: [], enabled: true,
            }),
            decryptEnvForSpawn: jest.fn().mockResolvedValue({}),
            recordInstanceTransition: jest.fn().mockResolvedValue(undefined),
        };
        const refused = Object.assign(new Error(MCP_SANDBOX_REQUIRED_MESSAGE), { code: 'MCP_SANDBOX_REQUIRED' });
        const factory = jest.fn().mockReturnValue({ connect: jest.fn().mockRejectedValue(refused), on: jest.fn() });
        const sv = new MCPLifecycleSupervisor({ userPool: new UserMCPPool(), repo: repo as never, clientFactory: factory as never });
        await expect(sv.spawnUserServer('u-1', 's-9', releaseClock.now())).rejects.toMatchObject({ code: 'MCP_CONNECT_FAILED', cause: refused });
        expect(recordSecurityAudit).toHaveBeenCalledTimes(1);
        expect(recordSecurityAudit).toHaveBeenCalledWith({
            action: 'mcp_server.spawn_refused', userId: 'u-1', resourceType: 'mcp_server', resourceId: 's-9',
            details: { reason: 'sandbox_required' },
        });
    });

    it('(g) 사용자 서버 spawn 이 MCP_SANDBOX_EGRESS_REQUIRED 로 거부되면 spawn_refused 감사(reason egress_proxy_required) 1건', async () => {
        (recordSecurityAudit as jest.Mock).mockClear();
        const repo = {
            getServerById: jest.fn().mockResolvedValue({
                id: 's-9', user_id: 'u-1', name: 's', transport_type: 'stdio', command: 'echo', args: [], enabled: true,
            }),
            decryptEnvForSpawn: jest.fn().mockResolvedValue({}),
            recordInstanceTransition: jest.fn().mockResolvedValue(undefined),
        };
        const refused = Object.assign(new Error(MCP_SANDBOX_EGRESS_REQUIRED_MESSAGE), { code: 'MCP_SANDBOX_EGRESS_REQUIRED' });
        const factory = jest.fn().mockReturnValue({ connect: jest.fn().mockRejectedValue(refused), on: jest.fn() });
        const sv = new MCPLifecycleSupervisor({ userPool: new UserMCPPool(), repo: repo as never, clientFactory: factory as never });
        await expect(sv.spawnUserServer('u-1', 's-9', releaseClock.now())).rejects.toMatchObject({ code: 'MCP_CONNECT_FAILED', cause: refused });
        expect(recordSecurityAudit).toHaveBeenCalledTimes(1);
        expect(recordSecurityAudit).toHaveBeenCalledWith({
            action: 'mcp_server.spawn_refused', userId: 'u-1', resourceType: 'mcp_server', resourceId: 's-9',
            details: { reason: 'egress_proxy_required' },
        });
    });
});
