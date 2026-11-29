/**
 * agent-resolver 결정적 라우팅 (캐시 → URL 단독 → 키워드) 검증. LLM 호출은 없다(2026-11-29 제거).
 */
jest.mock('../../../config/routing-config', () => ({
    ...jest.requireActual('../../../config/routing-config'),
    AGENT_URL_DOMAIN_HINTS: { 'law.example': 'legal-expert', 'gone.example': 'missing-agent' },
}));

import { resolveAgent } from '../agent-resolver';
import { routeToAgent } from '../../../agents';
import { getCacheSystem } from '../../../cache';

jest.mock('../../../agents', () => {
    const known = ['general', 'coder', 'legal-expert'];
    return {
        routeToAgent: jest.fn(),
        getAgentSystemMessage: jest.fn().mockResolvedValue({ prompt: 'SYS', skillNames: [] }),
        getAgentById: jest.fn((id: string) => known.includes(id) ? { id, category: 'c', name: id, emoji: '🤖' } : null),
        detectPhase: jest.fn(() => 'planning'),
        AGENTS: new Proxy({}, { get: (_t, id) => ({ id, name: String(id), emoji: '🤖' }) }),
    };
});

const mockRouteToAgent = routeToAgent as jest.Mock;

function keywordResult(agent: string, confidence: number) {
    return { primaryAgent: agent, category: 'c', phase: 'planning', reason: '키워드 매칭', confidence, matchedKeywords: [] };
}

describe('agent-resolver', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        getCacheSystem().clear();
    });

    it.each([['coder', 0.8], ['coder', 0.1], ['general', 0.3]])('키워드 결과를 그대로 쓴다: %s (%d)', async (agent, confidence) => {
        mockRouteToAgent.mockResolvedValue(keywordResult(agent, confidence));
        const r = await resolveAgent('파이썬 데코레이터', 'u1', 'ko');
        expect(r.agentSelection.primaryAgent).toBe(agent);
        expect(r.agentSelection.confidence).toBe(confidence);
        expect(r.agentSelection.reason).toMatch(/^\[Keyword\]/);
    });

    it('같은 질문은 캐시를 쓴다', async () => {
        mockRouteToAgent.mockResolvedValue(keywordResult('coder', 0.5));
        await resolveAgent('같은 질문', 'u1', 'ko');
        const r = await resolveAgent('같은 질문', 'u1', 'ko');
        expect(r.agentSelection.reason).toMatch(/^\[Cache\]/);
        expect(mockRouteToAgent).toHaveBeenCalledTimes(1);
    });

    it('사라진 에이전트를 가리키는 캐시는 무시한다', async () => {
        getCacheSystem().setRoutingResult('옛 캐시', 'missing-agent', 0.9);
        mockRouteToAgent.mockResolvedValue(keywordResult('coder', 0.9));
        const r = await resolveAgent('옛 캐시', 'u1', 'ko');
        expect(r.agentSelection.primaryAgent).toBe('coder');
    });

    it.each([
        ['https://brunch.co.kr/@x/1', 'general'],
        ['https://www.law.example/a', 'legal-expert'],
        ['https://open.law.example/x', 'legal-expert'],
        ['https://gone.example/x', 'general'],
    ])('URL 단독 %s → %s (키워드 라우팅 없이)', async (url, agent) => {
        const r = await resolveAgent(url, 'u1', 'ko');
        expect(r.agentSelection.primaryAgent).toBe(agent);
        expect(r.agentSelection.reason).toMatch(/^\[URL-only\]/);
        expect(mockRouteToAgent).not.toHaveBeenCalled();
    });

    it('URL 에 설명이 붙으면 키워드로 라우팅한다', async () => {
        mockRouteToAgent.mockResolvedValue(keywordResult('coder', 0.5));
        const r = await resolveAgent('https://brunch.co.kr/@x/1 이 글 요약해줘', 'u1', 'ko');
        expect(r.agentSelection.primaryAgent).toBe('coder');
    });
});
