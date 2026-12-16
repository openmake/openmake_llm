/**
 * 이미지 보기 도구 → 실제 실행 경계(runSingleCapabilityTask → preflight·capability-resolver → visionExecutor) 종단 시험.
 * 공급자 호출(callJson)만 가로채 요청 본문과 실행 대상을 본다.
 *  - 바이너리 왕복: 작업 폴더의 PNG 바이트가 한 바이트도 바뀌지 않고 요청의 image_url data URL 에 실린다(utf8 왕복 회귀 방지).
 *  - 내부 전용: 사용자가 외부 비전 모델을 배정했어도 내부(로컬) 대상으로만 부르고, 내부 배정이 없으면 공급자 호출 0.
 *  - TaskRuntime: 두 도구가 한 번씩만 있고, 작업 취소 signal·내부 전용·토큰 합산이 도구 실행까지 이어진다.
 */
const mockConfig = { llmBaseUrl: 'http://gw', llmApiKey: 'master', llmGatewayProviders: ['openrouter'] };
jest.mock('../../../config', () => ({ getConfig: () => mockConfig }));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}), getUnifiedDatabase: () => ({ getPool: () => ({}) }) }));
const mockDefaults: { describe: string | undefined } = { describe: 'local-llm:test-vlm' };
jest.mock('../../../config/capabilities', () => {
    const actual = jest.requireActual('../../../config/capabilities');
    return {
        ...actual,
        get CAPABILITY_DEFAULTS() { return { ...actual.CAPABILITY_DEFAULTS, 'vision.describe': mockDefaults.describe, 'vision.ocr': mockDefaults.describe }; },
    };
});
/** 사용자 배정(scope=userId) — 테스트마다 바꾼다. 전역 배정은 없다. */
const mockAssign: { user: string | null } = { user: null };
jest.mock('../../../data/repositories/capability-models-repo', () => ({
    CapabilityModelsRepository: class {
        get = async (_scope: string, capability: string) => (mockAssign.user ? { scope: 'u1', capability, fullId: mockAssign.user, params: {}, updatedAt: new Date() } : null);
        listGlobal = async () => [];
    },
}));
jest.mock('../../../data/repositories/external-keys-repo', () => ({
    ExternalKeysRepository: class {
        getByUserAndProvider = async () => ({ enabled: true, isActive: true, authMethod: 'api_key', baseUrl: null });
        decryptKey = async () => 'sk-user';
    },
}));
jest.mock('../../../llm/user-quota', () => ({ checkUserQuota: async () => undefined, recordUserUsage: async () => undefined, reserveUserQuota: async () => null, settleUserQuota: async () => undefined }));
jest.mock('../../../data/repositories/orchestrator-runs-repo', () => ({ OrchestratorRunsRepository: class { insert = async () => undefined; } }));
jest.mock('../../../data/repositories/orchestrator-jobs-repo', () => ({ OrchestratorJobsRepository: class { listRecent = async () => []; } }));
jest.mock('../../cost/cost-ledger-service', () => ({ recordLlmCost: () => undefined, recordCost: () => undefined }));
jest.mock('../../cost/byok-usage', () => ({ recordByokCallUsage: async () => undefined }));
jest.mock('../../addon/addon-state', () => ({
    readAddonStateStrict: async () => ({ known: true, registered: true, state: 'enabled', desiredState: 'enabled', stateRevision: 1, lastFailureCode: null }),
    ensureAddonStates: async () => undefined, isAddonEnabledSync: () => true, clearAddonStateCache: () => undefined,
}));
const mockCallJson = jest.fn();
jest.mock('../../orchestrator/http-call', () => ({ ...jest.requireActual('../../orchestrator/http-call'), callJson: (...a: unknown[]) => mockCallJson(...a) }));

import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { TaskSandbox } from '../sandbox';
import { TaskRuntime } from '../runtime';
import { getTaskSandboxConfig } from '../../../config/task-sandbox';
import { clearGlobalCapabilityCache } from '../../orchestrator/capability-resolver';
import { resetCapabilityRuntimeForTest } from '../../../runtime-ports/capability-runtime';
import { ensureLegacyCapabilityBridge, resetLegacyCapabilityBridgeForTest } from '../../../addon-host/legacy-capability-bridge';
import { __setChatTurnIntegrationsForTest } from '../../chat-service/turn-integrations';
import type { CapabilityTarget } from '../../orchestrator/capability-resolver';
import { getAnalyzeImageSystemPrompt, getVisionTruncatedNote } from '../../../prompts/agent-task-vision';
import { getVisionBridgeSystemPrompt } from '../../../prompts/vision-bridge';
import { getOcrSystemPrompt } from '../../../prompts/svc-orchestrator-executors';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(Array.from({ length: 256 }, (_, i) => i))]);

interface SentBody { model: string; messages: Array<{ role: string; content: unknown }> }
const sentImageUrl = (callIdx = 0): string => {
    const body = (mockCallJson.mock.calls[callIdx][1] as { body: SentBody }).body;
    const user = body.messages.find((m) => m.role === 'user');
    const block = (user?.content as Array<{ type: string; image_url?: { url: string } }>).find((b) => b.type === 'image_url');
    return block?.image_url?.url ?? '';
};
const sentTarget = (callIdx = 0): CapabilityTarget => mockCallJson.mock.calls[callIdx][0] as CapabilityTarget;
const sentSystem = (callIdx = 0): unknown => (mockCallJson.mock.calls[callIdx][1] as { body: SentBody }).body.messages.find((m) => m.role === 'system')?.content;

describe('이미지 보기 도구 종단(실행 경계 포함)', () => {
    let base: string;
    let sb: TaskSandbox;

    beforeAll(() => __setChatTurnIntegrationsForTest([]));
    afterAll(() => __setChatTurnIntegrationsForTest(null));

    beforeEach(async () => {
        base = await mkdtemp(join(tmpdir(), 'omk-vision-e2e-'));
        sb = new TaskSandbox('task-vision-e2e', { ...getTaskSandboxConfig(), workspaceRoot: base });
        await mkdir(join(sb.localWorkdir, 'slides'), { recursive: true });
        await writeFile(join(sb.localWorkdir, 'slides/1.png'), PNG);
        resetCapabilityRuntimeForTest(); resetLegacyCapabilityBridgeForTest(); ensureLegacyCapabilityBridge();
        clearGlobalCapabilityCache();
        mockAssign.user = null;
        mockDefaults.describe = 'local-llm:test-vlm';
        mockCallJson.mockReset();
        mockCallJson.mockResolvedValue({ choices: [{ message: { content: '슬라이드 1: 제목 "악보"' } }], usage: { prompt_tokens: 300, completion_tokens: 40 } });
    });
    afterEach(async () => { await rm(base, { recursive: true, force: true }); });

    const runtime = (cfg: Partial<ReturnType<typeof getTaskSandboxConfig>> = {}, onToolTokens?: (n: number) => void): TaskRuntime =>
        new TaskRuntime('task-vision-e2e', 'u1', { ...getTaskSandboxConfig(), approvalPolicy: 'none', ...cfg }, undefined, undefined, sb, '슬라이드를 확인해 줘', { onToolTokens });

    it('바이너리 왕복 — PNG 바이트가 한 바이트도 바뀌지 않고 요청의 data URL 에 실린다', async () => {
        const out = await runtime().executeTaskTool('analyze_image', { image_path: 'slides/1.png', question: '제목' });
        expect(out).toContain('슬라이드 1: 제목 "악보"');
        expect(mockCallJson).toHaveBeenCalledTimes(1);
        const url = sentImageUrl();
        expect(url.startsWith('data:image/png;base64,')).toBe(true);
        expect(Buffer.from(url.slice('data:image/png;base64,'.length), 'base64').equals(PNG)).toBe(true);
        expect(sentTarget().providerId).toBe('local-llm');
    });

    it('내부 전용 + 사용자가 외부 비전 모델 배정 — 외부 호출 0, 내부 모델로만 부른다', async () => {
        mockAssign.user = 'openrouter:openai/gpt-4o';
        const out = await runtime({ internalOnly: true }).executeTaskTool('analyze_image', { image_path: 'slides/1.png', question: '제목' });
        expect(out).toContain('슬라이드 1');
        expect(mockCallJson).toHaveBeenCalledTimes(1);
        expect(sentTarget().providerId).toBe('local-llm');
        expect(sentTarget().model).toBe('test-vlm');
        expect(mockCallJson.mock.calls.filter((c) => (c[0] as CapabilityTarget).providerId !== 'local-llm')).toHaveLength(0);
    });

    it('대조 — 내부 전용이 아니면 같은 외부 배정을 그대로 쓴다', async () => {
        mockAssign.user = 'openrouter:openai/gpt-4o';
        await runtime().executeTaskTool('analyze_image', { image_path: 'slides/1.png', question: '제목' });
        expect(sentTarget().providerId).toBe('openrouter');
    });

    it('내부 전용 + 내부 비전 모델 없음 — 외부로 보내지 않고 isError, 공급자 호출 0', async () => {
        mockAssign.user = 'openrouter:openai/gpt-4o';
        mockDefaults.describe = undefined;
        const out = await runtime({ internalOnly: true }).executeTaskTool('analyze_image', { image_path: 'slides/1.png', question: '제목' });
        expect(out).toMatch(/^Error: 비전 모델을 쓸 수 없습니다: .*내부 전용/);
        expect(mockCallJson).not.toHaveBeenCalled();
    });

    it('공급자가 빈 응답 — isError(성공처럼 보이지 않는다)', async () => {
        mockCallJson.mockResolvedValueOnce({ choices: [{ message: { content: '' } }] });
        const out = await runtime().executeTaskTool('vision_ocr', { image_path: 'slides/1.png' });
        expect(out).toMatch(/^Error: 비전 모델 호출이 실패했습니다: 빈 응답/);
    });

    it('system prompt — analyze_image 는 작업 전용 프롬프트가 실제 요청에 실리고, vision_ocr 은 기존 OCR 프롬프트(계획을 거치지 않는 실행 문맥 전달)', async () => {
        await runtime().executeTaskTool('analyze_image', { image_path: 'slides/1.png', question: '마디별 음표를 전부 나열' });
        expect(sentSystem()).toBe(getAnalyzeImageSystemPrompt('ko'));
        expect(sentSystem()).not.toBe(getVisionBridgeSystemPrompt('ko'));
        await runtime().executeTaskTool('vision_ocr', { image_path: 'slides/1.png' });
        expect(sentSystem(1)).toBe(getOcrSystemPrompt('ko'));
    });

    it('로컬 비전 모델 — 실제 요청에 enable_thinking=false 가 실린다', async () => {
        await runtime().executeTaskTool('vision_ocr', { image_path: 'slides/1.png' });
        expect(sentTarget().providerId).toBe('local-llm');
        expect((mockCallJson.mock.calls[0][1] as { body: Record<string, unknown> }).body.chat_template_kwargs).toEqual({ enable_thinking: false });
    });

    it('길이 상한에서 잘린 출력(finish_reason=length) — 기록 끝에 잘렸다는 한 줄이 붙는다', async () => {
        mockCallJson.mockResolvedValueOnce({ choices: [{ message: { content: '마디 1: 도 레' }, finish_reason: 'length' }], usage: { prompt_tokens: 300, completion_tokens: 1500 } });
        const out = await runtime().executeTaskTool('analyze_image', { image_path: 'slides/1.png', question: '마디별 음표' });
        expect(out).toContain('마디 1: 도 레');
        expect(out.endsWith(getVisionTruncatedNote('ko'))).toBe(true);
    });

    it('question 길이 — 계획 검증 상한(4,000자)까지는 실제로 부르고, 넘으면 공급자 호출 없이 질문을 줄이라고 안내', async () => {
        await runtime().executeTaskTool('analyze_image', { image_path: 'slides/1.png', question: 'x'.repeat(4000) });
        expect(mockCallJson).toHaveBeenCalledTimes(1);
        const out = await runtime().executeTaskTool('analyze_image', { image_path: 'slides/1.png', question: 'x'.repeat(4001) });
        expect(out).toMatch(/^Error: question 이 너무 깁니다.*질문을 줄여 다시 부르세요/);
        expect(mockCallJson).toHaveBeenCalledTimes(1);
    });

    it('작업 도구 목록에 두 도구가 한 번씩, 작업 취소 signal 이 공급자 호출까지 간다, 쓴 토큰은 작업 누적에 더한다', async () => {
        const onToolTokens = jest.fn();
        const rt = runtime({}, onToolTokens);
        const names = rt.getLLMTools().map((t) => t.function.name);
        expect(names.filter((n) => n === 'analyze_image')).toHaveLength(1);
        expect(names.filter((n) => n === 'vision_ocr')).toHaveLength(1);
        const ac = new AbortController();
        await rt.executeTaskTool('analyze_image', { image_path: 'slides/1.png', question: 'q' }, { signal: ac.signal });
        const sentSignal = (mockCallJson.mock.calls[0][1] as { signal?: AbortSignal }).signal;
        expect(sentSignal?.aborted).toBe(false);
        ac.abort();
        expect(sentSignal?.aborted).toBe(true); // 작업 signal 을 묶은 신호다
        expect(onToolTokens).toHaveBeenCalledWith(340);
    });
});
