/**
 * 중단된 답(conversation_messages.interrupted, 241)을 읽는 규칙 — 이 표를 읽는 SQL 이 함께 쓴다.
 *
 * @module data/interrupted-rows
 */

/**
 * SQL 조건: 글 없이 중단된 답이 아닌 행 — 그런 답은 대화 화면과 본인 데이터 내보내기(표시가 함께 나간다)에만 남긴다.
 * 메시지·답변 수, 관리자 목록·CSV 에서는 빈 답으로 섞이므로 뺀다. alias 는 코드에 적은 별칭만 받는다(사용자 값 금지).
 */
export const notBlankInterrupted = (alias = 'conversation_messages'): string => `NOT (${alias}.interrupted AND ${alias}.content = '')`;

/** 대화 순서 — 새 질문이 앞 답을 중단시키므로, 같은 밀리초에 저장됐으면 중단된 답이 그 질문보다 먼저다. 나머지는 저장한 순서 */
export const MESSAGE_ORDER = 'created_at ASC, interrupted DESC, id ASC';
/** 같은 순서를 뒤에서부터 — 최근 몇 건만 자를 때 쓴다 */
export const MESSAGE_ORDER_NEWEST_FIRST = 'created_at DESC, interrupted ASC, id DESC';
