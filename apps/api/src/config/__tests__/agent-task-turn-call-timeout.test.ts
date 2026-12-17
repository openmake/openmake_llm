/**
 * 도구 턴 모델 호출 한 번의 상한(TURN_CALL_TIMEOUT_MS) — 미설정이면 10분, 명시값은 그대로(0 = 끔).
 * 무응답 감시가 없는 외부 모델 호출이 이 상한을 그대로 받는다(role-client — 감시는 내부 모델만).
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
