describe('AGENT_TASK_LONG_RUNNING — 기본값과 상한', () => {
    const load = (env: Record<string, string>) => {
        jest.resetModules();
        for (const [k, v] of Object.entries(env)) process.env[k] = v;
        return require('../agent-task-long-running').AGENT_TASK_LONG_RUNNING as typeof import('../agent-task-long-running').AGENT_TASK_LONG_RUNNING;
    };
    afterEach(() => {
        for (const k of Object.keys(process.env)) if (k.startsWith('AGENT_TASK_LONG_RUNNING')) delete process.env[k];
    });

    it('기본값: 꺼짐, 8h/24h, 5M/20M, 12/48, 0.9, 2000', () => {
        const c = load({});
        expect(c.ENABLED).toBe(false);
        expect(c.DEFAULT_MS).toBe(8 * 60 * 60 * 1000);
        expect(c.MAX_MS).toBe(24 * 60 * 60 * 1000);
        expect(c.DEFAULT_TOKENS).toBe(5_000_000);
        expect(c.MAX_TOKENS).toBe(20_000_000);
        expect(c.DEFAULT_SEGMENTS).toBe(12);
        expect(c.MAX_SEGMENTS).toBe(48);
        expect(c.CONTINUE_AT_RATIO).toBe(0.9);
        expect(c.HANDOFF_TURN_MAX_CHARS).toBe(2000);
        expect(c.HANDOFF_FACTS_MAX_CHARS).toBe(4000);
    });

    it('인계 턴의 절마다 상한은 따로 바꾼다(확인된 사실·다음에 할 일)', () => {
        const c = load({ AGENT_TASK_LONG_RUNNING_HANDOFF_FACTS_MAX_CHARS: '6000', AGENT_TASK_LONG_RUNNING_HANDOFF_TURN_MAX_CHARS: '1500' });
        expect(c.HANDOFF_FACTS_MAX_CHARS).toBe(6000);
        expect(c.HANDOFF_TURN_MAX_CHARS).toBe(1500);
        expect(load({ AGENT_TASK_LONG_RUNNING_HANDOFF_FACTS_MAX_CHARS: 'abc' }).HANDOFF_FACTS_MAX_CHARS).toBe(4000);
    });

    it('인계 턴 제한 시간: 기본 240초(실측 46~180초), 환경변수로 바꾼다', () => {
        expect(load({}).HANDOFF_TURN_TIMEOUT_MS).toBe(240_000);
        expect(load({ AGENT_TASK_LONG_RUNNING_HANDOFF_TURN_TIMEOUT_MS: '300000' }).HANDOFF_TURN_TIMEOUT_MS).toBe(300_000);
    });

    it('기본값에서 인계 턴 제한 시간보다 먼저 끊는 요청 상한이 없다 — 에이전트 턴 SDK timeout(파생)·LLM 전송 상한이 더 길다', () => {
        const handoff = load({}).HANDOFF_TURN_TIMEOUT_MS;
        const { AGENT_TASK_LIMITS } = require('../runtime-limits') as typeof import('../runtime-limits');
        const { LLM_TIMEOUT_MAX_MS } = require('../timeouts') as typeof import('../timeouts');
        // role-client.chatTurnWithRoleFallback 은 클라이언트를 timeout=SCHEDULE_TOTAL_TIMEOUT_MS 로 파생해 부른다(LLM_TIMEOUT 120초가 아니다)
        expect(AGENT_TASK_LIMITS.SCHEDULE_TOTAL_TIMEOUT_MS).toBeGreaterThan(handoff);
        // llm-fetch 공유 전송의 헤더·본문 대기 상한은 이 값들 중 큰 것 이상이다
        expect(LLM_TIMEOUT_MAX_MS).toBeGreaterThan(handoff);
    });

    it('환경변수로 켜고 값을 바꾼다; 비율은 0.5~0.99 로 가둔다', () => {
        const c = load({ AGENT_TASK_LONG_RUNNING: 'true', AGENT_TASK_LONG_RUNNING_DEFAULT_MS: '3600000', AGENT_TASK_LONG_RUNNING_CONTINUE_AT_RATIO: '1.5' });
        expect(c.ENABLED).toBe(true);
        expect(c.DEFAULT_MS).toBe(3_600_000);
        expect(c.CONTINUE_AT_RATIO).toBe(0.99);
    });
});
