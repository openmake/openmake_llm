/**
 * 계획이 MCP 서버를 막는 규칙 — 번들 권한(190), MCP 서버 정책, 원격 주소. 실제 정책 함수로 검증한다(DB·DNS 만 흉내).
 */
import type { Pool } from 'pg';
import { resetConfig } from '../../config/env';
import { validateExtensionManifest } from '../../agents/git-ingest/extension-manifest-validator';
import { UserExtensionRepository, type UserExtensionRow } from '../../data/repositories/user-extension-repository';
import { parseExtensionMcpServerPolicy } from '../../config/extension-mcp-server-policy';
import { previewExtensionSourcePolicy } from '../../services/extensions/inventory';
import { resetExtensionMcpServerPolicyState } from '../../services/extensions/mcp-server-policy';
import { resetExtensionSourcePolicyState } from '../../services/extensions/source-policy';
import { recheckPolicies } from '../policy';
import { buildInstallPlan } from '../plan';
import type { InstallSource } from '../source';
import type { InstallPlan, PlanMcpServer } from '../types';
import { latest } from './stubs';

const mockLinked = jest.fn();
jest.mock('../../addon-host/addon-data', () => ({
    getComponentStore: () => ({ listInstalled: async () => [], listActiveNamesForUser: async () => [], listLinkedConnections: (...a: unknown[]) => mockLinked(...a) }),
}));
const mockEffectivePolicy = jest.fn();
jest.mock('../../services/org/effective-policy', () => ({
    ...jest.requireActual('../../services/org/effective-policy'),
    resolveEffectivePolicyStrict: (...a: unknown[]) => mockEffectivePolicy(...a),
}));
const mockLogAudit = jest.fn(async (_e: unknown) => undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: (e: unknown) => mockLogAudit(e) }) }));
// DNS 없이 — internal.* 는 사설 주소로 풀리고 offline.* 은 찾을 수 없다고 본다
const mockValidate = jest.fn(async (raw: string) => {
    const u = new URL(raw);
    if (u.hostname.startsWith('internal.')) throw new Error('SSRF blocked: resolved to blocked IP range: 10.0.0.5');
    if (u.hostname.startsWith('offline.')) throw new Error(`getaddrinfo ENOTFOUND ${u.hostname}`);
    return u;
});
jest.mock('../../security/ssrf-guard', () => ({
    ...jest.requireActual('../../security/ssrf-guard'),
    validateOutboundUrl: (raw: string) => mockValidate(raw),
}));
const mockPreviewRows = jest.fn();
jest.mock('../../data/repositories/extension-inventory-repository', () => ({
    ...jest.requireActual('../../data/repositories/extension-inventory-repository'),
    ExtensionInventoryRepository: jest.fn().mockImplementation(() => ({ listActiveForPreview: (...a: unknown[]) => mockPreviewRows(...a) })),
}));

const KEYS = ['EXTENSION_MCP_SERVER_POLICY_ENFORCED', 'EXTENSION_MCP_SERVER_POLICY', 'EXTENSION_SOURCE_POLICY_ENFORCED', 'EXTENSION_SOURCE_POLICY'] as const;
const ORIGINAL = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
function policy(value: object | undefined): void {
    for (const k of KEYS) delete process.env[k];
    process.env.EXTENSION_SOURCE_POLICY_ENFORCED = 'false';
    process.env.EXTENSION_MCP_SERVER_POLICY_ENFORCED = value ? 'true' : 'false';
    if (value) process.env.EXTENSION_MCP_SERVER_POLICY = JSON.stringify(value);
    resetConfig();
}
let rows: UserExtensionRow[] = [];
beforeEach(() => {
    jest.clearAllMocks();
    rows = [];
    policy(undefined);
    mockEffectivePolicy.mockResolvedValue({ extensionMcpServer: undefined, extensionSource: undefined });
    jest.spyOn(UserExtensionRepository.prototype, 'listActiveForUser').mockImplementation(async () => rows);
});
afterEach(() => {
    jest.restoreAllMocks();
    for (const k of KEYS) { if (ORIGINAL[k] === undefined) delete process.env[k]; else process.env[k] = ORIGINAL[k]; }
    resetConfig();
    resetExtensionMcpServerPolicyState();
    resetExtensionSourcePolicyState();
});

const URL_ = 'https://github.com/acme/pack';
const STDIO = { command: 'npx', args: ['-y', 'some-mcp@1.0.0'] };
const REMOTE = { type: 'http', url: 'https://mcp.example.com/mcp' };

function source(servers: Record<string, unknown>, addonPermissions?: readonly string[]): InstallSource {
    const v = validateExtensionManifest(JSON.stringify({ name: 'pack', version: '1.0.0', mcpServers: servers }));
    if (!v.ok) throw new Error(v.errors.join());
    return {
        kind: 'git', address: URL_, url: URL_, commit: 'c'.repeat(40), path: '.claude-plugin/plugin.json', trackingRef: null, owner: 'acme', repo: 'pack',
        files: { entries: [], root: '', read: async (p) => { throw new Error(`FILE_NOT_FOUND: ${p}`); } },
        request: { url: URL_, ref: null, path: null, choice: null, catalogSubpath: null, pinEntrySha: false },
        manifest: v.manifest, isDeclared: () => true, servers: [], addonPermissions, addonScope: undefined, warnings: [],
    };
}
const pool = { query: async () => ({ rows: [] }) } as unknown as Pool;
const plan = (s: InstallSource): Promise<InstallPlan> => buildInstallPlan(pool, s, { userId: 'u1', packages: latest('9.9.9') });
const mcp = (p: InstallPlan, key: string) => p.components.find((c): c is PlanMcpServer => c.kind === 'mcp' && c.serverKey === key)!;
const installed = (state: string, granted: string[] | null): UserExtensionRow => ({
    id: 'ext-1', user_id: 'u1', name: 'pack', version: '0.9.0', description: '', source_url: URL_, source_ref: 'b'.repeat(40), source_path: '.claude-plugin/plugin.json',
    manifest: {}, status: 'active', permission_state: state, permissions_granted: granted, updated_at: new Date('2026-11-01T00:00:00Z'),
} as unknown as UserExtensionRow);

describe('번들 권한 — network:internet', () => {
    const NET = 'network:internet';
    /** [설명, 설치돼 있던 상태(null = 첫 설치), 번들이 요청한 권한(undefined = 매니페스트 없음), stdio 네트워크, 원격] */
    it.each<[string, { state: string; granted: string[] | null } | null, string[] | undefined, 'full' | 'none', null | 'PERMISSION_DENIED' | 'PERMISSION_REVIEW_REQUIRED']>([
        ['매니페스트 없음 · 첫 설치 — 집행하지 않는다', null, undefined, 'full', null],
        ['매니페스트 없음 · 승인 기록 없음', { state: 'legacy_unreviewed', granted: null }, undefined, 'full', null],
        ['매니페스트 없음 · 승인 [network]', { state: 'reviewed', granted: [NET] }, undefined, 'full', null],
        ['매니페스트를 뺀 업데이트 · 승인 [] — 다시 승인', { state: 'reviewed', granted: [] }, undefined, 'none', 'PERMISSION_REVIEW_REQUIRED'],
        ['[network] · 첫 설치', null, [NET], 'full', null],
        ['[network] · 승인 [network]', { state: 'reviewed', granted: [NET] }, [NET], 'full', null],
        ['[network] · 승인 [] — 늘어난 것만 막는다', { state: 'reviewed', granted: [] }, [NET], 'none', 'PERMISSION_REVIEW_REQUIRED'],
        ['[network] · 승인 기록 없음 — 쓰던 범위라 허용', { state: 'legacy_unreviewed', granted: null }, [NET], 'full', null],
        ['[] · 첫 설치 — 닫힌 채로', null, [], 'none', 'PERMISSION_DENIED'],
        ['[] · 승인 [network] — 요청이 좁으면 좁게', { state: 'reviewed', granted: [NET] }, [], 'none', 'PERMISSION_DENIED'],
        ['다른 권한은 네트워크를 열지 않는다', null, ['database:addon'], 'none', 'PERMISSION_DENIED'],
    ])('%s', async (_title, before, requested, network, remote) => {
        rows = before ? [installed(before.state, before.granted)] : [];
        const p = await plan(source({ local: STDIO, cloud: REMOTE }, requested));
        expect(mcp(p, 'local')).toMatchObject({ sandboxNetwork: network, selected: true });
        expect(mcp(p, 'local').manifestMeta.networkRestrictedByPermission).toBe(network === 'none' ? true : undefined);
        expect(mcp(p, 'cloud').blocked?.code ?? null).toBe(remote);
        expect(mcp(p, 'cloud').selected).toBe(remote === null);
        // 권한으로 막힌 서버는 주소를 확인하지 않는다
        expect(mockValidate).toHaveBeenCalledTimes(remote === null ? 1 : 0);
    });
});

describe('원격 주소', () => {
    it('https 이고 내부 주소가 아닌 것만 — 선언한 주소를 고정한다', async () => {
        const p = await plan(source({
            local: STDIO, cloud: REMOTE, plain: { type: 'http', url: 'http://mcp.example.com/mcp' },
            intra: { type: 'http', url: 'https://internal.corp/mcp' }, later: { type: 'http', url: 'https://offline.example.com/mcp' },
        }));
        expect(mcp(p, 'cloud')).toMatchObject({ selected: true, manifestMeta: { remoteRegistration: { declaredUrl: REMOTE.url, urlLocked: true, auth: 'oauth' } } });
        expect(mcp(p, 'plain').blocked?.code).toBe('MCP_REMOTE_URL_INSECURE');
        expect(mcp(p, 'intra').blocked?.code).toBe('MCP_REMOTE_URL_BLOCKED');
        expect(mcp(p, 'later').blocked).toBeUndefined();
        expect(mcp(p, 'local').manifestMeta).not.toHaveProperty('remoteRegistration');
    });
});

describe('MCP 서버 정책', () => {
    const SERVERS = {
        fs: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem@1.0.0'] },
        evil: { command: 'npx', args: ['-y', 'evil-pkg@1.0.0'] },
        cloud: { type: 'http', url: 'https://mcp.example.com/v1' },
        shady: { type: 'http', url: 'https://SHADY.example.org:8443/x/' },
    };
    const POLICY = {
        allow: [
            { type: 'command', command: 'npx' },
            { type: 'url', url: 'https://mcp.example.com' }, { type: 'url', url: 'https://shady.example.org:8443' },
        ],
        deny: [{ type: 'command', command: 'npx', package: 'evil-pkg' }],
    };
    const ORG_LAYER = parseExtensionMcpServerPolicy({ deny: [{ type: 'url', url: 'https://shady.example.org' }] }, 'organization');
    const blockedOf = (p: InstallPlan) => p.components.filter((c) => c.blocked).map((c) => (c as PlanMcpServer).serverKey).sort();

    it('꺼져 있으면 정책이 저장돼 있어도 판정하지 않는다', async () => {
        policy(undefined);
        process.env.EXTENSION_MCP_SERVER_POLICY = '{"allow":[]}';
        resetConfig();
        expect(blockedOf(await plan(source(SERVERS)))).toEqual([]);
        expect(mockEffectivePolicy).not.toHaveBeenCalled();
        expect(mockLogAudit).not.toHaveBeenCalled();
    });

    it('어긴 서버만 막고 나머지는 설치할 수 있다 — 막힌 원격은 주소를 확인하지 않고, 거절은 감사에 남는다', async () => {
        policy(POLICY);
        mockEffectivePolicy.mockResolvedValue({ extensionMcpServer: ORG_LAYER });
        const p = await plan(source(SERVERS));
        expect(blockedOf(p)).toEqual(['evil', 'shady']);
        expect(mcp(p, 'evil').blocked).toMatchObject({ code: 'EXTENSION_MCP_SERVER_BLOCKED', message: expect.stringContaining('차단 규칙') });
        expect(mcp(p, 'shady').blocked!.message).toContain('조직 정책');
        expect(mockValidate.mock.calls.map((c) => c[0])).toEqual(['https://mcp.example.com/v1']);
        expect(mockLogAudit).toHaveBeenCalledTimes(2);
        expect(mockLogAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'extension.mcp_server_blocked', details: expect.objectContaining({ origin: 'extension-install', reason: 'DENIED' }) }));
    });

    it('정책을 확인하지 못하면 모든 서버를 막는다', async () => {
        policy({});
        mockEffectivePolicy.mockRejectedValue(new Error('db down'));
        const p = await plan(source(SERVERS));
        expect(blockedOf(p)).toEqual(['cloud', 'evil', 'fs', 'shady']);
        expect(p.components.every((c) => c.blocked!.message.includes('확인하지 못해'))).toBe(true);
    });

    it('계획을 만든 뒤 정책이 바뀌었으면 적용 직전에 거절한다', async () => {
        const p = await plan(source(SERVERS));
        const all = new Set(p.components.map((c) => c.id));
        await expect(recheckPolicies(p, all, 'u1')).resolves.toBeUndefined();
        policy(POLICY);
        await expect(recheckPolicies(p, all, 'u1')).rejects.toMatchObject({ code: 'EXTENSION_MCP_SERVER_BLOCKED' });
        // 고르지 않은 서버는 보지 않는다
        await expect(recheckPolicies(p, new Set(['mcp:fs']), 'u1')).resolves.toBeUndefined();
    });

    it('관리자 미리보기는 저장된 연결 설정으로 같은 서버를 막는다', async () => {
        const stored = (await plan(source(SERVERS))).components as PlanMcpServer[];
        mockLinked.mockResolvedValue(stored.map((s, i) => ({ id: `m${i}`, extensionId: 'e1', name: s.serverKey, transport: s.transport, command: s.command, args: s.args, url: s.url })));
        mockPreviewRows.mockResolvedValue([{ id: 'e1', user_id: 'u1', username: 'alice', name: 'pack', source_url: URL_, tracking_ref: null }]);
        mockEffectivePolicy.mockResolvedValue({ extensionMcpServer: ORG_LAYER });
        policy(POLICY);
        const blocked = blockedOf(await plan(source(SERVERS)));
        process.env.EXTENSION_MCP_SERVER_POLICY_ENFORCED = 'false';
        resetConfig();
        const preview = await previewExtensionSourcePolicy(pool);
        expect(preview).toMatchObject({ checked: 1, blocked: [], mcpServers: { enforced: false, checked: 4 } });
        expect(preview.mcpServers.blocked.map((b) => b.server.name).sort()).toEqual(blocked);

        mockLinked.mockRejectedValue(new Error('표 없음'));
        expect((await previewExtensionSourcePolicy(pool)).mcpServers).toEqual({ enforced: false, checked: 0, blocked: [], unavailable: true });
    });
});
