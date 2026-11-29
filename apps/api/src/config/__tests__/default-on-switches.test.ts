/** 기본 켜짐(끄기 스위치만 남긴) 값 — env 가 없으면 켜지고 'false' 로만 꺼진다. */
const KEYS = [
    'AGENT_TASK_RECORD_FAIL_CLOSED', 'MODEL_HEALTH_ROUTING_ENABLED', 'SEARCH_SEMANTIC_RERANK_ENABLED', 'SEARCH_SEMANTIC_RERANK_SHADOW',
    'EXTENSION_SOURCE_POLICY_ENFORCED', 'EXTENSION_MCP_SERVER_POLICY_ENFORCED',
] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterAll(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    jest.resetModules();
});

function load(value: string | undefined): Record<string, boolean> {
    for (const k of KEYS) { if (value === undefined) delete process.env[k]; else process.env[k] = value; }
    jest.resetModules();
    const cfg = (require('../env') as typeof import('../env')).getConfig();
    const { AGENT_TASK_LIMITS } = require('../runtime-limits') as typeof import('../runtime-limits');
    const { MODEL_HEALTH_ROUTING } = require('../model-health-routing') as typeof import('../model-health-routing');
    return {
        recordFailClosed: AGENT_TASK_LIMITS.RECORD_FAIL_CLOSED,
        modelHealthRouting: MODEL_HEALTH_ROUTING.ENABLED,
        semanticRerank: cfg.searchSemanticRerankEnabled,
        sourcePolicy: cfg.extensionSourcePolicyEnforced,
        mcpServerPolicy: cfg.extensionMcpServerPolicyEnforced,
        rerankShadow: cfg.searchSemanticRerankShadow,
    };
}

it('값이 없으면 켜진다(셰도우 로깅만 꺼짐)', () => {
    expect(load(undefined)).toEqual({ recordFailClosed: true, modelHealthRouting: true, semanticRerank: true, sourcePolicy: true, mcpServerPolicy: true, rerankShadow: false });
});

it("'false' 면 꺼진다", () => {
    expect(Object.values(load('false')).every((v) => v === false)).toBe(true);
});

export {};
