/**
 * 사용자 메시지 저장 → 붙인 이미지 저장(225). 새로 넣은 행에만 저장하고(멱등 재전송으로 돌려받은 기존 행은 건너뛴다),
 * 본문 미저장(saveHistory=false)이면 저장하지 않으며, 이미지 저장 실패는 채팅을 막지 않는다.
 */
const mockAddMessage = jest.fn();
const mockPersistImages = jest.fn();
const mockWarn = jest.fn();

jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), debug: jest.fn() }),
}));
jest.mock('../../data/conversation-db', () => ({ getConversationDB: () => ({ addMessage: (...a: unknown[]) => mockAddMessage(...a) }) }));
jest.mock('../../data/conversation-audit', () => ({ recordAuditLog: jest.fn(async () => undefined) }));
jest.mock('../../data/conversation-sessions', () => ({ adoptFirstMessageTitle: jest.fn(), DEFAULT_SESSION_TITLE: '새 대화' }));
jest.mock('../../data/message-images', () => ({ persistUserMessageImages: (...a: unknown[]) => mockPersistImages(...a) }));
jest.mock('../message-sources', () => ({ takeMessageSources: () => undefined }));
jest.mock('../../services/decision/grounding-gate', () => ({ logGroundingShadow: jest.fn() }));

import { saveUserMessage } from '../request-persistence';

const IMG = 'data:image/png;base64,iVBORw0KGgo=';

beforeEach(() => {
    jest.clearAllMocks();
    mockAddMessage.mockResolvedValue({ id: '41', deduplicated: false });
    mockPersistImages.mockResolvedValue(1);
});

describe('saveUserMessage — 붙인 이미지(225)', () => {
    it('새로 넣은 행의 id 로 이미지를 저장한다', async () => {
        await saveUserMessage('s1', 'u1', '봐', 'm', true, 'req-1', { images: [IMG] });
        expect(mockPersistImages).toHaveBeenCalledWith({ sessionId: 's1', messageId: '41', images: [IMG] });
        expect(mockPersistImages.mock.invocationCallOrder[0]).toBeGreaterThan(mockAddMessage.mock.invocationCallOrder[0]);
    });

    it('멱등 재전송으로 돌려받은 기존 행이면 다시 저장하지 않는다', async () => {
        mockAddMessage.mockResolvedValue({ id: '41', deduplicated: true });
        await saveUserMessage('s1', 'u1', '봐', 'm', true, 'req-1', { images: [IMG] });
        expect(mockPersistImages).not.toHaveBeenCalled();
    });

    it('본문 미저장(saveHistory=false)·이미지 없음이면 저장하지 않는다', async () => {
        await saveUserMessage('s1', 'u1', '봐', 'm', false, undefined, { images: [IMG] });
        await saveUserMessage('s1', 'u1', '봐', 'm', true, undefined, { images: [] });
        await saveUserMessage('s1', 'u1', '봐', 'm', true);
        expect(mockPersistImages).not.toHaveBeenCalled();
    });

    it('이미지 저장이 실패해도 던지지 않는다(로그만)', async () => {
        mockPersistImages.mockRejectedValue(new Error('disk full'));
        await expect(saveUserMessage('s1', 'u1', '봐', 'm', true, undefined, { images: [IMG] })).resolves.toBeUndefined();
        expect(mockWarn).toHaveBeenCalledWith(expect.stringContaining('disk full'));
    });
});
