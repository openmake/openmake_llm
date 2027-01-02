/**
 * mcpToolRuntime.connectServers·describeServers — 설치한 서버를 바로 띄우고 상태를 알린다. 꺼 둔 것·남의 것은 띄우지 않는다.
 */
const spawnUserServer = jest.fn();
const live = new Map<string, { status: string; toolCount: number }>();
let supervisorPresent = true;
jest.mock('../lifecycle-supervisor', () => ({
    getLifecycleSupervisor: () => (supervisorPresent ? {
        spawnUserServer, getUserClient: (_u: string, id: string) => (live.has(id) ? { getStatus: () => live.get(id) } : undefined),
    } : null),
}));
jest.mock('../index', () => ({ getUnifiedMCPClient: () => ({}) }));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
const mockOwned: Array<{ id: string; name: string; status: string; enabled: boolean; visibility: string }> = [];
const mockErrors = new Map<string, { message: string }>();
jest.mock('../data/mcp-catalog-repository', () => ({
    McpCatalogRepository: jest.fn(() => ({
        getOwnedServers: async (_u: string, ids: string[]) => mockOwned.filter((s) => ids.includes(s.id)),
        getLatestConnectErrors: async () => mockErrors,
    })),
}));

import { mcpToolRuntime } from '../runtime';

const server = (id: string, over: Partial<typeof mockOwned[number]> = {}) => ({ id, name: id, status: 'active', enabled: true, visibility: 'user_private', ...over });
const state = async (id: string) => (await mcpToolRuntime.describeServers!('u1', [id]))[0]?.state;
const settled = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
    jest.clearAllMocks();
    supervisorPresent = true;
    live.clear();
    mockErrors.clear();
    mockOwned.length = 0;
});

it('켜 둔 자기 서버만 띄운다', async () => {
    spawnUserServer.mockResolvedValue(undefined);
    mockOwned.push(server('on'), server('off', { enabled: false }), server('draft', { status: 'draft' }));
    await mcpToolRuntime.connectServers!('u1', ['on', 'off', 'draft', 'not-mine'], 0);
    expect(spawnUserServer.mock.calls).toEqual([['u1', 'on', expect.any(Number)]]);
});

it('꺼 둔 서버는 켜는 화면을 알리고, 켜 두었는데 쉬는 서버와 구분한다', async () => {
    mockOwned.push(server('on'), server('off', { enabled: false }), server('draft', { status: 'draft' }));
    mockErrors.set('off', { message: 'spawn failed' });
    expect(await mcpToolRuntime.describeServers!('u1', ['on', 'off', 'draft'])).toEqual([
        { id: 'on', name: 'on', state: 'off' },
        { id: 'off', name: 'off', state: 'disabled', managePath: '/settings?tab=connectors' },
        { id: 'draft', name: 'draft', state: 'disabled', managePath: '/settings?tab=connectors' },
    ]);
});

it('띄우는 동안 연결 중, 다시 띄우면 앞 시도가 끝나도 연결 중이다', async () => {
    const finish: Array<() => void> = [];
    spawnUserServer.mockImplementation(() => new Promise<void>((resolve) => { finish.push(resolve); }));
    mockOwned.push(server('s'));
    expect(await state('s')).toBe('off');
    await mcpToolRuntime.connectServers!('u1', ['s'], 0);
    await mcpToolRuntime.connectServers!('u1', ['s'], 0);
    expect([finish.length, await state('s')]).toEqual([2, 'connecting']);
    finish[0]();
    await settled();
    expect(await state('s')).toBe('connecting');
    finish[1]();
    await settled();
    live.set('s', { status: 'connected', toolCount: 3 });
    expect(await mcpToolRuntime.describeServers!('u1', ['s'])).toEqual([{ id: 's', name: 's', state: 'connected', toolCount: 3 }]);
});

it('띄우지 못해도 던지지 않고, 사유는 연결 기록에서 읽는다', async () => {
    spawnUserServer.mockRejectedValue(new Error('spawn failed'));
    mockOwned.push(server('s'));
    await mcpToolRuntime.connectServers!('u1', ['s'], 0);
    await settled();
    mockErrors.set('s', { message: 'spawn failed' });
    expect(await mcpToolRuntime.describeServers!('u1', ['s'])).toEqual([{ id: 's', name: 's', state: 'failed', errorCode: 'unknown', error: 'spawn failed' }]);
    mockErrors.set('s', { message: '[unreachable] fetch failed' });
    expect(await mcpToolRuntime.describeServers!('u1', ['s'])).toEqual([{ id: 's', name: 's', state: 'failed', errorCode: 'unreachable', error: 'fetch failed' }]);
});

it('supervisor 가 아직 없으면(부팅 직후) 조용히 지나간다', async () => {
    supervisorPresent = false;
    await expect(mcpToolRuntime.connectServers!('u1', ['s'], 0)).resolves.toBeUndefined();
    expect(spawnUserServer).not.toHaveBeenCalled();
});

it('설치 계획의 실패 글 — 사용자 서버는 소유자에게, 전역 서버는 관리자에게만 준다', async () => {
    mockOwned.push(server('mine'), server('shared', { visibility: 'global' }));
    for (const id of ['mine', 'shared']) mockErrors.set(id, { message: `[process_exited] stderr of ${id}` });
    const errorsFor = async (role?: string) => (await mcpToolRuntime.describeServers!('u1', ['mine', 'shared'], role)).map((s) => [s.errorCode, s.error]);
    const mine = ['process_exited', 'stderr of mine'];
    expect(await errorsFor()).toEqual([mine, ['process_exited', undefined]]);
    expect(await errorsFor('user')).toEqual([mine, ['process_exited', undefined]]);
    expect(await errorsFor('admin')).toEqual([mine, ['process_exited', 'stderr of shared']]);
});
