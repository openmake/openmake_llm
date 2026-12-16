/**
 * vision.describe / vision.ocr 실행기 — 요청 body·system prompt 출처·길이 상한 절단 (2026-12-16, #2599 후속).
 *
 *  - 생각 끄기: 로컬은 늘(text·media-analyze 와 같이), 외부는 프로필이 끄는 방법(chatTemplateThinkingOff)을 선언한 모델만.
 *    선언 없는 외부 모델(gpt-oss 포함)의 body 는 종전과 한 글자도 같다.
 *  - system prompt: 실행 문맥의 호출별 프롬프트(ctx.systemPrompt)가 있으면 그것, 없으면 capability 기본. 계획 JSON 으로는 들어올 수 없다.
 *  - finish_reason=length 는 truncated 로 올린다 — 본문이 비었으면 종전처럼 실패.
 * 공급자 호출(callJson)만 가로채고 응답 해석(extractChatText·extractFinishReason)은 실제 것을 쓴다.
 */
const callJson = jest.fn();
jest.mock('../http-call', () => ({ ...jest.requireActual('../http-call'), callJson: (...args: unknown[]) => callJson(...args) }));
jest.mock('../capability-resolver', () => ({ resolveCapabilityTarget: jest.fn(), CapabilityUnavailableError: class extends Error {} }));
jest.mock('../media-io', () => ({
    loadAttachment: async () => ({ bytes: Buffer.from('png'), mime: 'image/png', name: 'a.png', dataUrl: 'data:image/png;base64,cG5n' }),
}));

import { visionExecutor } from '../executors/vision';
import { validatePlan, PLAN_JSON_SCHEMA } from '../plan-schema';
import { CAPABILITY_LIMITS } from '../../../config/capabilities';
import { resetModelProfileCache } from '../../../config/model-profiles';
import { getVisionBridgeSystemPrompt } from '../../../prompts/vision-bridge';
import { getOcrSystemPrompt } from '../../../prompts/svc-orchestrator-executors';
import { planJsonSchemaFor } from '../../../capability-contract/plan-schema';
import { ensureLegacyCapabilityBridge, resetLegacyCapabilityBridgeForTest } from '../../../addon-host/legacy-capability-bridge';
import { resetCapabilityRuntimeForTest, snapshotForExecution } from '../../../runtime-ports/capability-runtime';
import type { PlanTask } from '../plan-schema';
import type { ExecContext } from '../types';

interface Target { fullId: string; providerId: string; model: string; params: Record<string, string> }
/** 로컬 — 요청 model 은 로컬 태그 */
const local = (tag: string): Target => ({ fullId: tag, providerId: 'local-llm', model: tag, params: {} });
/** 외부 게이트웨이 경유 — 요청 model 은 `<provider>/<model>`, fullId 는 `<provider>:<model>` (capability-resolver) */
const viaGateway = (providerId: string, modelId: string): Target => ({ fullId: `${providerId}:${modelId}`, providerId, model: `${providerId}/${modelId}`, params: {} });
/** 외부 직결 — 요청 model 은 bare id */
const direct = (providerId: string, modelId: string): Target => ({ fullId: `${providerId}:${modelId}`, providerId, model: modelId, params: {} });

const task = (capability = 'vision.describe', instruction = '3번째 마디의 음표'): PlanTask =>
    ({ id: 't1', capability, instruction, text: '', attachments: ['a1'], refs: [], dependsOn: [], extra: {} }) as unknown as PlanTask;
const ctx = (tgt: Target, over: Partial<ExecContext> = {}): ExecContext => ({
    lang: 'ko', userMessage: 'u', results: new Map(),
    attachments: new Map([['a1', { id: 'a1', kind: 'image', name: 'a.png', mime: 'image/png', base64: 'data:image/png;base64,cG5n' }]]),
    targets: new Map([['t1', tgt as never]]),
    ...over,
});
const sentBody = (): Record<string, unknown> => callJson.mock.calls[0][1].body;
const sentSystem = (): unknown => (sentBody().messages as Array<{ role: string; content: unknown }>).find((m) => m.role === 'system')?.content;

/** 이 변경 전 실행기가 보내던 body 를 그대로 다시 만든 것 — 선언 없는 외부 모델은 이것과 한 글자도 같아야 한다 */
const legacyBody = (tgt: Target, system: string, instruction = '3번째 마디의 음표'): string => JSON.stringify({
    model: tgt.model,
    messages: [
        { role: 'system', content: system },
        { role: 'user', content: [{ type: 'text', text: instruction }, { type: 'image_url', image_url: { url: 'data:image/png;base64,cG5n' } }] },
    ],
    max_tokens: CAPABILITY_LIMITS.VISION_MAX_TOKENS,
    stream: false,
});

const ENV_KEYS = ['LLM_MODEL_PROFILES_JSON', 'LLM_REASONING_EFFORTS_JSON', 'LLM_ENABLE_REASONING_EFFORT', 'LLM_DISABLE_THINKING_BY_DEFAULT'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
    for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    resetModelProfileCache();
    callJson.mockReset().mockResolvedValue({ choices: [{ message: { content: '마디 3: 도 레 미' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
});
afterEach(() => {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    resetModelProfileCache();
});

describe('visionExecutor — 생각 끄기(실제 라우팅된 대상 기준)', () => {
    it('로컬 — text·media-analyze 와 같이 enable_thinking=false 를 싣는다', async () => {
        await visionExecutor(task(), ctx(local('test-vlm')));
        expect(sentBody().chat_template_kwargs).toEqual({ enable_thinking: false });
        expect(sentBody().model).toBe('test-vlm');
    });

    it('외부 + 프로필 선언(hasa:qwen4-35b-a3b) — 게이트웨이 경유·직결 모두 enable_thinking=false 를 싣는다', async () => {
        for (const tgt of [viaGateway('hasa', 'qwen4-35b-a3b'), direct('hasa', 'qwen4-35b-a3b')]) {
            callJson.mockClear();
            await visionExecutor(task(), ctx(tgt));
            expect(sentBody().chat_template_kwargs).toEqual({ enable_thinking: false });
            expect(sentBody().reasoning_effort).toBeUndefined();
            // 그 밖의 body 는 종전 그대로 — 끝에 그 한 필드만 더해진다
            expect(JSON.stringify(sentBody())).toBe(`${legacyBody(tgt, getVisionBridgeSystemPrompt('ko')).slice(0, -1)},"chat_template_kwargs":{"enable_thinking":false}}`);
        }
    });

    it('외부 + 선언 없음 — body 가 종전과 한 글자도 같다(gpt-oss 의 reasoning_effort 하향도 얹지 않는다, 강도 env 를 켜도)', async () => {
        process.env.LLM_ENABLE_REASONING_EFFORT = 'true';
        process.env.LLM_DISABLE_THINKING_BY_DEFAULT = 'true';
        const undeclared = [
            viaGateway('hasa', 'gpt-oss-120b'), direct('hasa', 'gpt-oss-120b'),
            viaGateway('openrouter', 'openai/gpt-4o'),
            viaGateway('openrouter', 'qwen4-35b-a3b'), // 같은 이름이라도 선언한 공급사가 아니면 새지 않는다
        ];
        for (const tgt of undeclared) {
            callJson.mockClear();
            await visionExecutor(task(), ctx(tgt));
            expect(JSON.stringify(sentBody())).toBe(legacyBody(tgt, getVisionBridgeSystemPrompt('ko')));
        }
    });
});

describe('visionExecutor — system prompt 출처', () => {
    it('실행 문맥의 호출별 프롬프트가 있으면 그것을 쓴다(capability 와 무관)', async () => {
        await visionExecutor(task(), ctx(local('test-vlm'), { systemPrompt: 'CALLER PROMPT' }));
        expect(sentSystem()).toBe('CALLER PROMPT');
    });

    it('없으면 종전 기본 — describe 는 채팅 브리지, ocr 은 OCR 프롬프트(문구는 그대로)', async () => {
        await visionExecutor(task('vision.describe'), ctx(local('test-vlm')));
        expect(sentSystem()).toBe(getVisionBridgeSystemPrompt('ko'));
        callJson.mockClear();
        await visionExecutor(task('vision.ocr'), ctx(local('test-vlm'), { lang: 'en' }));
        expect(sentSystem()).toBe(getOcrSystemPrompt('en'));
    });

    it('계획 JSON 으로는 들어올 수 없다 — 계획 스키마에 없고, validatePlan 이 실행 문맥으로 옮기지 않아 실행기는 기본 프롬프트를 쓴다', async () => {
        resetCapabilityRuntimeForTest(); resetLegacyCapabilityBridgeForTest(); ensureLegacyCapabilityBridge();
        try {
            const snap = snapshotForExecution();
            expect(JSON.stringify(planJsonSchemaFor(snap))).not.toMatch(/system_?prompt/i);
            expect(JSON.stringify(PLAN_JSON_SCHEMA)).not.toMatch(/system_?prompt/i);
            const v = validatePlan({
                complexity: 'multi',
                tasks: [{
                    id: 't1', capability: 'vision.describe', systemPrompt: 'INJECTED-TOP',
                    input: { instruction: '3번째 마디의 음표', attachments: ['a1'], systemPrompt: 'INJECTED-INPUT', system_prompt: 'INJECTED-SNAKE' },
                }],
            }, new Set(['a1']), snap.plannable);
            if (!v.ok) throw new Error(v.reason);
            const planned = v.plan.tasks[0];
            expect(planned).not.toHaveProperty('systemPrompt');
            await visionExecutor(planned, ctx(local('test-vlm')));
            expect(sentSystem()).toBe(getVisionBridgeSystemPrompt('ko'));
            expect(JSON.stringify(sentBody())).not.toContain('INJECTED');
        } finally {
            resetCapabilityRuntimeForTest(); resetLegacyCapabilityBridgeForTest();
        }
    });
});

describe('visionExecutor — 길이 상한 절단(finish_reason=length)', () => {
    it('잘렸으면 truncated:true, 본문은 그대로 돌려준다', async () => {
        callJson.mockResolvedValueOnce({ choices: [{ message: { content: '마디 1: 도 레' }, finish_reason: 'length' }] });
        const out = await visionExecutor(task(), ctx(local('test-vlm')));
        expect(out).toMatchObject({ ok: true, text: '마디 1: 도 레', truncated: true });
    });

    it('정상 종료(stop)·finish_reason 없음 — truncated 필드가 없다', async () => {
        expect(await visionExecutor(task(), ctx(local('test-vlm')))).not.toHaveProperty('truncated');
        callJson.mockResolvedValueOnce({ choices: [{ message: { content: '기록' } }] });
        expect(await visionExecutor(task(), ctx(local('test-vlm')))).not.toHaveProperty('truncated');
    });

    it('본문이 비고 잘렸으면 종전처럼 실패(빈 응답)', async () => {
        callJson.mockResolvedValueOnce({ choices: [{ message: { content: '' }, finish_reason: 'length' }] });
        await expect(visionExecutor(task(), ctx(local('test-vlm')))).rejects.toThrow('빈 응답');
    });
});
