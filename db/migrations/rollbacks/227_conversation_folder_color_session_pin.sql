-- Rollback 227 — 2단계 원칙: 폴더 색 · 고정을 읽고 쓰는 코드를 되돌려 배포한 뒤 실행한다(목록 조회가 pinned_at 을 정렬에 쓴다).
DROP INDEX IF EXISTS idx_sessions_pinned;
ALTER TABLE conversation_sessions DROP COLUMN IF EXISTS pinned_at;
ALTER TABLE conversation_folders DROP COLUMN IF EXISTS color;
