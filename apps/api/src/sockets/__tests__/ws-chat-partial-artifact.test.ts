/**
 * 오류로 끊긴 답의 부분 응답 저장에 아티팩트 태그 원문이 남지 않는다 (2026-12-12).
 *
 * 받은 토큰 원문을 그대로 저장해, 새로 고친 화면에 `<artifact …>` 원문과 끊긴 본문이 답으로 보였다.
 * 이제 화면에 나간 글(스트리밍 파서의 바깥 글)만 저장한다. 끊긴 아티팩트 본문은 저장하지 않고, 남는 글이 없으면 저장하지 않는다.
 * 중지(ABORTED)는 종전대로 저장하지 않고, 정상 종료(done)는 이 경로를 타지 않는다(저장은 request-handler).
 * 실제 WS 핸들러를 돌리고, 파이프라인(processChat)·DB 경계만 막는다.
 */
import type { WebSocket } from 'ws';

const processChat = jest.fn();
const savedAssistant = jest.fn();
jest.mock('../../chat/request-handler', () => ({
    ChatRequestError: class ChatRequestError extends Error {},
    ChatRequestHandler: {
        resolveUserContextFromWebSocket: () => ({ userId: 'u1', userRole: 'user', userTier: 'free' }),
        processChat: (p: unknown) => processChat(p),
    },
}));
jest.mock('../../chat/request-persistence', () => ({
    saveAssistantMessage: async (...a: unknown[]) => { savedAssistant(...a); return 'msg-1'; },
}));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../tools/web-search/build-search-context', () => ({ buildWebSearchContext: async () => ({ webSearchContext: '', sources: [] }) }));
jest.mock('../../services/chat-service/turn-integrations', () => ({ collectContextRefs: () => undefined, collectTurnContexts: async () => ({ sources: [] }) }));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../chat/model-selector', () => ({ selectOptimalModel: async () => ({ model: 'm1', reason: '' }) }));
jest.mock('../../data/conversation-debug-queue', () => ({ enqueueDebugCapture: async () => null, DEBUG_QUEUE_TTL_MS: { 'auto-error': 1 } }));
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ onChatStart: async () => undefined, onChatEnd: async () => undefined }) }));

import { handleChatMessage } from '../ws-chat-handler';
import { WS_ERROR_MESSAGES } from '../ws-chat-locales';
import { ProviderError } from '../../providers/provider-errors';
import type { ExtendedWebSocket, WSMessage } from '../ws-types';
import type { ChatRequestParams, ChatResult } from '../../chat/request-handler-types';

const SESSION = 'session-0001-abcd'; // 10자 이상 — 부분 응답 저장 대상
const NOTICE = WS_ERROR_MESSAGES.ko.partialInterrupted;
const OPEN = '<artifact id="q3-report" kind="html" title="3분기 보고서" lang="html">';
const BODY = '\n<!doctype html><h1>3분기 보고서</h1><table><tr><th>지역</th>';

/** 토큰 조각들을 흘린 뒤 `end` 로 끝나는 한 턴 — 보낸 이벤트와 저장한 부분 응답(없으면 null)을 돌려준다 */
async function runTurn(tokens: string[], end: Error | Partial<ChatResult>) {
    processChat.mockReset().mockImplementation(async (p: ChatRequestParams) => {
        for (const t of tokens) p.onToken?.(t);
        if (end instanceof Error) throw end;
        return { sessionId: SESSION, model: 'm1', responseTime: 1, ...end };
    });
    const sent: Array<Record<string, unknown>> = [];
    const sock = { OPEN: 1, readyState: 1, bufferedAmount: 0, send: (s: string) => sent.push(JSON.parse(s)) };
    const extWs = Object.assign(sock, { _abortController: null, _authenticatedUserId: 'u1', _authenticatedUserRole: 'user' }) as unknown as ExtendedWebSocket;
    const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
    await handleChatMessage(sock as unknown as WebSocket, { type: 'chat', model: 'm1', sessionId: SESSION, message: '보고서 만들어 줘' } as WSMessage, {
        cluster: {} as never, extWs, logger,
    });
    expect(processChat).toHaveBeenCalledTimes(1);
    return {
        sent,
        saved: savedAssistant.mock.calls.length > 0 ? String(savedAssistant.mock.calls[0][2]) : null,
        saveCalls: savedAssistant.mock.calls.length,
    };
}

beforeEach(() => { savedAssistant.mockReset(); });

describe('오류로 끊긴 답의 부분 응답 저장 — 아티팩트 태그 원문을 남기지 않는다', () => {
    it('닫히지 않은 아티팩트 도중 오류 — 바깥 글 + 안내만 저장, 태그 · 끊긴 본문은 없다', async () => {
        const r = await runTurn(['보고서를 만들게요.\n\n', OPEN.slice(0, 20), OPEN.slice(20), BODY], new Error('boom'));
        expect(r.saved).toBe(`보고서를 만들게요.\n\n> ⚠️ ${NOTICE}`);
        expect(r.saved).not.toContain('<artifact');
        expect(r.saved).not.toContain('<!doctype');
        // 화면 쪽 이벤트는 그대로 — 아티팩트는 흘러갔고 오류 안내가 갔다
        expect(r.sent.some((e) => e.type === 'artifact_start')).toBe(true);
        expect(r.sent.filter((e) => e.type === 'error')).toHaveLength(1);
    });

    it('끝난 아티팩트 뒤 글을 쓰다 오류 — placeholder 없이 앞뒤 글만 저장(저장하지 않은 아티팩트를 가리키지 않는다)', async () => {
        const r = await runTurn(['소개예요. ', `${OPEN}<p>본문</p></artifact>`, ' 이어서 설명하면'], new Error('boom'));
        expect(r.saved).toBe(`소개예요.  이어서 설명하면\n\n> ⚠️ ${NOTICE}`);
        expect(r.saved).not.toContain('[[artifact:');
        expect(r.saved).not.toContain('</artifact>');
    });

    it('아티팩트만 받다 오류 — 남는 글이 없어 저장하지 않는다(첫 토큰 전 오류와 같다)', async () => {
        const r = await runTurn([OPEN, BODY], new Error('boom'));
        expect(r.saveCalls).toBe(0);
        expect(r.sent.filter((e) => e.type === 'error')).toHaveLength(1);
    });

    it('아티팩트 없는 끊긴 답은 받은 글이 그대로 저장된다', async () => {
        const r = await runTurn(['부분 답이에요.\n\n', '- 항목 a < b'], new Error('boom'));
        expect(r.saved).toBe(`부분 답이에요.\n\n- 항목 a < b\n\n> ⚠️ ${NOTICE}`);
    });

    it('모델이 조용해 끊긴 답은 여기서 저장하지 않는다 — 요청 처리가 "중단됨" 으로 이미 남겼다. 오류 안내는 간다', async () => {
        const r = await runTurn(['부분 답이에요.'], new ProviderError('UPSTREAM_TIMEOUT', '모델 무응답 시한 초과 (idle, 60000ms)'));
        expect(r.saveCalls).toBe(0);
        expect(r.sent.filter((e) => e.type === 'error')).toHaveLength(1);
    });

    it('중지(ABORTED)는 종전대로 저장하지 않는다', async () => {
        const r = await runTurn(['만들게요. ', OPEN, BODY], new Error('ABORTED'));
        expect(r.saveCalls).toBe(0);
        expect(r.sent.filter((e) => e.type === 'error')).toHaveLength(0);
    });

    it('정상 종료(done)는 이 경로를 타지 않는다 — 부분 저장 없음, cleanedContent 는 종전대로 placeholder 본문', async () => {
        const r = await runTurn(['만들게요. ', `${OPEN}<p>본문</p></artifact>`], {
            response: '만들게요. [[artifact:q3-report]]',
            artifacts: [{ id: 'q3-report', kind: 'html', title: '3분기 보고서', lang: 'html', version: 1, content: '<p>본문</p>' }],
        });
        expect(r.saveCalls).toBe(0);
        const done = r.sent.find((e) => e.type === 'done');
        expect(done?.cleanedContent).toBe('만들게요. [[artifact:q3-report]]');
    });
});
