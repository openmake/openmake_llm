/**
 * REST 채팅(`POST /api/chat`·`/api/chat/stream`)도 프로젝트에 연결된 대화면 웹소켓과 같은 근거·지침을 받는다.
 * 라우트부터 이 add-on 의 실제 채팅 통합까지 태우고, 연결 조회(resolveBoundSpace)와 검색·모델 호출만 가짜로 둔다.
 * 연결 조회가 소유권을 다시 보는 것은 binding-service-port.test.ts 가 본다.
 */
import { EventEmitter } from 'events';
import type { Request, Response } from 'express';

jest.mock('../../../llm/client', () => ({ createClient: jest.fn(() => ({ model: 'test-model', chat: jest.fn() })) }));
jest.mock('../../../services/addon/integration-gate', () => ({ integrationGate: async () => ({ allowed: true }) }));
const OWNER_OF: Record<string, string> = { 'bound-session': 'u1', 'plain-session': 'u1' };
jest.mock('../../../data/conversation-db', () => ({
    ...jest.requireActual('../../../data/conversation-db'),
    getConversationDB: () => ({ getSession: async (id: string) => (OWNER_OF[id] ? { id, userId: OWNER_OF[id] } : undefined) }),
}));
jest.mock('../conversations/binding-service', () => ({
    // DB 의 연결은 u1 의 bound-session 하나뿐이다
    resolveBoundSpace: jest.fn(async (userId: string, sessionId: string) => (userId === 'u1' && sessionId === 'bound-session'
        ? { spaceId: 'sA', name: 'A', icon: null, instructions: '항상 표로 답하라', configProfileId: null } : null)),
    listBoundSessionIdsForUser: jest.fn(),
}));
jest.mock('../config/scope-policy', () => ({ actorFor: jest.fn(async () => ({ userId: 'u1', activeOrg: null, orgWriteRoles: [] })) }));
jest.mock('../spaces/repository', () => ({ touchSpace: jest.fn(async () => undefined) }));
jest.mock('../retrieval/service', () => ({ retrieve: jest.fn() }));
jest.mock('../config/profiles', () => ({ resolveSpaceProfiles: jest.fn(async () => ({ limits: { maxInstructionTokens: 2000, maxMemoryTokens: 1500, maxMemoryItems: 100, maxMemoryCharsPerItem: 2000 } })) }));
jest.mock('../memories/repository', () => ({ listMemoryRows: jest.fn(async () => [{ id: 'm1', content: '팀 규칙: 존댓말' }]) }));

import chatRouter from '../../../routes/chat.routes';
import { ChatRequestHandler } from '../../../chat/request-handler';
import { takeMessageSources } from '../../../chat/message-sources';
import type { ChatRequestParams } from '../../../chat/request-handler-types';
import * as turnIntegrations from '../../../services/chat-service/turn-integrations';
import { knowledgeChatIntegration } from '../chat-integration';
import { retrieve } from '../retrieval/service';

const DOC = { n: 1, title: '휴가 규정', url: '/knowledge/sA?doc=d1&chunk=c1', snippet: '연차는 15일' };
/** 나가는 모양 — 앱 안의 주소는 링크로 걸 수 없어 비운다(message-sources normalizeSources, 웹소켓과 같다) */
const SENT_DOC = { ...DOC, url: '' };
const PAGE = { n: 2, title: '웹', url: 'https://example.com/a', snippet: '참고' };
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: Request, res: Response) => Promise<void> }> } };
type Reply = { status: number; data?: Record<string, unknown>; events: Array<Record<string, unknown>>; params?: ChatRequestParams };

/** 모델이 하는 일 — 기본은 도구 없이 답한다 */
let model: (params: ChatRequestParams) => void = () => undefined;

async function post(path: '/' | '/stream', body: Record<string, unknown>, userId: string | null = 'u1'): Promise<Reply> {
    jest.spyOn(ChatRequestHandler, 'resolveUserContextFromRequest').mockReturnValue({ authenticatedUserId: userId, userId: userId ?? undefined, userRole: userId ? 'user' : 'guest' });
    const process = jest.spyOn(ChatRequestHandler, 'processChat').mockImplementation(async (params) => {
        model(params);
        params.onToken?.('답');
        return { response: '답', sessionId: params.sessionId ?? 'new', model: 'm', executionPlan: {} } as never;
    });
    const reply: Reply = { status: 200, events: [] };
    let raw = '';
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; }); // asyncHandler 는 끝나기를 기다려 주지 않는다
    const res = {
        once: jest.fn(), setHeader: jest.fn(), end: () => finish(),
        status: (code: number) => { reply.status = code; return res; },
        json: (payload: { data?: Record<string, unknown> }) => { reply.data = payload.data; finish(); },
        write: (chunk: string) => { raw += chunk; return true; },
    };
    const layer = (chatRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods.post)!;
    const req = Object.assign(new EventEmitter(), { body: { message: '연차가 며칠이야?', ...body }, headers: {} });
    void layer.route!.stack.at(-1)!.handle(req as unknown as Request, res as unknown as Response);
    await finished;
    reply.events = raw.split('\n\n').filter(Boolean).map((line) => JSON.parse(line.slice('data: '.length)));
    reply.params = process.mock.calls[0]?.[0];
    return reply;
}

beforeEach(() => {
    model = () => undefined;
    (retrieve as jest.Mock).mockReset().mockResolvedValue({ contextBlock: '<근거>연차는 15일</근거>', sources: [DOC], hadEvidence: true });
    turnIntegrations.__setChatTurnIntegrationsForTest([knowledgeChatIntegration]);
});
afterEach(() => { turnIntegrations.__setChatTurnIntegrationsForTest(null); jest.restoreAllMocks(); });

describe.each(['/', '/stream'] as const)('POST /api/chat%s', (path) => {
    it('프로젝트에 연결된 대화면 그 프로젝트의 근거·지침·메모리를 한 번 찾아 모델에 싣는다', async () => {
        const { params } = await post(path, { sessionId: 'bound-session' });
        expect(retrieve).toHaveBeenCalledTimes(1);
        expect(retrieve).toHaveBeenCalledWith(expect.objectContaining({ spaceIds: ['sA'], query: '연차가 며칠이야?', sourceOffset: 0, userLang: 'ko' }));
        expect(params).toMatchObject({ fileContext: '<근거>연차는 15일</근거>', sourceNumberBase: 1, sessionId: 'bound-session', message: '연차가 며칠이야?' });
        expect(params!.turnSystemPromptPart).toContain('항상 표로 답하라');
        expect(params!.turnSystemPromptPart).toContain('팀 규칙: 존댓말');
    });

    it.each([
        ['연결되지 않은 대화', { sessionId: 'plain-session' }, 'u1'],
        ['새 대화', {}, 'u1'],
        ['로그인하지 않은 사용자', { sessionId: 'bound-session', anonSessionId: 'a1' }, null],
        ['본문이 프로젝트를 가리켜도 연결이 없는 대화', { sessionId: 'plain-session', spaceId: 'sA', contextRefs: { 'knowledge-runtime': { id: 'sA', title: 'A' } } }, 'u1'],
    ])('%s에는 아무것도 붙지 않는다', async (_name, body, userId) => {
        const { params, data, events } = await post(path, body, userId);
        expect(retrieve).not.toHaveBeenCalled();
        expect([params!.fileContext, params!.turnSystemPromptPart, params!.sourceNumberBase]).toEqual([undefined, undefined, undefined]);
        expect(data ?? {}).not.toHaveProperty('sources');
        expect(events.some((e) => 'sources' in e)).toBe(false);
    });

    it('남의 대화는 403 이고 찾지도 않는다', async () => {
        const r = await post(path, { sessionId: 'bound-session' }, 'u2');
        expect(r.status).toBe(403);
        expect(retrieve).not.toHaveBeenCalled();
        expect(r.params).toBeUndefined();
    });

    it('외부 도구를 실은 요청은 근거를 쓰지 않는 길로 가므로 찾지도 출처를 싣지도 않는다', async () => {
        const { params, data, events } = await post(path, { sessionId: 'bound-session', tools: [{ type: 'function', function: { name: 'f' } }] });
        expect(retrieve).not.toHaveBeenCalled();
        expect(params!.fileContext).toBeUndefined();
        expect(data ?? {}).not.toHaveProperty('sources');
        expect(events.some((e) => 'sources' in e)).toBe(false);
    });

    it('통합을 불러오지 못해도 근거 없이 답한다', async () => {
        jest.spyOn(turnIntegrations, 'collectTurnContexts').mockRejectedValue(new Error('불러오기 실패'));
        const r = await post(path, { sessionId: 'bound-session' });
        expect(r.status).toBe(200);
        expect(r.params).toMatchObject({ message: '연차가 며칠이야?', sessionId: 'bound-session' });
        expect(r.params!.fileContext).toBeUndefined();
    });

    it('검색이 실패해도 답은 온다', async () => {
        (retrieve as jest.Mock).mockRejectedValue(new Error('검색 실패'));
        const r = await post(path, { sessionId: 'bound-session' });
        expect(r.status).toBe(200);
        expect(r.params!.fileContext).toBeUndefined();
    });
});

describe('출처', () => {
    const searching = (params: ChatRequestParams): void => { params.onMcpToolResult!({ toolName: 'web_search', resources: [], sources: [PAGE] } as never); };

    it('/api/chat 은 문서와 도구의 출처를 함께 싣고, 저장할 답변의 id 로도 남긴다', async () => {
        model = searching;
        const { data } = await post('/', { sessionId: 'bound-session' });
        expect(data!.sources).toEqual([SENT_DOC, PAGE]);
        expect(takeMessageSources(data!.messageId as string)).toEqual([SENT_DOC, PAGE]);
    });

    it('/api/chat/stream 은 답을 쓰기 전에 보내고, 도구가 더하면 전체를 다시 보낸다', async () => {
        model = searching;
        const { events } = await post('/stream', { sessionId: 'bound-session' });
        expect(events.slice(0, 3)).toEqual([{ sources: [SENT_DOC] }, { sources: [SENT_DOC, PAGE] }, { token: '답' }]);
        expect(events.at(-1)).toMatchObject({ done: true });
    });

    it('연결되지 않은 대화도 검색 도구가 찾은 출처는 싣는다', async () => {
        model = searching;
        expect((await post('/', {})).data!.sources).toEqual([PAGE]);
    });
});
