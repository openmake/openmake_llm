/**
 * 종료 절차의 첫 단계는 도구 런타임에 종료 시작을 알리는 것이다 (2026-12-20).
 *
 * 종료 신호가 자식 프로세스(외부 도구 서버)에도 함께 가면 그 연결은 도구 런타임 정리(③)보다 먼저 끊긴다 — 알림이 정리 단계보다
 * 앞서야 런타임이 그 끊김을 장애로 세지 않는다. 훅이 없는 런타임(내장 전용)에서도 종료는 그대로 진행된다.
 */
import { EventEmitter } from 'events';

const calls: string[] = [];
let mockHasBeginShutdown = true;

jest.mock('../../runtime-ports/tool-runtime', () => ({
    getToolRuntime: () => ({
        ...(mockHasBeginShutdown ? { beginShutdown: () => { calls.push('tool-runtime:begin'); } } : {}),
        shutdown: async () => { calls.push('tool-runtime'); },
    }),
}));
jest.mock('../../services/task-sandbox/browser-frame-hub', () => ({ getBrowserFrameHubs: () => ({ closeAll: () => { calls.push('browser-frames'); } }) }));
jest.mock('../../controllers/auth.controller', () => ({ stopOAuthCleanup: () => { calls.push('oauth'); } }));
jest.mock('../../monitoring/analytics', () => ({ getAnalyticsSystem: () => ({ dispose: () => { calls.push('analytics'); } }) }));
jest.mock('../../schedulers', () => ({ stopAllSchedulers: () => { calls.push('schedulers'); } }));
jest.mock('../../data/models/token-blacklist', () => ({ resetTokenBlacklist: () => { calls.push('token-blacklist'); } }));
jest.mock('../../storage', () => ({ closeKeyValueStore: async () => { calls.push('redis'); } }));
jest.mock('../../observability/otel', () => ({ shutdownTelemetry: async () => { calls.push('otel'); } }));
jest.mock('../../data/models/unified-database', () => ({ closeDatabase: async () => { calls.push('db'); } }));
jest.mock('../../services/agent-task/tool-vector-cache', () => ({ stopToolVectorFills: () => { calls.push('tool-vectors:stop'); } }));
jest.mock('../../services/agent-task/shutdown-drain', () => ({
    beginAgentTaskShutdown: () => { calls.push('agent-tasks:block'); },
    drainAgentTasksForShutdown: async () => { calls.push('agent-tasks'); return { aborted: 0, remaining: 0 }; },
}));
jest.mock('../../addon-host/lifecycle', () => ({ stopAllAddons: async () => { calls.push('addons'); } }));

import { installGracefulShutdown, type ShutdownProcess } from '../graceful-shutdown';

class FakeProcess extends EventEmitter implements ShutdownProcess {
    exit = jest.fn();
}

beforeEach(() => {
    calls.length = 0;
    mockHasBeginShutdown = true;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('종료 절차 — 도구 런타임에 종료 시작 알림', () => {
    it.each(['SIGINT', 'SIGTERM'])('%s — 맨 먼저(연결 정리·도구 런타임 정리보다 앞서) 알린다', async (signal) => {
        const proc = new FakeProcess();
        installGracefulShutdown({ stop: async () => { calls.push('server'); } }, proc);

        proc.emit(signal);
        await new Promise((r) => setTimeout(r, 50));

        expect(calls[0]).toBe('tool-runtime:begin');
        expect(calls.indexOf('tool-runtime:begin')).toBeLessThan(calls.indexOf('server'));
        expect(calls.indexOf('tool-runtime:begin')).toBeLessThan(calls.indexOf('addons'));
        expect(calls.indexOf('tool-runtime:begin')).toBeLessThan(calls.indexOf('tool-runtime'));
        expect(calls.filter((c) => c === 'tool-runtime:begin')).toHaveLength(1);
        expect(proc.exit).toHaveBeenCalledWith(0);
    });

    it('훅이 없는 런타임(내장 전용)이어도 나머지 단계를 그대로 마친다', async () => {
        mockHasBeginShutdown = false;
        const proc = new FakeProcess();
        installGracefulShutdown({ stop: async () => { calls.push('server'); } }, proc);

        proc.emit('SIGTERM');
        await new Promise((r) => setTimeout(r, 50));

        expect(calls).not.toContain('tool-runtime:begin');
        expect(calls[0]).toBe('agent-tasks:block');
        expect(calls[calls.length - 1]).toBe('db');
        expect(proc.exit).toHaveBeenCalledWith(0);
    });
});
