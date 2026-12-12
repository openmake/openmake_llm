/**
 * 코드 안 아티팩트 태그 예시 — WS 화면(token · artifact 이벤트 · done)과 저장본이 같다 (2026-12-12).
 *
 * 실제 WS 핸들러를 돌리고 파이프라인(processChat)·DB 경계만 막는다. processChat 대역은 토큰을 2글자씩 흘린 뒤
 * 저장 후처리(extractAndStripArtifacts — persistResponseArtifacts 가 저장하는 본문 · 아티팩트)를 결과로 돌려준다.
 * 웹은 done 의 cleanedContent 가 있으면 본문을 그것으로 바꾸고, 없으면 흘러온 token 을 그대로 둔다(store finalizeLastAssistant).
 */
import type { WebSocket } from 'ws';
import { extractAndStripArtifacts } from '../../llm/artifact-parser';

const processChat = jest.fn();
jest.mock('../../chat/request-handler', () => ({
    ChatRequestError: class ChatRequestError extends Error {},
    ChatRequestHandler: {
        resolveUserContextFromWebSocket: () => ({ userId: 'u1', userRole: 'user', userTier: 'free' }),
        processChat: (p: unknown) => processChat(p),
    },
}));
jest.mock('../../chat/request-persistence', () => ({ saveAssistantMessage: async () => 'msg-1' }));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../tools/web-search/build-search-context', () => ({ buildWebSearchContext: async () => ({ webSearchContext: '', sources: [] }) }));
jest.mock('../../services/chat-service/turn-integrations', () => ({ collectContextRefs: () => undefined, collectTurnContexts: async () => ({ sources: [] }) }));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../chat/model-selector', () => ({ selectOptimalModel: async () => ({ model: 'm1', reason: '' }) }));
jest.mock('../../data/conversation-debug-queue', () => ({ enqueueDebugCapture: async () => null, DEBUG_QUEUE_TTL_MS: { 'auto-error': 1 } }));
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ onChatStart: async () => undefined, onChatEnd: async () => undefined }) }));

import { handleChatMessage } from '../ws-chat-handler';
import type { ExtendedWebSocket, WSMessage } from '../ws-types';
import type { ChatRequestParams } from '../../chat/request-handler-types';

const SESSION = 'session-0001-abcd';
const EXAMPLE = '<artifact id="ex" kind="text" title="예시">내용</artifact>';
const REAL = '<artifact id="real" kind="html" title="진짜">\n<p>본문</p>\n</artifact>';

/** 한 턴을 돌려 화면이 보게 되는 것(흘러온 글 · done 뒤 본문 · 카드 id)과 저장본을 돌려준다 */
async function runTurn(answer: string) {
    const saved = extractAndStripArtifacts(answer);
    processChat.mockReset().mockImplementation(async (p: ChatRequestParams) => {
        for (let i = 0; i < answer.length; i += 2) p.onToken?.(answer.slice(i, i + 2));
        return {
            sessionId: SESSION, model: 'm1', responseTime: 1,
            response: saved.cleanedContent,
            artifacts: saved.artifacts.map((a) => ({ id: a.id, kind: a.kind, title: a.title, lang: a.lang, version: 1, content: a.content })),
        };
    });
    const sent: Array<Record<string, unknown>> = [];
    const sock = { OPEN: 1, readyState: 1, bufferedAmount: 0, send: (s: string) => sent.push(JSON.parse(s)) };
    const extWs = Object.assign(sock, { _abortController: null, _authenticatedUserId: 'u1', _authenticatedUserRole: 'user' }) as unknown as ExtendedWebSocket;
    const logger = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
    await handleChatMessage(sock as unknown as WebSocket, { type: 'chat', model: 'm1', sessionId: SESSION, message: '보여 줘' } as WSMessage, {
        cluster: {} as never, extWs, logger,
    });
    const streamed = sent.filter((e) => e.type === 'token').map((e) => String(e.token)).join('');
    const done = sent.find((e) => e.type === 'done');
    const cards = sent.filter((e) => e.type === 'artifact_start').map((e) => (e.artifact as { id: string }).id);
    return {
        streamed,
        screen: typeof done?.cleanedContent === 'string' ? done.cleanedContent : streamed,
        cards,
        saved: saved.cleanedContent,
        savedIds: saved.artifacts.map((a) => a.id),
        done,
    };
}

describe('코드 안 태그 예시 — 화면과 저장본이 같다', () => {
    it('① 펜스 안 예시만 — 카드 없이 받은 글 그대로(생성 중 · 완료 · 저장본)', async () => {
        const answer = `요청하신 줄이에요.\n\n\`\`\`text\n${EXAMPLE}\n\`\`\``;
        const r = await runTurn(answer);
        expect(r.cards).toEqual([]);
        expect(r.streamed).toBe(answer);
        expect(r.done?.cleanedContent).toBeUndefined();
        expect(r.screen).toBe(r.saved);
        expect(r.saved).toBe(answer);
    });

    it('② 진짜 아티팩트 — 종전처럼 생성 중에 카드, 완료 본문은 placeholder', async () => {
        const r = await runTurn(`만들었어요.\n\n${REAL}\n\n끝.`);
        expect(r.cards).toEqual(['real']);
        expect(r.streamed).toBe('만들었어요.\n\n\n\n끝.');
        expect(r.screen).toBe('만들었어요.\n\n[[artifact:real]]\n\n끝.');
        expect(r.screen).toBe(r.saved);
    });

    it('③ 예시와 진짜가 한 답에 — 예시는 글 그대로, 진짜만 카드', async () => {
        const answer = `태그는 \`<artifact id="x">\` 처럼 열어요.\n\n\`\`\`xml\n${EXAMPLE}\n\`\`\`\n\n실제로 만든 것:\n\n${REAL}`;
        const r = await runTurn(answer);
        expect(r.cards).toEqual(['real']);
        expect(r.streamed).toContain(`\`\`\`xml\n${EXAMPLE}\n\`\`\``);
        expect(r.screen).toBe(r.saved);
        expect(r.saved).toBe(`태그는 \`<artifact id="x">\` 처럼 열어요.\n\n\`\`\`xml\n${EXAMPLE}\n\`\`\`\n\n실제로 만든 것:\n\n[[artifact:real]]`);
        expect(r.savedIds).toEqual(['real']);
    });

    it('15줄 이상 펜스가 아티팩트 하나만 감쌌으면 — 생성 중엔 글, done 에서 재전송 카드 + 저장본 본문(진짜를 잃지 않는다)', async () => {
        const body = Array.from({ length: 20 }, (_, i) => `<p>${i + 1}</p>`).join('\n');
        const r = await runTurn(`여기요.\n\`\`\`html\n<artifact id="page" kind="html" title="페이지">\n${body}\n</artifact>\n\`\`\``);
        expect(r.streamed).toContain('<artifact id="page"');
        expect(r.cards).toEqual(['page']);
        expect(r.screen).toBe('여기요.\n[[artifact:page]]');
        expect(r.screen).toBe(r.saved);
    });

    it('닫히지 않은 펜스 뒤의 아티팩트 — 생성 중엔 글, done 에서 재전송 카드 + 저장본 본문', async () => {
        const r = await runTurn(`코드:\n\`\`\`python\nprint(1)\n\n${REAL}`);
        expect(r.cards).toEqual(['real']);
        expect(r.screen).toBe('코드:\n```python\nprint(1)\n\n[[artifact:real]]');
        expect(r.screen).toBe(r.saved);
    });
});
