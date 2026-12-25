/**
 * POST /api/chat 디버그 pipeline_info(관리자 + x-omk-debug) — 이 라우트는 모드를 실행하지 않으므로(/stream 만)
 * 요청에 모드가 켜져 있어도 `mode` 는 null 이다. 모드별 필드는 싣지 않는다.
 * 인증·rate limit 미들웨어를 거치지 않도록 라우터 스택에서 핸들러를 꺼내 가짜 req/res 로 직접 호출한다.
 */
import type { Request, Response } from 'express';

jest.mock('../../llm/client', () => ({
    createClient: jest.fn(() => ({ model: 'test-model', chat: jest.fn() })),
}));

import chatRouter from '../../routes/chat.routes';
import { ChatRequestHandler } from '../../chat/request-handler';
import { __setChatModesForTest, DEFAULT_INPUT_POLICY, type ChatModeExtension } from '../../services/chat-service/chat-modes';

const MODE: ChatModeExtension = {
    id: 'mode-r', label: 'Mode R', availableOverRest: true,
    inputPolicy: { ...DEFAULT_INPUT_POLICY, pdfVision: false }, run: async () => '',
};

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: Request, res: Response) => Promise<void> }> } };
const postHandler = () => {
    const layer = (chatRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === '/' && l.route.methods.post);
    if (!layer?.route) throw new Error('POST / 라우트를 찾지 못했다');
    return layer.route.stack[layer.route.stack.length - 1].handle;
};

async function invoke(body: Record<string, unknown>, role = 'admin') {
    jest.spyOn(ChatRequestHandler, 'resolveUserContextFromRequest').mockReturnValue({ userId: 'guest', userRole: role } as never);
    jest.spyOn(ChatRequestHandler, 'processChat').mockResolvedValue({
        response: '답', sessionId: 's1', model: 'm1',
        executionPlan: { requestedModel: 'm1', resolvedEngine: 'e', executionStrategy: 'single', thinkingLevel: 'off' },
    } as never);
    const req = { body: { message: 'hi', ...body }, headers: { 'x-omk-debug': 'true' } } as unknown as Request;
    // asyncHandler 는 끝나기를 기다려 주지 않는다 — 응답이 올 때까지 기다린다
    const { data } = await new Promise<{ data: Record<string, any> }>((resolve) => {
        const res = { once: jest.fn(), status: jest.fn().mockReturnThis(), json: resolve } as unknown as Response;
        void postHandler()(req, res);
    });
    return data;
}

beforeEach(() => __setChatModesForTest([MODE]));
afterEach(() => { __setChatModesForTest(null); jest.restoreAllMocks(); });

describe('POST /api/chat — 디버그 pipeline_info.mode', () => {
    it('요청에 모드를 켜도 mode 는 null 이고 모드별 필드는 없다(이 라우트는 모드를 실행하지 않는다)', async () => {
        const data = await invoke({ modes: { 'mode-r': true } });
        expect(data.pipeline_info).toEqual({ requestedModel: 'm1', engine: 'e', strategy: 'single', thinking: 'off', mode: null });
    });

    it('답변의 메시지 id 를 준다 — 저장된 답변과 같은 id 라 피드백이 그 답변에 붙는다', async () => {
        const data = await invoke({}, 'user');
        expect(data.messageId).toMatch(/^[0-9a-f-]{36}$/);
        expect(ChatRequestHandler.processChat).toHaveBeenCalledWith(expect.objectContaining({ clientMessageId: data.messageId }));
    });

    it('관리자가 아니면 pipeline_info 자체가 없다(회귀)', async () => {
        const data = await invoke({ modes: { 'mode-r': true } }, 'user');
        expect(data.pipeline_info).toBeUndefined();
    });
});
