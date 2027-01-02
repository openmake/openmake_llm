/**
 * 전역 서버의 해제 — 먼저 출발한 시작·자동 재연결·예약은 해제한 순간부터 무효다. 옛 설정으로 다시 뜨거나 도구를 올리지 않는다.
 */
jest.mock('../../../config/timeouts', () => ({
    ...jest.requireActual('../../../config/timeouts'),
    MCP_GLOBAL_RECONNECT: { BASE_DELAY_MS: 1, MAX_DELAY_MS: 1, MAX_ATTEMPTS: 5, STABLE_MS: 60_000 },
}));
import { EventEmitter } from 'node:events';

interface Fake extends EventEmitter { command?: string; finish: (error?: Error) => void; closed: () => void; disconnect: jest.Mock }
const clients: Fake[] = [];
/** 켜면 닫기가 closed() 를 부를 때까지 끝나지 않는다 */
let slowClose = false;
jest.mock('../external-client', () => ({
    ExternalMCPClient: jest.fn().mockImplementation((config: { command?: string }) => {
        const c = new EventEmitter() as Fake;
        const started = new Promise<void>((resolve, reject) => { c.finish = (e) => (e ? reject(e) : resolve()); });
        started.catch(() => undefined);
        const closing = new Promise<void>((resolve) => { c.closed = resolve; });
        Object.assign(c, {
            command: config.command, connect: () => started, getTools: () => [], getStatus: () => ({ status: 'connected' }),
            disconnect: jest.fn(() => (slowClose ? closing : Promise.resolve())),
        });
        clients.push(c);
        return c;
    }),
}));

import { releaseClock } from '../release-clock';
import { MCPServerRegistry } from '../server-registry';
import type { MCPServerConfig } from '../../../tool-contract/types';

const config = (command = 'npx') => ({ id: 'g', name: 'global', transport_type: 'stdio', command, enabled: true }) as unknown as MCPServerConfig;
const rest = (ms = 25): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
const until = async (done: () => boolean): Promise<void> => { while (!done()) await rest(1); };
const tools = { registerExternalTools: jest.fn(), unregisterExternalTools: jest.fn() };
let registry: MCPServerRegistry;
beforeEach(() => { clients.length = 0; slowClose = false; jest.clearAllMocks(); registry = new MCPServerRegistry(tools as never); });

/** 연결된 서버가 스스로 끝나 자동 재연결이 두 번째 클라이언트를 띄우는 중 */
async function reconnecting(): Promise<void> {
    const first = registry.connectServer('g', config(), releaseClock.now()); await until(() => clients.length === 1); clients[0].finish(); await first;
    clients[0].emit('exit');
    await until(() => clients.length === 2);
    tools.registerExternalTools.mockClear();
}

it('해제하지 않았으면 실패한 자동 재연결은 다시 예약된다', async () => {
    await reconnecting();
    clients[1].finish(new Error('boom'));
    await until(() => clients.length === 3);
});

it.each([['실패해도', new Error('boom')], ['뒤늦게 성공해도', undefined]])('자동 재연결 중에 해제하면 %s 다시 예약하지 않고 도구를 올리지 않는다', async (_name, outcome) => {
    await reconnecting();
    await registry.disconnectServer('g');
    clients[1].finish(outcome);
    await rest();
    expect([clients.length, tools.registerExternalTools.mock.calls.length, registry.getServerStatus('g')]).toEqual([2, 0, undefined]);
    expect(clients[1].disconnect).toHaveBeenCalled();
});

it('앞의 연결을 닫기를 기다리는 동안 해제되면 새로 띄우지 않는다', async () => {
    const first = registry.connectServer('g', config(), releaseClock.now()); await until(() => clients.length === 1); clients[0].finish(); await first;
    slowClose = true;
    const again = registry.connectServer('g', config('old'), releaseClock.now());
    const released = registry.disconnectServer('g');
    clients[0].closed();
    await expect(again).rejects.toThrow('멈췄습니다');
    await released;
    expect(clients).toHaveLength(1);
});

it('해제가 닫기를 기다리는 동안 시작이 성공해도 도구를 올리지 않고, 연결은 바로 목록에서 빠진다', async () => {
    slowClose = true;
    const start = registry.connectServer('g', config(), releaseClock.now()); await until(() => clients.length === 1);
    const released = registry.disconnectServer('g');
    expect(registry.getServerStatus('g')).toBeUndefined();
    clients[0].finish();
    await rest(5);
    clients[0].closed();
    await expect(start).rejects.toThrow('멈췄습니다');
    await released;
    expect(tools.registerExternalTools).not.toHaveBeenCalled();
});

it('해제 뒤의 새 연결은 앞의 것이 닫힌 다음 새 설정으로 뜬다', async () => {
    slowClose = true;
    const first = registry.connectServer('g', config('old'), releaseClock.now()); await until(() => clients.length === 1); clients[0].finish(); await first;
    const released = registry.disconnectServer('g');
    const again = registry.connectServer('g', config('new'), releaseClock.now());
    await rest(5);
    expect(clients).toHaveLength(1);
    clients[0].closed();
    await released;
    await until(() => clients.length === 2);
    clients[1].finish();
    await again;
    expect([clients[1].command, registry.getServerStatus('g')?.status]).toEqual(['new', 'connected']);
});

it('설정을 읽는 동안 해제됐으면 그 설정으로 띄우지 않는다', async () => {
    const since = releaseClock.now();
    await registry.disconnectServer('g');
    await expect(registry.connectServer('g', config('old'), since)).rejects.toThrow('멈췄습니다');
    expect(clients).toHaveLength(0);
    const other = registry.connectServer('h', config(), since); await until(() => clients.length === 1); clients[0].finish(); // 다른 서버의 해제와 무관하다
    await other;
});

it('지우는 동안 출발한 연결도 함께 닫는다', async () => {
    const start = { run: undefined as Promise<void> | undefined };
    await registry.unregisterServer('g', { deleteMcpServer: async () => {
        start.run = registry.connectServer('g', config(), releaseClock.now());
        start.run.catch(() => undefined);
        await until(() => clients.length === 1);
    } } as never);
    clients[0].finish();
    await expect(start.run).rejects.toThrow('멈췄습니다');
    expect([registry.getServerStatus('g'), tools.registerExternalTools.mock.calls.length]).toEqual([undefined, 0]);
});

it('모두 해제하면 아직 띄우지 않은 시작도 멈춘다', async () => {
    const first = registry.connectServer('g', config(), releaseClock.now()); await until(() => clients.length === 1); clients[0].finish(); await first;
    slowClose = true;
    const again = registry.connectServer('g', config(), releaseClock.now());
    const all = registry.disconnectAll();
    clients[0].closed();
    await expect(again).rejects.toThrow('멈췄습니다');
    await all;
    await rest();
    expect(clients).toHaveLength(1);
});

it('번호만 지난 시작이 진행 목록에 남아 있어도 새 연결은 그것을 나눠 쓰지 않는다', async () => {
    const old = registry.connectServer('g', config('old'), releaseClock.now()).then(() => '연결', () => '멈춤'); await until(() => clients.length === 1);
    releaseClock.release('g');
    const fresh = registry.connectServer('g', config('new'), releaseClock.now()); await until(() => clients.length === 2);
    clients.forEach((c) => c.finish());
    expect([await old, await fresh.then(() => '연결')]).toEqual(['멈춤', '연결']);
});

it('부팅 때 차례를 기다리는 동안 해제된 서버는 띄우지도 다시 예약하지도 않는다', async () => {
    const row = (id: string) => ({ id, name: id, transport_type: 'stdio', command: 'npx', enabled: true });
    const boot = registry.initializeFromDB({ getGlobalMcpServers: async () => [row('a'), row('g')] } as never);
    await until(() => clients.length === 1);
    await registry.disconnectServer('g');
    clients[0].finish();
    await boot;
    await rest();
    expect(clients).toHaveLength(1);
});

it('설정을 읽는 동안 모두 해제됐으면, 연결된 적 없는 서버도 띄우지 않는다', async () => {
    const since = releaseClock.now();
    await registry.disconnectAll();
    await expect(registry.connectServer('g', config(), since)).rejects.toThrow('멈췄습니다');
    expect(clients).toHaveLength(0);
});

it('해제 전에 읽은 설정의 연결은 그 뒤에 새로 맺은 연결을 닫지 않는다', async () => {
    const since = releaseClock.now();
    await registry.disconnectServer('g');
    const fresh = registry.connectServer('g', config('new'), releaseClock.now()); await until(() => clients.length === 1); clients[0].finish(); await fresh;
    await expect(registry.connectServer('g', config('old'), since)).rejects.toThrow('멈췄습니다');
    expect([clients.length, clients[0].disconnect.mock.calls.length, registry.getServerStatus('g')?.status]).toEqual([1, 0, 'connected']);
});
