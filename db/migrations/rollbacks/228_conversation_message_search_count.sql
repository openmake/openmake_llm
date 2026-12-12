-- Rollback 228 — 2단계 원칙: 검색 횟수를 저장하는 코드(addMessage 의 search_count)를 되돌려 배포한 뒤 실행한다.
ALTER TABLE conversation_messages DROP COLUMN IF EXISTS search_count;
