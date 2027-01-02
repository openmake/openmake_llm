/**
 * 전역 서버의 시작 — 두 번째 [연결]은 진행 중인 시작을 함께 쓰고, 시작 중에도 직전 실패를 안다.
 */
jest.mock('../../../config/timeouts', () => ({
    ...jest.requireActual('../../../config/timeouts'),
    MCP_GLOBAL_RECONNECT: { BASE_DELAY_MS: 1, MAX_DELAY_MS: 1, MAX_ATTEMPTS: 0, STABLE_MS: 60_000 },
}));
interface Fake { finish: (error?: Error) => void; connect: jest.Mock; disconnect: jest.Mock; getStatus: () => { status: string; error?: string } }
const clients: Fake[] = [];
jest.mock('../external-client', () => ({
    ExternalMCPClient: jest.fn().mockImplementation(() => {
        let status = 'connecting', error: string | undefined;
        const c = {} as Fake;
        const started = new Promise<void>((resolve, reject) => {
            c.finish = (e) => { status = e ? 'error' : 'connected'; error = e?.message; if (e) reject(e); else resolve(); };
        });
        started.catch(() => undefined);
        Object.assign(c, { connect: jest.fn(() => started), disconnect: jest.fn(async () => undefined), getStatus: () => ({ status, error }), on: jest.fn(), getTools: () => [], callTool: jest.fn() });
        clients.push(c);
        return c;
    }),
}));

import { releaseClock } from '../release-clock';
import { MCPServerRegistry } from '../server-registry';
import type { MCPServerConfig } from '../../../tool-contract/types';

const config = { id: 'g', name: 'global', transport_type: 'stdio', command: 'npx', enabled: true } as unknown as MCPServerConfig;
const tick = (): Promise<void> => new Promise((r) => { setImmediate(r); });
const setup = () => {
    const tools = { registerExternalTools: jest.fn(), unregisterExternalTools: jest.fn() };
    return { tools, registry: new MCPServerRegistry(tools as never) };
};
beforeEach(() => { clients.length = 0; });

describe('MCPServerRegistry — 시작 중', () => {
    it('두 번째 연결은 진행 중인 시작을 함께 기다린다', async () => {
        const { registry, tools } = setup();
        const both = [registry.connectServer('g', config, releaseClock.now()), registry.connectServer('g', config, releaseClock.now())];
        await tick();
        expect(registry.getStarting('g')).toEqual({ phase: 'starting', startedAt: expect.any(String) });
        clients[0].finish();
        await Promise.all(both);
        expect([clients.length, clients[0].disconnect.mock.calls.length, tools.registerExternalTools.mock.calls.length]).toEqual([1, 0, 1]);
        expect(registry.getStarting('g')).toBeUndefined();
    });

    it('연결된 뒤의 연결은 새로 시작한다', async () => {
        const { registry } = setup();
        const first = registry.connectServer('g', config, releaseClock.now()); await tick(); clients[0].finish(); await first;
        const again = registry.connectServer('g', config, releaseClock.now()); await tick(); clients[1].finish(); await again;
        expect([clients.length, clients[0].disconnect.mock.calls.length]).toEqual([2, 1]);
    });

    it('실패는 기다리던 둘 모두에게 가고, 다시 시작하는 동안 그 까닭을 안다', async () => {
        const { registry } = setup();
        const both = Promise.allSettled([registry.connectServer('g', config, releaseClock.now()), registry.connectServer('g', config, releaseClock.now())]);
        await tick(); clients[0].finish(new Error('boom'));
        expect((await both).map((r) => r.status)).toEqual(['rejected', 'rejected']);
        expect(registry.getStarting('g')).toBeUndefined();
        const again = registry.connectServer('g', config, releaseClock.now()); await tick();
        expect(registry.getStarting('g')).toMatchObject({ previousError: 'boom' });
        clients[1].finish(); await again;
    });

    it('시작하는 동안 해제하면 그 시작은 도구를 올리지 않고, 다음 연결은 새로 시작한다', async () => {
        const { registry, tools } = setup();
        const first = registry.connectServer('g', config, releaseClock.now()).then(() => '연결', () => '멈춤');
        await tick();
        await registry.disconnectServer('g');
        expect(registry.getStarting('g')).toBeUndefined();
        const second = registry.connectServer('g', config, releaseClock.now()); await tick();
        clients[0].finish();
        expect(await first).toBe('멈춤');
        expect(tools.registerExternalTools).not.toHaveBeenCalled();
        expect(registry.getStarting('g')).toBeDefined(); // 앞 시작의 끝이 새 시작을 지우지 않는다
        clients[1].finish(); await second;
        expect(tools.registerExternalTools).toHaveBeenCalledTimes(1);
    });
});
