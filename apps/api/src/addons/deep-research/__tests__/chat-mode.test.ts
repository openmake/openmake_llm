/**
 * 딥리서치 채팅 모드 — WS 요청의 modes 로 켜지고, 턴(요청·모델·토큰·진행)을 전략에 그대로 넘긴다.
 * 모드 모듈은 매니페스트 entry 로 실행 중에 불려 정적 import 그래프에 없다 — 이 파일이 그 모듈의 시험이다.
 */
const execute = jest.fn();
jest.mock('../strategy', () => ({
    DeepResearchStrategy: class {
        execute = (...args: unknown[]) => execute(...args);
    },
}));

import { __setChatModesForTest, collectActiveModes, getChatModes, type ChatModeRunParams } from '../../../services/chat-service/chat-modes';
import { deepResearchChatMode } from '../chat-mode';
import { WS_ERROR_MESSAGES } from '../../../sockets/ws-chat-locales';

function params(overrides: Partial<ChatModeRunParams> = {}): ChatModeRunParams {
    return {
        req: { message: '주제' },
        client: { model: 'm' },
        onToken: jest.fn(),
        ...overrides,
    } as unknown as ChatModeRunParams;
}

beforeEach(() => {
    execute.mockReset().mockResolvedValue({ response: '보고서' });
    __setChatModesForTest(null);
});
afterAll(() => __setChatModesForTest(null));

describe('deep-research 채팅 모드', () => {
    it('매니페스트 진입점이 이 모드이고 WS 에서만 modes 로 켜진다 (REST 는 전용 API)', () => {
        expect(getChatModes()).toContain(deepResearchChatMode);
        expect(collectActiveModes({ modes: { 'deep-research': true } }, 'ws')).toEqual({ 'deep-research': true });
        expect(collectActiveModes({ modes: { 'deep-research': true } }, 'rest')).toBeUndefined();
    });

    it('요청·모델·토큰·진행 콜백을 전략에 그대로 넘기고 응답 본문을 돌려준다', async () => {
        const onProgress = jest.fn();
        const p = params({ onProgress });
        execute.mockImplementation(async (ctx: { onProgress: (e: unknown) => void }) => {
            ctx.onProgress({ currentStep: 'search', message: '검색 중', progress: 20 });
            return { response: '보고서' };
        });

        await expect(deepResearchChatMode.run(p)).resolves.toBe('보고서');

        const ctx = execute.mock.calls[0][0];
        expect(ctx.req).toBe(p.req);
        expect(ctx.client).toBe(p.client);
        expect(ctx.onToken).toBe(p.onToken);
        expect(onProgress.mock.calls).toEqual([[{ currentStep: 'search', message: '검색 중', progress: 20 }]]);
    });

    it('결과 본문은 보고서 전문에 연구 규모를 덧붙인다', async () => {
        await deepResearchChatMode.run(params());
        const body = execute.mock.calls[0][0].formatResearchResult({
            topic: '주제', summary: '# 보고서', keyFindings: [], sources: [{ title: 't', url: 'https://example.com' }], totalSteps: 3, duration: 2000,
        });
        expect(body).toContain('# 보고서');
        expect(body).toContain('총 3단계 연구, 1개 소스');
    });

    it('첨부를 쓰지 않으므로 파일 첨부를 문구로 거절한다 — WS 안내와 같은 7개 언어, ko 는 종전 문구', () => {
        const messages = deepResearchChatMode.inputPolicy.rejectFileAttachmentsMessages ?? {};
        expect(Object.keys(messages).sort()).toEqual(Object.keys(WS_ERROR_MESSAGES).sort());
        for (const text of Object.values(messages)) expect(text.trim()).not.toBe('');
        expect(messages.ko).toBe('딥 리서치 모드에서는 파일 첨부를 지원하지 않습니다. 첨부를 제거하거나 일반 채팅으로 질문해 주세요.');
    });
});
