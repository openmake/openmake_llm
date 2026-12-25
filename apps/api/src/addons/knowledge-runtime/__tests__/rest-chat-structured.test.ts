/**
 * 구조화 답변(`POST /api/chat/structured`)도 프로젝트에 연결된 대화면 다른 두 길(rest-chat.test.ts)과 같은 근거와 지침을 받는다.
 * 라우트부터 답변 합성까지 실제 코드로 태우고, 연결 조회·문서 검색·웹 검색·모델 호출·저장만 가짜로 둔다.
 */
const modelChat = jest.fn();
jest.mock('../../../llm/client', () => ({ createClient: jest.fn(() => ({ model: 'test-model', chat: modelChat })) }));
const webSearch = jest.fn();
jest.mock('../../../tools/web-search/build-search-context', () => ({ buildWebSearchContext: (...a: unknown[]) => webSearch(...a) }));
const saveAssistantMessage = jest.fn();
jest.mock('../../../chat/request-persistence', () => ({
    ensureSession: async (id?: string) => id ?? 'new', saveUserMessage: async () => undefined, saveAssistantMessage: (...a: unknown[]) => saveAssistantMessage(...a),
}));
jest.mock('../../../services/addon/integration-gate', () => ({ integrationGate: async () => ({ allowed: true }) }));
jest.mock('../../../data/conversation-db', () => ({
    ...jest.requireActual('../../../data/conversation-db'),
    getConversationDB: () => ({ getSession: async (id: string) => ({ id, userId: 'u1' }) }),
}));
jest.mock('../conversations/binding-service', () => ({
    resolveBoundSpace: jest.fn(async (userId: string, sessionId: string) => (userId === 'u1' && sessionId === 'bound-session'
        ? { spaceId: 'sA', name: 'A', icon: null, instructions: '항상 표로 답하라', configProfileId: null } : null)),
    listBoundSessionIdsForUser: jest.fn(),
}));
jest.mock('../config/scope-policy', () => ({ actorFor: jest.fn(async () => ({ userId: 'u1', activeOrg: null, orgWriteRoles: [] })) }));
jest.mock('../spaces/repository', () => ({ touchSpace: jest.fn(async () => undefined) }));
jest.mock('../retrieval/service', () => ({ retrieve: jest.fn() }));
jest.mock('../config/profiles', () => ({ resolveSpaceProfiles: jest.fn(async () => ({ limits: { maxInstructionTokens: 2000, maxMemoryTokens: 1500, maxMemoryItems: 100, maxMemoryCharsPerItem: 2000 } })) }));
jest.mock('../memories/repository', () => ({ listMemoryRows: jest.fn(async () => []) }));

import express from 'express';
import request from 'supertest';
import chatRouter from '../../../routes/chat.routes';
import { ChatRequestHandler } from '../../../chat/request-handler';
import { takeMessageSources } from '../../../chat/message-sources';
import { __setChatTurnIntegrationsForTest } from '../../../services/chat-service/turn-integrations';
import { knowledgeChatIntegration } from '../chat-integration';
import { retrieve } from '../retrieval/service';

const DOC = { n: 1, title: '휴가 규정', url: '', snippet: '연차는 15일' };
const page = (n: number) => ({ n, title: '웹', url: 'https://example.com/a', snippet: '참고' });
const app = express().use(express.json()).use('/api/chat', chatRouter);

async function post(sessionId: string, userId = 'u1') {
    jest.spyOn(ChatRequestHandler, 'resolveUserContextFromRequest').mockReturnValue({ authenticatedUserId: userId, userId, userRole: 'user' });
    const res = await request(app).post('/api/chat/structured').send({ message: '연차가 며칠이야?', sessionId, webSearch: true });
    const messages = (modelChat.mock.calls[0]?.[0] ?? []) as Array<{ role: string; content: string }>;
    return { status: res.status, data: res.body.data, system: messages.find((m) => m.role === 'system')?.content, user: messages.find((m) => m.role === 'user')?.content };
}

beforeEach(() => {
    jest.clearAllMocks();
    modelChat.mockResolvedValue({ content: JSON.stringify({ intent: 'explanation', title: 't', conclusion: 'c', sections: [{ heading: 'h', body: 'b' }], confidence: 'high' }) });
    (retrieve as jest.Mock).mockResolvedValue({ contextBlock: '<근거>[1] 연차는 15일</근거>', sources: [DOC], hadEvidence: true });
    webSearch.mockImplementation(async ({ numberOffset = 0 }: { numberOffset?: number }) => ({ webSearchContext: `\n\n<웹>[${numberOffset + 1}] 참고</웹>`, sources: [page(numberOffset + 1)] }));
    __setChatTurnIntegrationsForTest([knowledgeChatIntegration]);
});
afterEach(() => { __setChatTurnIntegrationsForTest(null); jest.restoreAllMocks(); });

it('연결된 프로젝트의 근거와 지침이 모델에 실리고, 웹 결과의 번호는 문서 뒤로 잇는다', async () => {
    const { status, system, user } = await post('bound-session');
    expect(status).toBe(200);
    expect(retrieve).toHaveBeenCalledWith(expect.objectContaining({ spaceIds: ['sA'], query: '연차가 며칠이야?' }));
    expect(user).toBe('연차가 며칠이야?\n\n<근거>[1] 연차는 15일</근거>\n\n<웹>[2] 참고</웹>');
    expect(system).toContain('항상 표로 답하라');
});

it('답변의 출처를 응답에 싣고, 저장하는 답변의 id 로도 남긴다', async () => {
    const { data } = await post('bound-session');
    expect(data.sources).toEqual([DOC, page(2)]);
    const { clientMessageId } = saveAssistantMessage.mock.calls[0].at(-1);
    expect(takeMessageSources(clientMessageId)).toEqual([DOC, page(2)]);
});

it('연결되지 않은 대화의 요청에는 자료가 붙지 않는다', async () => {
    const { data, system, user } = await post('plain-session');
    expect(retrieve).not.toHaveBeenCalled();
    expect(user).toBe('연차가 며칠이야?\n\n<웹>[1] 참고</웹>');
    expect(system).not.toContain('항상 표로 답하라');
    expect(data.sources).toEqual([page(1)]);
});

it('남의 대화는 403 이고 찾지도 부르지도 않는다', async () => {
    expect((await post('bound-session', 'u2')).status).toBe(403);
    expect(retrieve).not.toHaveBeenCalled();
    expect(modelChat).not.toHaveBeenCalled();
});
