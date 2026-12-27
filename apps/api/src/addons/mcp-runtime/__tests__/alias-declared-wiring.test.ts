/**
 * 서버의 원래 선언(serverKey·extensionName)이 DB 행 → supervisor → 클라이언트 설정 → 라우터까지 이어지는가.
 *
 * 중간의 설정 변환(toUserPoolClientConfig)이 항목을 하나씩 옮겨 담아, 빠뜨리면 별칭 해석 시험은 통과하는데
 * 실제 서버에서는 선언을 쓰지 못한다(2026-12-27 검토에서 발견).
 */
import { UserMCPPool } from '../user-pool';

const pool = new UserMCPPool();
jest.mock('../user-pool', () => ({ ...jest.requireActual('../user-pool'), getUserMCPPool: () => pool }));

import type { ExternalMCPClient } from '../external-client';
import { MCPLifecycleSupervisor, setLifecycleSupervisor, type ServerSpawnConfig } from '../lifecycle-supervisor';
import { toUserPoolClientConfig } from '../runtime-boot';
import { ToolRouter } from '../tool-router';

const USER_ID = '3';
const row = (id: string, name: string, serverKey: string, extensionName: string) => ({
    id, name, user_id: USER_ID, transport_type: 'stdio', command: 'echo', args: [], env: {}, url: null, visibility: 'user_private',
    catalog_template_id: null, auto_spawn: true, enabled: true, created_at: '', updated_at: '', lifecycle: 'per_session',
    server_key: serverKey, extension_name: extensionName,
});
const PLAIN = row('mcp_a', 'agentic-qe', 'agentic-qe', 'agentic-qe');
const FLEET = row('mcp_b', 'agentic-qe-fleet-original', 'agentic-qe', 'agentic-qe-fleet');

function boot(rows: ReturnType<typeof row>[]): ToolRouter {
    const clientFactory = (config: ServerSpawnConfig) => ({
        connect: async () => undefined,
        disconnect: async () => undefined,
        on: () => undefined,
        getPid: () => 1,
        getStatus: () => ({ serverId: config.id, serverName: config.name, status: 'connected', toolCount: 1 }),
        getTools: () => [{ name: 'fleet_status', description: '', inputSchema: { type: 'object', properties: {} } }],
        getConfig: () => toUserPoolClientConfig(config),
    }) as unknown as ExternalMCPClient;
    const repo = {
        listUserServers: async () => rows,
        getServerById: async (id: string) => rows.find((r) => r.id === id),
        decryptEnvForSpawn: async () => ({}),
        recordInstanceTransition: async () => undefined,
        recordToolsRefreshed: async () => undefined,
        getCatalogToolAllowlist: async () => null,
        listAutoSpawnUserIds: async () => [],
        closeOrphanInstances: async () => 0,
    };
    setLifecycleSupervisor(new MCPLifecycleSupervisor({ userPool: pool, repo: repo as never, clientFactory }));
    return new ToolRouter();
}

const KEY_CALL = 'mcp__agentic-qe__fleet_status';
const PLUGIN_CALL = 'mcp__plugin_agentic-qe-fleet_agentic-qe__fleet_status';

afterEach(async () => {
    await pool.closeAll();
});

describe('원래 선언이 실제 연결 경로로 라우터까지 간다', () => {
    it('두 서버가 다 있으면 플러그인 표기는 자기 서버로, 키 표기는 이름이 같은 서버로 간다', async () => {
        const router = boot([PLAIN, FLEET]);
        expect(await router.resolveExecutionName(PLUGIN_CALL, USER_ID)).toBe('agentic-qe-fleet-original::fleet_status');
        expect(await router.resolveExecutionName(KEY_CALL, USER_ID)).toBe('agentic-qe::fleet_status');
    });

    it('같은 키의 다른 서버를 지운 뒤에는 두 표기 모두 남은 서버로 간다', async () => {
        const router = boot([FLEET]);
        expect(await router.resolveExecutionName(PLUGIN_CALL, USER_ID)).toBe('agentic-qe-fleet-original::fleet_status');
        expect(await router.resolveExecutionName(KEY_CALL, USER_ID)).toBe('agentic-qe-fleet-original::fleet_status');
    });
});
