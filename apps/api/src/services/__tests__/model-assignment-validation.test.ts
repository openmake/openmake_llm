/**
 * model-assignment-validation — 로컬 태그 검증 오류 메시지 상한.
 * 게이트웨이 /v1/models 엔 외부 `provider/model` 항목이 수백 개 섞여 있어
 * 전부 실으면 400 본문이 수십 KB 가 되던 결함(2026-09-16) 회귀 방지.
 */
const listModels = jest.fn();
const mockRoutes = { llmGatewayProviders: [] as string[], llmBaseUrl: 'http://localhost:13401' };
jest.mock('../../config', () => ({ ...jest.requireActual('../../config'), getConfig: () => mockRoutes }));

jest.mock('../../llm', () => ({
    createClient: () => ({ listModels }),
}));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
const keysRepo = { getByUserAndProvider: jest.fn(), decryptKey: jest.fn() };
jest.mock('../../data/repositories/external-keys-repo', () => ({
    ExternalKeysRepository: jest.fn().mockImplementation(() => keysRepo),
}));

const serverKeysRepo = { get: jest.fn(), decryptKey: jest.fn() };
jest.mock('../../data/repositories/server-external-keys-repo', () => ({
    ServerExternalKeysRepository: jest.fn().mockImplementation(() => serverKeysRepo),
}));

const streamChat = jest.fn();
jest.mock('../../providers/provider-router', () => ({
    createExternalProviderInstance: () => ({ streamChat }),
    buildOAuthSessionPersist: jest.fn(),
}));

import { validateModelAssignment, toolContractReason, CUSTOM_AGENT_TOOL_SLOT } from '../model-assignment-validation';
import { keyRefOf, observe, resetToolEvidenceForTest, CHAT_COMPLETIONS_PATH } from '../external-tool-evidence';
import { EXTERNAL_PROVIDER_CATALOG } from '../../config/external-providers';
import { mapOpenAIError } from '../../providers/openai-compat-errors';
import { ProviderError } from '../../providers/provider-errors';

describe('validateModelAssignment — 로컬 태그', () => {
    beforeEach(() => listModels.mockReset());

    it('없는 로컬 태그: 외부 provider/model 항목은 빼고 로컬 태그만 상한(10)까지 안내', async () => {
        const local = Array.from({ length: 12 }, (_, i) => ({ name: `local-${i}` }));
        const external = Array.from({ length: 300 }, (_, i) => ({ name: `openrouter/vendor/model-${i}` }));
        listModels.mockResolvedValue({ models: [...local, ...external, { name: 'nvidia/*' }] });

        const refusal = await validateModelAssignment('3', 'local-llm:nope');
        expect(refusal!.details).toEqual({ reason: 'MODEL_NOT_SERVED' });
        const reason = refusal!.message;
        expect(reason).toContain("'nope'");
        expect(reason).toContain('local-0');
        expect(reason).toContain('local-9');
        expect(reason).not.toContain('local-10');
        expect(reason).toContain('외 2개');
        expect(reason).not.toContain('openrouter/');
        expect(reason.length).toBeLessThan(400);
    });

    it('존재하는 로컬 태그는 통과', async () => {
        listModels.mockResolvedValue({ models: [{ name: 'retired-chat-model' }, { name: 'bai/*' }] });
        expect(await validateModelAssignment('3', 'local-llm:retired-chat-model')).toBeNull();
    });

    it('LLM 서버 무응답이면 fail-open', async () => {
        listModels.mockRejectedValue(new Error('ECONNREFUSED'));
        expect(await validateModelAssignment('3', 'local-llm:anything')).toBeNull();
    });
});

describe('validateModelAssignment — 외부 키 켜짐 여부', () => {
    beforeEach(() => { keysRepo.getByUserAndProvider.mockReset(); keysRepo.decryptKey.mockReset(); });

    it('꺼진 키 → "꺼져 있습니다" 로 거부, 복호화·실호출하지 않는다', async () => {
        keysRepo.getByUserAndProvider.mockResolvedValue({ isActive: true, enabled: false, authMethod: 'api_key', baseUrl: null });
        expect(await validateModelAssignment('3', 'gemini:gemini-x')).toEqual({ message: "'gemini' API 키가 꺼져 있습니다", details: { reason: 'CAPABILITY_KEY_INACTIVE', provider: 'gemini', keyOwner: 'user' } });
        expect(keysRepo.getByUserAndProvider).toHaveBeenCalledWith('3', 'gemini', { includeDisabled: true });
        expect(keysRepo.decryptKey).not.toHaveBeenCalled();
    });

    it('미등록 키 → 종전 문구', async () => {
        keysRepo.getByUserAndProvider.mockResolvedValue(null);
        expect(await validateModelAssignment('3', 'gemini:gemini-x')).toEqual({ message: "'gemini' API 키를 먼저 등록하세요", details: { reason: 'CAPABILITY_KEY_MISSING', provider: 'gemini', keyOwner: 'user' } });
    });
});

describe('validateModelAssignment — 실호출 확인', () => {
    beforeEach(() => {
        streamChat.mockReset();
        keysRepo.getByUserAndProvider.mockReset().mockResolvedValue({ isActive: true, enabled: true, authMethod: 'api_key', baseUrl: null });
        keysRepo.decryptKey.mockReset().mockResolvedValue('k');
    });
    afterEach(() => jest.useRealTimers());

    it('시간 안에 응답이 없으면 "호출 중단" 대신 응답하지 않았다고 알린다', async () => {
        jest.useFakeTimers();
        streamChat.mockImplementation((req: { abortSignal: AbortSignal }) => new Promise((_, reject) => {
            req.abortSignal.addEventListener('abort', () => reject(new Error('OpenAI 호환 호출 중단')));
        }));
        const result = validateModelAssignment('3', 'nvidia:z-ai/slow');
        await jest.advanceTimersByTimeAsync(20_000);
        const refusal = await result;
        expect(refusal!.details).toEqual({ reason: 'MODEL_TIMEOUT', provider: 'nvidia', timeoutSeconds: 20 });
        const reason = refusal!.message;
        expect(reason).toContain("'nvidia:z-ai/slow'");
        expect(reason).toContain('초 안에 응답하지 않아');
        expect(reason).not.toContain('호출 중단');
    });

    it('다른 오류는 그 사유를 그대로 알린다', async () => {
        streamChat.mockRejectedValue(new Error('404 model not found'));
        expect(await validateModelAssignment('3', 'nvidia:gone')).toEqual({ message: expect.stringContaining('404 model not found'), details: { reason: 'MODEL_CALL_FAILED', provider: 'nvidia', keyOwner: 'user', detail: '404 model not found' } });
    });

    it('게이트웨이 표시에 밀려 이유가 잘리지 않는다', async () => {
        streamChat.mockRejectedValue(new Error(
            'OpenAI 호환 인증 실패: 403 litellm.APIError: APIError: OpenAIException - Error code: 403 - '
            + "{'error': {'code': 'model_access_denied', 'message': '이 키로는 이 모델을 쓸 수 없습니다'}}"
            + "\n\nLiteLLM: model group 'hasa/gone' failed with the error above. No fallback was attempted.\n",
        ));
        const reason = (await validateModelAssignment('3', 'hasa:gone'))!.message;
        expect(reason).toContain('OpenAI 호환 인증 실패: 403 Error code: 403');
        expect(reason).toContain('이 키로는 이 모델을 쓸 수 없습니다');
        expect(reason).not.toMatch(/litellm/i);
    });

    it('detail 은 공급자가 준 글만 — 우리가 붙인 한국어 머리말은 message 에만 있다', async () => {
        streamChat.mockRejectedValue(mapOpenAIError(Object.assign(new Error('401 Incorrect API key provided'), { status: 401 })));
        const refused = (await validateModelAssignment('3', 'nvidia:x'))!;
        expect(refused.message).toContain('OpenAI 호환 인증 실패: 401 Incorrect API key provided');
        expect(refused.details).toMatchObject({ detail: '401 Incorrect API key provided' });
    });

    it('공급자의 글이 없는 오류면 detail 도 없다', async () => {
        streamChat.mockRejectedValue(new ProviderError('INVALID_API_KEY', '토큰 갱신 실패 — 재로그인이 필요합니다'));
        const refused = (await validateModelAssignment('3', 'nvidia:x'))!;
        expect(refused.message).toContain('재로그인이 필요합니다');
        expect(refused.details).toEqual({ reason: 'MODEL_CALL_FAILED', provider: 'nvidia', keyOwner: 'user' });
    });

    it('응답하면 통과', async () => {
        streamChat.mockResolvedValue({ content: 'pong' });
        expect(await validateModelAssignment('3', 'nvidia:ok')).toBeNull();
    });
});

describe('toolContractReason — 도구 필수 슬롯 배정 보호(외부 하네스 P1 R6)', () => {
    const P = EXTERNAL_PROVIDER_CATALOG.find((p) => p.sdkType === 'openai-compatible')!;
    const fullId = `${P.id}:synthetic-model`;
    const USER_KEY = 'sk-synthetic-user';
    const SERVER_KEY = 'sk-synthetic-server';
    const ENV = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_TOOL_REQUIRED_SLOTS'] as const;
    const saved: Record<string, string | undefined> = {};
    const unsupportedFor = (owner: string, key: string) => {
        observe({ owner, keyRef: keyRefOf({ key }), fullId, endpoint: P.defaultBaseUrl, pathVersion: CHAT_COMPLETIONS_PATH, via: 'direct', stream: false, choice: 'implicit-auto' }, 'unsupported', Date.now());
    };

    beforeEach(() => {
        for (const k of ENV) saved[k] = process.env[k];
        process.env.EXTERNAL_TOOL_POLICY = 'enforce';
        process.env.EXTERNAL_TOOL_REQUIRED_SLOTS = `agent,${CUSTOM_AGENT_TOOL_SLOT}`;
        resetToolEvidenceForTest();
        keysRepo.getByUserAndProvider.mockReset().mockResolvedValue({ enabled: true, authMethod: 'api_key', baseUrl: null });
        keysRepo.decryptKey.mockReset().mockResolvedValue(USER_KEY);
        serverKeysRepo.get.mockReset().mockResolvedValue({ isActive: true, baseUrl: null });
        serverKeysRepo.decryptKey.mockReset().mockResolvedValue(SERVER_KEY);
    });
    afterEach(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

    it('게이트웨이 경유 provider 는 직결 판정은 무시하고 게이트웨이에서 확인한 같은 소유자의 판정만 적용한다', async () => {
        mockRoutes.llmGatewayProviders = [P.id];
        try {
            const input = { slot: 'agent', fullId, owner: { userId: '3' } };
            unsupportedFor('user:3', USER_KEY);
            expect(await toolContractReason(input)).toBeNull();
            observe({ owner: 'user:3', keyRef: keyRefOf({ key: USER_KEY }), fullId,
                endpoint: mockRoutes.llmBaseUrl + '#' + P.id, pathVersion: CHAT_COMPLETIONS_PATH,
                via: 'gateway', stream: false, choice: 'implicit-auto' }, 'unsupported', Date.now());
            expect((await toolContractReason(input))!.message).toContain(fullId);
            expect(await toolContractReason({ ...input, owner: 'global' })).toBeNull();
        } finally { mockRoutes.llmGatewayProviders = []; }
    });

    it('사용자: 같은 경로에서 미지원이 관찰된 외부 모델의 신규 배정만 사유·대안과 함께 거절', async () => {
        unsupportedFor('user:3', USER_KEY);
        const { message, details } = (await toolContractReason({ slot: 'agent', fullId, owner: { userId: '3' } }))!;
        expect(message).toContain(fullId);
        expect(message).toContain('다른 모델');
        expect(details).toEqual({ reason: 'TOOLS_UNSUPPORTED', provider: P.id, keyOwner: 'user' });
    });

    it('기존 설정 재저장(현재 값과 같음)은 통과', async () => {
        unsupportedFor('user:3', USER_KEY);
        expect(await toolContractReason({ slot: 'agent', fullId, owner: { userId: '3' }, current: async () => fullId })).toBeNull();
    });

    it('Custom Agent 슬롯도 운영자가 적었을 때만 같은 규칙', async () => {
        unsupportedFor('user:3', USER_KEY);
        expect(await toolContractReason({ slot: CUSTOM_AGENT_TOOL_SLOT, fullId, owner: { userId: '3' }, current: async () => null })).not.toBeNull();
        process.env.EXTERNAL_TOOL_REQUIRED_SLOTS = 'agent';
        expect(await toolContractReason({ slot: CUSTOM_AGENT_TOOL_SLOT, fullId, owner: { userId: '3' } })).toBeNull();
    });

    it('Planner·Judge 등 목록에 없는 슬롯, 판정 미확정, 내부 모델은 저장 성공', async () => {
        unsupportedFor('user:3', USER_KEY);
        expect(await toolContractReason({ slot: 'planner', fullId, owner: { userId: '3' } })).toBeNull();
        expect(await toolContractReason({ slot: 'judge', fullId, owner: { userId: '3' } })).toBeNull();
        expect(await toolContractReason({ slot: 'agent', fullId: `${P.id}:other-model`, owner: { userId: '3' } })).toBeNull();
        expect(await toolContractReason({ slot: 'agent', fullId: 'local-llm:qwen', owner: { userId: '3' } })).toBeNull();
    });

    it('다른 사용자·다른 키의 관찰은 빌려 쓰지 않는다', async () => {
        unsupportedFor('user:4', USER_KEY);
        expect(await toolContractReason({ slot: 'agent', fullId, owner: { userId: '3' } })).toBeNull();
        unsupportedFor('user:3', 'sk-synthetic-old-key');
        expect(await toolContractReason({ slot: 'agent', fullId, owner: { userId: '3' } })).toBeNull();
    });

    it('전역은 서버 공용 키 경로로만 본다 — 사용자 키 관찰과 섞이지 않는다', async () => {
        unsupportedFor('user:3', USER_KEY);
        expect(await toolContractReason({ slot: 'agent', fullId, owner: 'global' })).toBeNull();
        unsupportedFor('global', SERVER_KEY);
        expect(await toolContractReason({ slot: 'agent', fullId, owner: 'global' })).not.toBeNull();
        expect(keysRepo.decryptKey).not.toHaveBeenCalled();
    });

    it('off·observe 에서는 아무것도 막지 않고 키·현재 값도 읽지 않는다', async () => {
        unsupportedFor('user:3', USER_KEY);
        const current = jest.fn(async () => null);
        for (const mode of ['off', 'observe']) {
            process.env.EXTERNAL_TOOL_POLICY = mode;
            expect(await toolContractReason({ slot: 'agent', fullId, owner: { userId: '3' }, current })).toBeNull();
        }
        expect(current).not.toHaveBeenCalled();
        expect(keysRepo.decryptKey).not.toHaveBeenCalled();
    });
});
