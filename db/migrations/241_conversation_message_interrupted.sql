-- 241: 중단된 답의 상태 (2026-12-24)
-- 사용자가 멈췄거나 새 요청이 대체해 끝까지 받지 못한 턴은 답 행이 없어, 다시 연 대화에 답 없는 질문만 남았다.
-- 그때까지 받은 본문(없으면 빈 글)과 함께 이 표시를 남긴다(chat/interrupted-answer). 이 열 이전의 답은 FALSE — 화면은 종전대로다.
ALTER TABLE conversation_messages ADD COLUMN IF NOT EXISTS interrupted BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN conversation_messages.interrupted IS '끝까지 받지 못하고 중단된 답(241) — 본문은 그때까지 받은 글, 없으면 빈 글';
