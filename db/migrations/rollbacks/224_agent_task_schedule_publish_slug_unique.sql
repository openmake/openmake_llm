-- Rollback 224 — 게시 slug 유일 인덱스를 걷는다.
-- 걷으면 여러 스케줄이 다시 같은 slug 로 게시할 수 있다(224 이전 — 다른 사용자의 latest.html 을 덮어쓴다).
-- 계정 삭제는 코드를 그대로 둬도 다른 사용자의 게시본을 지우지 않는다: 다른 사용자(또는 소유자 없는) 스케줄도 쓰는 slug(대소문자 무시)의
-- 게시 디렉토리는 남긴다(data/user-manager-file-cleanup 의 방어 분기 — 인덱스가 있으면 닿지 않는다). 대신 그런 디렉토리에 있던
-- 삭제한 사용자의 게시본도 남는다(224 이전과 같다).
-- 224 가 비운 slug 는 되살리지 않는다(어느 값이었는지 남기지 않았다 — 게시를 멈췄을 뿐 파일은 지우지 않았다).
DROP INDEX IF EXISTS uq_agent_task_schedules_publish_slug;
COMMENT ON COLUMN agent_task_schedules.publish_slug IS NULL;
