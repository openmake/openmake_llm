-- Rollback 241 — 2단계 원칙: 중단된 답을 저장하는 코드(addMessage 의 interrupted)를 되돌려 배포한 뒤 실행한다.
-- 되돌리면 본문이 빈 중단 답은 상태 없이 빈 답으로 남는다 — 함께 지운다.
DELETE FROM conversation_messages WHERE interrupted AND content = '';
ALTER TABLE conversation_messages DROP COLUMN IF EXISTS interrupted;
