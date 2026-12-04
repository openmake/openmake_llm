import { LEGACY_SCHEMA } from '../legacy-schema';

describe('LEGACY_SCHEMA', () => {
    // 부팅은 매번 스키마를 다시 돌린다 — 지운 표가 남아 있으면 다음 부팅에 빈 표로 되살아난다(090 의 교훈).
    it('does not create the custom_agents table dropped by migration 222, nor reference it', () => {
        expect(LEGACY_SCHEMA).not.toMatch(/\bcustom_agents\b/);
    });

    // 002-schema 와 같게 — 피드백은 시스템·add-on 에이전트 id 를 그대로 싣는다(099).
    it('keeps agent_feedback.agent_id free of a foreign key', () => {
        const agentFeedback = /CREATE TABLE IF NOT EXISTS agent_feedback \(([\s\S]*?)\n\);/.exec(LEGACY_SCHEMA);
        expect(agentFeedback).not.toBeNull();
        expect(agentFeedback?.[1]).toMatch(/^\s*agent_id TEXT NOT NULL,$/m);
    });
});
