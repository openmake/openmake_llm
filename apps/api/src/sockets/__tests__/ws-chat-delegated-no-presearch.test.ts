/**
 * 문서 파일 제작으로 위임이 확정된 턴 — 사전 웹 검색과 주소 읽기를 하지 않고, 맡기지 못했을 때 할 일(delegation.prepare)만 실어 보낸다.
 * 확정되지 않은 턴(작업 카드를 그리지 않는 클라이언트 포함)은 종전대로 하고, 첨부 여부를 넘긴다.
 */
const processChat = jest.fn();
const LATE = { title: '기사', url: 'https://news.example/1', snippet: '' };
const buildWebSearchContext = jest.fn(async (o: { numberOffset?: number }) => ({ webSearchContext: '검색', sources: [{ ...LATE, n: (o.numberOffset ?? 0) + 1 }], searched: true, isCurrentEventsQuery: true }));
const buildUrlContext = jest.fn(async (_m: string) => '\n주소에서 읽은 글');
jest.mock('../../chat/request-handler', () => ({
    ChatRequestHandler: {
        resolveUserContextFromWebSocket: () => ({ userId: 'u1', userRole: 'user', authenticatedUserId: 'u1' }),
        processChat: (p: unknown) => processChat(p),
    },
}));
jest.mock('../../middlewares/chat-rate-limiter', () => ({ checkChatRateLimit: async () => null }));
jest.mock('../../tools/web-search/build-search-context', () => ({
    NO_PRE_SEARCH: jest.requireActual('../../tools/web-search/build-search-context').NO_PRE_SEARCH,
    buildWebSearchContext: (o: { numberOffset?: number }) => buildWebSearchContext(o),
}));
jest.mock('../../chat/request-idempotency', () => ({ claimClientRequestShared: async () => ({}) }));
jest.mock('../../services/chat-service/attach-context', () => ({
    ...jest.requireActual('../../services/chat-service/attach-context'),
    buildUrlContext: (m: string) => buildUrlContext(m),
}));

import { handleChatMessage } from '../ws-chat-handler';
import type { ExtendedWebSocket, WSMessage } from '../ws-types';
import type { TurnDelegation } from '../../services/chat-service/confirmed-delegation';
import { appendCachedAttachContext, clearAttachContextCache } from '../../services/chat-service/attach-context';

const IMAGE = 'data:image/png;base64,aGVsbG8=';
const MAKE = 'https://example.com 을 참고해서 이 이미지로 pptx 파일을 만들어줘. 현재 비율은 유지해줘';

type Sent = { webSearchContext?: string; fileContext?: string; taskCards?: boolean; delegation?: TurnDelegation; taskApprovalPolicy?: string; attachments?: { images?: string[] } };

/** duringChat — 요청 처리 중에 할 일(맡기지 못해 prepare 를 부르는 경우) */
async function send(msg: Record<string, unknown>, o: { apiKeyId?: string; duringChat?: (p: Sent) => Promise<void> } = {}): Promise<Sent & { out: Array<Record<string, unknown>> }> {
    processChat.mockReset().mockImplementation(async (p: Sent) => { await o.duringChat?.(p); throw new Error('ABORTED'); });
    buildWebSearchContext.mockClear();
    buildUrlContext.mockClear();
    const out: Array<Record<string, unknown>> = [];
    const extWs = {
        OPEN: 1, readyState: 1, send: (s: string) => { out.push(JSON.parse(s)); },
        _abortController: null, _authenticatedUserId: 'u1', _authenticatedUserRole: 'user', ...(o.apiKeyId ? { _apiKeyId: o.apiKeyId } : {}),
    } as unknown as ExtendedWebSocket;
    const log = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
    await handleChatMessage(extWs as never, { type: 'chat', model: 'gemini:g-1', taskCards: true, ...msg } as unknown as WSMessage, { cluster: {} as never, extWs, logger: log });
    expect(processChat).toHaveBeenCalledTimes(1);
    return { ...(processChat.mock.calls[0][0] as Sent), out };
}

const sandbox = process.env.TASK_SANDBOX_ENABLED;
beforeEach(() => { process.env.TASK_SANDBOX_ENABLED = 'true'; });
afterAll(() => {
    if (sandbox === undefined) delete process.env.TASK_SANDBOX_ENABLED;
    else process.env.TASK_SANDBOX_ENABLED = sandbox;
});

it('이미지만 첨부한 pptx 제작 요청은 검색하지 않는다 — 웹 검색을 켰으면 그 사실을 실어 답변이 알린다', async () => {
    for (const webSearch of [false, true]) {
        const sent = await send({ message: MAKE, images: [IMAGE], webSearch });
        expect(sent.webSearchContext).toBe('');
        expect(buildWebSearchContext).not.toHaveBeenCalled();
        expect(buildUrlContext).not.toHaveBeenCalled();
        expect(sent.delegation).toMatchObject({ goalFrom: 'message', webSearchOn: webSearch });
    }
});

it('맡기지 못하면 미룬 검색과 주소 읽기를 그때 한다 — 출처와 검색 횟수도 화면에 보낸다', async () => {
    let prepared: Awaited<ReturnType<TurnDelegation['prepare']>> | undefined;
    const sent = await send({ message: MAKE, images: [IMAGE], webSearch: true }, { duringChat: async (p) => { prepared = await p.delegation?.prepare(); } });
    expect(buildWebSearchContext).toHaveBeenCalledWith(expect.objectContaining({ webSearchEnabled: true, hasAttachments: true, numberOffset: 0 }));
    expect(prepared).toMatchObject({ webSearchContext: '검색', injectedSearchResultUrls: [LATE.url], sourceNumberBase: 1 });
    expect(prepared?.fileContext).toContain('주소에서 읽은 글');
    expect(sent.fileContext ?? '').not.toContain('주소에서 읽은 글');
    expect(sent.out).toContainEqual(expect.objectContaining({ type: 'search_sources', sources: [expect.objectContaining({ url: LATE.url })] }));
    expect(sent.out).toContainEqual(expect.objectContaining({ type: 'search_count', count: 1 }));
});

it.each<[string, Record<string, unknown>, { apiKeyId?: string }]>([
    ['작업 카드를 그린다고 밝히지 않은 클라이언트(iOS·옛 웹)', { taskCards: undefined }, {}],
    ['참이 아닌 값', { taskCards: 'yes' }, {}],
    ['API 키로 붙은 연결', { taskCards: true }, { apiKeyId: 'key-1' }],
])('%s — 확정하지 않고 종전대로 검색·주소 읽기를 한다', async (_who, over, o) => {
    const sent = await send({ message: MAKE, images: [IMAGE], ...over }, o);
    expect(sent.delegation).toBeUndefined();
    expect(sent.taskCards).toBe(false);
    expect(buildWebSearchContext).toHaveBeenCalledTimes(1);
    expect(buildUrlContext).toHaveBeenCalledTimes(1);
});

it('이번 턴에 새로 붙인 이미지만 첨부로 세고 작업에 넘긴다 — 다시 연 대화의 저장 이미지 경로는 뺀다', async () => {
    const STORED = '/api/chat/sessions/00000000-0000-4000-8000-000000000001/messages/12/images/0';
    const SAVE = '이 표를 엑셀 파일로 저장해줘'; // 저장은 이번 턴에 첨부가 있을 때만 확정한다
    const stored = await send({ message: SAVE, images: [STORED] });
    expect(stored.delegation).toBeUndefined();
    expect(stored.attachments).toBeUndefined();
    const mixed = await send({ message: SAVE, images: [STORED, IMAGE] });
    expect(mixed.delegation).toMatchObject({ goalFrom: 'message' });
    expect(mixed.attachments).toEqual({ images: [IMAGE] });
    // 앞 대화가 있으면 저장 이미지만으로는 이 메시지가 목표가 되지 않는다 — 모델이 앞 대화를 보고 목표를 쓴다
    const history = [{ role: 'user', content: '이 표 봐줘' }, { role: 'assistant', content: '네' }];
    expect((await send({ message: '엑셀 파일을 만들어줘', images: [STORED], history })).delegation).toMatchObject({ goalFrom: 'model' });
});

it('주소로 준 이미지는 첨부로 세지 않는다 — 작업에 넘길 수 없어 첨부가 있어야 하는 요청은 모델이 답한다', async () => {
    const LINK = 'https://example.com/table.png';
    for (const message of ['이 표를 엑셀로 저장해줘', '이 이미지를 pptx 로 변환해줘']) {
        const linked = await send({ message, images: [LINK] });
        expect([linked.delegation, linked.attachments]).toEqual([undefined, undefined]);
        expect((await send({ message, images: [IMAGE] })).delegation).toMatchObject({ goalFrom: 'message' });
    }
});

it('작성창에서 고른 승인 모드를 넘긴다 — 모르는 값과 작업 카드를 그리지 않는 클라이언트의 값은 버린다', async () => {
    const policyOf = async (msg: Record<string, unknown>, o?: { apiKeyId?: string }) => (await send({ message: MAKE, images: [IMAGE], ...msg }, o)).taskApprovalPolicy;
    for (const mode of ['all', 'high-risk', 'none']) expect(await policyOf({ taskApprovalPolicy: mode })).toBe(mode);
    for (const other of [undefined, 'auto', 1, { all: true }]) expect(await policyOf({ taskApprovalPolicy: other })).toBeUndefined();
    expect(await policyOf({ taskApprovalPolicy: 'none', taskCards: undefined })).toBeUndefined();
    expect(await policyOf({ taskApprovalPolicy: 'none' }, { apiKeyId: 'k1' })).toBeUndefined();
});

it('앞 턴에서 읽은 주소의 글이 다시 실린 턴 — 확정하되 목표는 모델이 쓴다고 알린다(승인 모드를 그대로 쓰지 않는 근거)', async () => {
    const sessionId = '00000000-0000-4000-8000-000000000006';
    appendCachedAttachContext(sessionId, '\n앞 턴에서 읽은 외부 글');
    try {
        const history = [{ role: 'user', content: 'https://example.com/post 이 글 요약해줘' }, { role: 'assistant', content: '요약했습니다' }];
        const sent = await send({ message: '위 내용을 pdf 파일로 만들어줘', history, sessionId, taskApprovalPolicy: 'none' });
        expect(sent.fileContext).toContain('앞 턴에서 읽은 외부 글');
        expect(sent).toMatchObject({ taskApprovalPolicy: 'none', delegation: { goalFrom: 'model' } });
    } finally {
        clearAttachContextCache();
    }
});

it('확정되지 않은 턴은 종전대로 검색하고 첨부 여부를 넘긴다', async () => {
    expect((await send({ message: '이 사진 현재 어디야?', images: [IMAGE] })).webSearchContext).toBe('검색');
    expect(buildWebSearchContext).toHaveBeenCalledWith(expect.objectContaining({ hasAttachments: true }));
    await send({ message: '현재 환율은?' });
    expect(buildWebSearchContext).toHaveBeenCalledWith(expect.objectContaining({ hasAttachments: false }));
});

it('작업 대신 채팅으로 다시 보낸 턴(위임 도구 끔)은 종전대로 검색 판정을 한다', async () => {
    await send({ message: '이 이미지로 pptx 파일을 만들어줘', images: [IMAGE], enabledTools: { delegate_agent_task: false } });
    expect(buildWebSearchContext).toHaveBeenCalledTimes(1);
});
