/**
 * 답 저장 → 검색 횟수(시안 D12). 생성 중 search_count 로 보낸 합계(chat/message-search-count)를 같은 messageId 로 꺼내
 * assistant 행에 넣는다. 검색이 없었던 답 · 키 없는 저장은 넣지 않는다(NULL — 이력 응답에 필드가 없다).
 */
const mockAddMessage = jest.fn();

jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));
jest.mock('../../data/conversation-db', () => ({ getConversationDB: () => ({ addMessage: (...a: unknown[]) => mockAddMessage(...a) }) }));
jest.mock('../../data/conversation-audit', () => ({ recordAuditLog: jest.fn(async () => undefined) }));
jest.mock('../../data/conversation-sessions', () => ({ adoptFirstMessageTitle: jest.fn(), DEFAULT_SESSION_TITLE: '새 대화' }));
jest.mock('../../data/message-images', () => ({ persistUserMessageImages: jest.fn() }));
jest.mock('../message-sources', () => ({ takeMessageSources: () => undefined }));
jest.mock('../../services/decision/grounding-gate', () => ({ logGroundingShadow: jest.fn() }));

import { saveAssistantMessage } from '../request-persistence';
import { addMessageSearch, clearMessageSearchCounts, takeMessageSearchCount } from '../message-search-count';

beforeEach(() => {
    jest.clearAllMocks();
    clearMessageSearchCounts();
    mockAddMessage.mockResolvedValue({ id: '7' });
});

const optionsOf = () => mockAddMessage.mock.calls[0][3] as Record<string, unknown>;

it('생성 중 보낸 합계를 그 답의 행에 넣고, 꺼낸 값은 지운다', async () => {
    addMessageSearch('m-1');
    addMessageSearch('m-1');
    await saveAssistantMessage('s1', 'u1', '답', 'model', 1200, true, undefined, { clientMessageId: 'm-1' });
    expect(optionsOf()).toEqual(expect.objectContaining({ clientMessageId: 'm-1', searchCount: 2 }));
    expect(takeMessageSearchCount('m-1')).toBeUndefined();
});

it('검색이 없었던 답 · 키 없이 저장하는 답은 searchCount 를 넣지 않는다', async () => {
    addMessageSearch('other');
    await saveAssistantMessage('s1', 'u1', '답', 'model', 1200, true, undefined, { clientMessageId: 'm-2' });
    await saveAssistantMessage('s1', 'u1', '답', 'model', 1200, true);
    for (const call of mockAddMessage.mock.calls) expect(call[3]).not.toHaveProperty('searchCount');
    expect(takeMessageSearchCount('other')).toBe(1);
});
