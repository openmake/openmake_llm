/**
 * model-assignment-validation — 로컬 태그 검증 오류 메시지 상한.
 * 게이트웨이 /v1/models 엔 외부 `provider/model` 항목이 수백 개 섞여 있어
 * 전부 실으면 400 본문이 수십 KB 가 되던 결함(2026-09-16) 회귀 방지.
 */
const listModels = jest.fn();

jest.mock('../../llm', () => ({
    createClient: () => ({ listModels }),
}));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
const keysRepo = { getByUserAndProvider: jest.fn(), decryptKey: jest.fn() };
jest.mock('../../data/repositories/external-keys-repo', () => ({
    ExternalKeysRepository: jest.fn().mockImplementation(() => keysRepo),
}));

const streamChat = jest.fn();
jest.mock('../../providers/provider-router', () => ({
    createExternalProviderInstance: () => ({ streamChat }),
    buildOAuthSessionPersist: jest.fn(),
}));

import { validateModelAssignment } from '../model-assignment-validation';

describe('validateModelAssignment — 로컬 태그', () => {
    beforeEach(() => listModels.mockReset());

    it('없는 로컬 태그: 외부 provider/model 항목은 빼고 로컬 태그만 상한(10)까지 안내', async () => {
        const local = Array.from({ length: 12 }, (_, i) => ({ name: `local-${i}` }));
        const external = Array.from({ length: 300 }, (_, i) => ({ name: `openrouter/vendor/model-${i}` }));
        listModels.mockResolvedValue({ models: [...local, ...external, { name: 'nvidia/*' }] });

        const reason = await validateModelAssignment('3', 'local-llm:nope');
        expect(reason).toContain("'nope'");
        expect(reason).toContain('local-0');
        expect(reason).toContain('local-9');
        expect(reason).not.toContain('local-10');
        expect(reason).toContain('외 2개');
        expect(reason).not.toContain('openrouter/');
        expect(reason!.length).toBeLessThan(400);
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
        expect(await validateModelAssignment('3', 'gemini:gemini-x')).toBe("'gemini' API 키가 꺼져 있습니다");
        expect(keysRepo.getByUserAndProvider).toHaveBeenCalledWith('3', 'gemini', { includeDisabled: true });
        expect(keysRepo.decryptKey).not.toHaveBeenCalled();
    });

    it('미등록 키 → 종전 문구', async () => {
        keysRepo.getByUserAndProvider.mockResolvedValue(null);
        expect(await validateModelAssignment('3', 'gemini:gemini-x')).toBe("'gemini' API 키를 먼저 등록하세요");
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
        const reason = await result;
        expect(reason).toContain("'nvidia:z-ai/slow'");
        expect(reason).toContain('초 안에 응답하지 않아');
        expect(reason).not.toContain('호출 중단');
    });

    it('다른 오류는 그 사유를 그대로 알린다', async () => {
        streamChat.mockRejectedValue(new Error('404 model not found'));
        expect(await validateModelAssignment('3', 'nvidia:gone')).toContain('404 model not found');
    });

    it('게이트웨이 표시에 밀려 이유가 잘리지 않는다', async () => {
        streamChat.mockRejectedValue(new Error(
            'OpenAI 호환 인증 실패: 403 litellm.APIError: APIError: OpenAIException - Error code: 403 - '
            + "{'error': {'code': 'model_access_denied', 'message': '이 키로는 이 모델을 쓸 수 없습니다'}}"
            + "\n\nLiteLLM: model group 'hasa/gone' failed with the error above. No fallback was attempted.\n",
        ));
        const reason = await validateModelAssignment('3', 'hasa:gone');
        expect(reason).toContain('OpenAI 호환 인증 실패: 403 Error code: 403');
        expect(reason).toContain('이 키로는 이 모델을 쓸 수 없습니다');
        expect(reason).not.toMatch(/litellm/i);
    });

    it('응답하면 통과', async () => {
        streamChat.mockResolvedValue({ content: 'pong' });
        expect(await validateModelAssignment('3', 'nvidia:ok')).toBeNull();
    });
});
