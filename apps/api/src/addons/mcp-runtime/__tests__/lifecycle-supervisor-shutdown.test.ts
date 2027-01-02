/**
 * 종료 절차 중 끊긴 MCP 서버는 크래시가 아니다 (2026-12-20).
 *
 * 배포 재시작 때 종료 신호가 자식(docker run → 컨테이너)에도 가서, 신호 처리기가 없는 서버(context-mode)는 감독기의
 * shutdownAll 보다 먼저 끝났고 그 끊김이 매번 `crashed` 로 쌓였다(관리자 "Top 크래시 서버" 21건 중 20건).
 * 종료 신호 직후 Base 종료 절차가 포트 훅(beginShutdown)으로 표식을 켜면, 그 뒤의 끊김은 stopped 이고 다시 띄우지 않는다.
 * 표식 전의 끊김(재시작 78초 전의 진짜 크래시 같은)은 종전대로 crashed 다.
 */
import { releaseClock } from '../release-clock';
import { EventEmitter } from 'events';

/** 남긴 로그(수준·문구) — "crash 감지" warn 이 찍히는지 본다 */
const mockLogged: Array<{ level: string; msg: string }> = [];
jest.mock('../../../utils/logger', () => ({
    createLogger: () => {
        const at = (level: string) => (...a: unknown[]): void => { mockLogged.push({ level, msg: a.map(String).join(' ') }); };
        return { info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') };
    },
}));
const warned = (): string => mockLogged.filter((l) => l.level === 'warn').map((l) => l.msg).join('\n');
const infoed = (): string => mockLogged.filter((l) => l.level === 'info').map((l) => l.msg).join('\n');

jest.mock('../../../config/timeouts', () => ({
    ...jest.requireActual('../../../config/timeouts'),
    MCP_GLOBAL_RECONNECT: { BASE_DELAY_MS: 1000, MAX_DELAY_MS: 4000, MAX_ATTEMPTS: 3, STABLE_MS: 60_000 },
}));

type FakeGlobalClient = EventEmitter & { connect: jest.Mock; disconnect: jest.Mock; getTools: jest.Mock; callTool: jest.Mock };
const globalClients: FakeGlobalClient[] = [];

jest.mock('../external-client', () => ({
    ExternalMCPClient: jest.fn().mockImplementation(() => {
        const c = new EventEmitter() as FakeGlobalClient;
        c.connect = jest.fn().mockResolvedValue(undefined);
        c.disconnect = jest.fn().mockResolvedValue(undefined);
        c.getTools = jest.fn().mockReturnValue([]);
        c.callTool = jest.fn();
        globalClients.push(c);
        return c;
    }),
}));

import { MCPLifecycleSupervisor } from '../lifecycle-supervisor';
import { UserMCPPool } from '../user-pool';
import { MCPServerRegistry } from '../server-registry';
import { beginMcpShutdown, isMcpShutdownStarted, MCP_SHUTDOWN_STOP_NOTE, resetMcpShutdownForTest } from '../shutdown-state';
import type { MCPServerConfig } from '../../../tool-contract/types';

const row = {
    id: 's-ctx', user_id: 'u-3', name: 'context-mode', transport_type: 'stdio', command: 'node', args: ['/plugin/server.mjs'],
    env: {}, url: null, visibility: 'user_private', catalog_template_id: null, auto_spawn: true, enabled: true,
    created_at: '', updated_at: '', lifecycle: 'per_session',
};

function mkRepo() {
    return {
        listUserServers: jest.fn().mockResolvedValue([row]),
        getServerById: jest.fn().mockResolvedValue(row),
        decryptEnvForSpawn: jest.fn().mockResolvedValue({}),
        recordInstanceTransition: jest.fn().mockResolvedValue(undefined),
        recordToolsRefreshed: jest.fn().mockResolvedValue(undefined),
        getCatalogToolAllowlist: jest.fn().mockResolvedValue(null),
        listAutoSpawnUserIds: jest.fn().mockResolvedValue([]),
        closeOrphanInstances: jest.fn().mockResolvedValue(0),
    };
}

/** 'exit' 처리기를 붙잡는 가짜 클라이언트 — connect 결과를 고를 수 있다 */
function mkFactory(connect: () => Promise<void> = () => Promise.resolve()) {
    const handlers: Array<Record<string, (...a: unknown[]) => void>> = [];
    const factory = jest.fn().mockImplementation(() => {
        const h: Record<string, (...a: unknown[]) => void> = {};
        handlers.push(h);
        return {
            connect: jest.fn(connect),
            disconnect: jest.fn().mockResolvedValue(undefined),
            listTools: jest.fn().mockResolvedValue({ tools: [] }),
            callTool: jest.fn(),
            on: jest.fn((event: string, fn: (...a: unknown[]) => void) => { h[event] = fn; }),
            getPid: jest.fn().mockReturnValue(4242),
            getStatus: jest.fn().mockReturnValue({ status: 'connected' }),
        };
    });
    return { factory, handlers };
}

const states = (repo: ReturnType<typeof mkRepo>): string[] => repo.recordInstanceTransition.mock.calls.map((c: unknown[]) => String(c[2]));
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20));

describe('MCPLifecycleSupervisor — 종료 중 끊김', () => {
    beforeEach(() => {
        resetMcpShutdownForTest();
        mockLogged.length = 0;
    });
    afterEach(() => resetMcpShutdownForTest());

    it('종료 표식 뒤의 끊김은 stopped 로 남기고 crashed 를 남기지 않으며 풀에서만 뺀다', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        const { factory, handlers } = mkFactory();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory as never });
        await sv.spawnUserServer('u-3', 's-ctx', releaseClock.now());

        beginMcpShutdown();
        handlers[0].exit?.(undefined, null, 'transport closed');
        await settle();

        expect(states(repo)).toEqual(['starting', 'running', 'stopped']);
        expect(repo.recordInstanceTransition).toHaveBeenLastCalledWith('s-ctx', 'u-3', 'stopped', undefined, `${MCP_SHUTDOWN_STOP_NOTE}: exit code=? reason=transport closed`);
        expect(userPool.has('u-3', 's-ctx')).toBe(false);
        expect(warned()).not.toMatch(/crash 감지/);
        expect(infoed()).toMatch(/종료 중 끊김 u=u-3 s=s-ctx/);
    });

    it('종료 표식 뒤에는 다시 띄우지 않는다 — 채팅 시작·도구 재시도(ensureUserServers)·수동 연결 모두', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        const { factory, handlers } = mkFactory();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory as never });
        await sv.spawnUserServer('u-3', 's-ctx', releaseClock.now());

        beginMcpShutdown();
        handlers[0].exit?.(undefined, null, 'transport closed');
        await settle();
        await sv.ensureUserServers('u-3', 'tool-retry');
        await sv.onChatStart('u-3', 'chat-1');
        await expect(sv.spawnUserServer('u-3', 's-ctx', releaseClock.now())).rejects.toThrow(/서버 시작을 멈췄습니다/);

        expect(factory).toHaveBeenCalledTimes(1);
        expect(states(repo)).toEqual(['starting', 'running', 'stopped']);
    });

    it('종료 표식 뒤 시작 중에 끝난 연결도 crashed 로 남기지 않는다', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        let fail!: (e: Error) => void;
        const { factory } = mkFactory(() => new Promise<void>((_r, reject) => { fail = reject; }));
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory as never });
        const pending = sv.spawnUserServer('u-3', 's-ctx', releaseClock.now());
        await settle();

        beginMcpShutdown();
        fail(new Error('Connection closed'));

        await expect(pending).rejects.toThrow(/서버 시작을 멈췄습니다/);
        expect(states(repo)).toEqual(['starting']);
    });

    it('표식 전의 끊김은 종전대로 crashed — 재시작 몇십 초 전의 진짜 크래시는 그대로 센다', async () => {
        const userPool = new UserMCPPool();
        const repo = mkRepo();
        const { factory, handlers } = mkFactory();
        const sv = new MCPLifecycleSupervisor({ userPool, repo, clientFactory: factory as never });
        await sv.spawnUserServer('u-3', 's-ctx', releaseClock.now());

        handlers[0].exit?.(undefined, null, 'transport closed');
        await settle();
        beginMcpShutdown();

        expect(states(repo)).toEqual(['starting', 'running', 'crashed']);
        expect(repo.recordInstanceTransition).toHaveBeenLastCalledWith('s-ctx', 'u-3', 'crashed', undefined, 'exit code=? reason=transport closed');
        expect(warned()).toMatch(/crash 감지 u=u-3 s=s-ctx/);
    });
});

describe('MCPServerRegistry — 종료 중 끊긴 전역 서버', () => {
    const config = {
        id: 'g1', name: 'global-search', transport_type: 'stdio', command: 'uvx', args: ['pkg'],
        enabled: true, created_at: '2026-01-01', updated_at: '2026-01-01',
    } as MCPServerConfig;

    beforeEach(() => {
        resetMcpShutdownForTest();
        jest.useFakeTimers();
        globalClients.length = 0;
    });
    afterEach(() => {
        jest.useRealTimers();
        resetMcpShutdownForTest();
    });

    it('종료 표식 뒤 끊기면 도구만 내리고 재연결을 예약하지 않는다', async () => {
        const router = { registerExternalTools: jest.fn(), unregisterExternalTools: jest.fn() };
        const registry = new MCPServerRegistry(router as never);
        await registry.connectServer('g1', config, releaseClock.now());

        beginMcpShutdown();
        globalClients[0].emit('exit');
        await jest.advanceTimersByTimeAsync(10_000);

        expect(router.unregisterExternalTools).toHaveBeenCalledWith('g1');
        expect(globalClients).toHaveLength(1);
    });

    it('끊긴 뒤 예약된 재연결도 그 사이 종료가 시작되면 띄우지 않는다', async () => {
        const router = { registerExternalTools: jest.fn(), unregisterExternalTools: jest.fn() };
        const registry = new MCPServerRegistry(router as never);
        await registry.connectServer('g1', config, releaseClock.now());

        globalClients[0].emit('exit');   // 표식 전 — 재연결 예약
        beginMcpShutdown();
        await jest.advanceTimersByTimeAsync(10_000);

        expect(globalClients).toHaveLength(1);
    });
});

describe('mcpToolRuntime.beginShutdown — Base 종료 절차의 포트 훅', () => {
    afterEach(() => resetMcpShutdownForTest());

    it('표식을 켠다', async () => {
        const { mcpToolRuntime } = await import('../runtime');
        expect(isMcpShutdownStarted()).toBe(false);
        mcpToolRuntime.beginShutdown?.();
        expect(isMcpShutdownStarted()).toBe(true);
    });
});
