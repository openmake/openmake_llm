/**
 * 도구 턴 모델 호출 한 번의 상한(TURN_CALL_TIMEOUT_MS) — 미설정이면 10분, 명시값은 그대로(0 = 끔).
 * 무응답 감시가 없는 호출이 이 상한을 그대로 받는다(role-client — 청크 신호를 주지 않는 외부 클라이언트, 외부 감시를 끈 경우).
 */
describe('AGENT_TASK_LIMITS.TURN_CALL_TIMEOUT_MS', () => {
    const load = (raw?: string): number => {
        jest.resetModules();
        if (raw === undefined) delete process.env.AGENT_TASK_TURN_CALL_TIMEOUT_MS;
        else process.env.AGENT_TASK_TURN_CALL_TIMEOUT_MS = raw;
        return (require('../runtime-limits-agent-task') as typeof import('../runtime-limits-agent-task')).AGENT_TASK_LIMITS.TURN_CALL_TIMEOUT_MS;
    };
    afterEach(() => {
        delete process.env.AGENT_TASK_TURN_CALL_TIMEOUT_MS;
    });

    it('미설정이면 10분이다', () => {
        expect(load()).toBe(10 * 60 * 1000);
    });

    it('명시한 값을 따르고, 0 이면 상한을 끈다', () => {
        expect(load('300000')).toBe(300_000);
        expect(load('0')).toBe(0);
    });
});

/** 외부 모델 도구 턴의 무응답 감시 기한 — 미설정이면 첫 청크 180초·간격 120초(실측 전 값), 명시값은 그대로(0 = 끔). */
describe('AGENT_TASK_LIMITS.TURN_EXTERNAL_STREAM_*', () => {
    const KEYS = ['AGENT_TASK_TURN_EXTERNAL_STREAM_FIRST_CHUNK_MS', 'AGENT_TASK_TURN_EXTERNAL_STREAM_IDLE_MS'] as const;
    const load = (env: Partial<Record<(typeof KEYS)[number], string>> = {}) => {
        jest.resetModules();
        for (const k of KEYS) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
        const { AGENT_TASK_LIMITS: l } = require('../runtime-limits-agent-task') as typeof import('../runtime-limits-agent-task');
        return { firstChunkMs: l.TURN_EXTERNAL_STREAM_FIRST_CHUNK_MS, gapMs: l.TURN_EXTERNAL_STREAM_IDLE_MS };
    };
    afterEach(() => { for (const k of KEYS) delete process.env[k]; });

    it('미설정이면 첫 청크 180초·청크 간격 120초다 — 내부(120초·60초)보다 길다', () => {
        expect(load()).toEqual({ firstChunkMs: 180_000, gapMs: 120_000 });
    });

    it('명시한 값을 따르고, 0 이면 0 이다(외부 감시 끔)', () => {
        expect(load({ AGENT_TASK_TURN_EXTERNAL_STREAM_FIRST_CHUNK_MS: '240000', AGENT_TASK_TURN_EXTERNAL_STREAM_IDLE_MS: '90000' })).toEqual({ firstChunkMs: 240_000, gapMs: 90_000 });
        expect(load({ AGENT_TASK_TURN_EXTERNAL_STREAM_FIRST_CHUNK_MS: '0', AGENT_TASK_TURN_EXTERNAL_STREAM_IDLE_MS: '0' })).toEqual({ firstChunkMs: 0, gapMs: 0 });
    });
});
