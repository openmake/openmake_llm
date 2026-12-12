/**
 * rowToMessage — 저장된 답변 소요 시간(response_time_ms)을 이력 응답의 responseTimeMs 로 내려 준다(시안 D11, 2026-12-13).
 * 저장 경로(conversation-messages addMessage)는 0·없음을 NULL 로 넣는다 — 양의 정수일 때만 싣는다.
 */
import { rowToMessage, type MessageRow } from '../conversation-types';

const row = (patch: Partial<MessageRow> = {}): MessageRow => ({
    id: 7,
    session_id: 's1',
    role: 'assistant',
    content: '답',
    model: 'local-llm:m1',
    agent_id: null,
    thinking: null,
    reasoning_summary: null,
    tokens: 12,
    response_time_ms: null,
    created_at: '2026-12-13T00:00:00.000Z',
    ...patch,
});

describe('rowToMessage — responseTimeMs', () => {
    it('저장된 응답 시간(ms)을 그대로 싣는다', () => {
        expect(rowToMessage(row({ response_time_ms: 9200 })).responseTimeMs).toBe(9200);
    });

    it('NULL·0·음수면 필드 자체가 없다(가짜 시간 금지)', () => {
        for (const v of [null, 0, -3]) {
            expect('responseTimeMs' in rowToMessage(row({ response_time_ms: v }))).toBe(false);
        }
    });

    it('드라이버가 문자열로 준 정수도 숫자로 싣고, 숫자가 아니면 뺀다', () => {
        expect(rowToMessage(row({ response_time_ms: '4100' as unknown as number })).responseTimeMs).toBe(4100);
        expect('responseTimeMs' in rowToMessage(row({ response_time_ms: 'x' as unknown as number }))).toBe(false);
    });

    it('기존 필드는 그대로다', () => {
        expect(rowToMessage(row({ response_time_ms: 9200 }))).toMatchObject({ id: '7', sessionId: 's1', role: 'assistant', content: '답', model: 'local-llm:m1' });
    });
});
