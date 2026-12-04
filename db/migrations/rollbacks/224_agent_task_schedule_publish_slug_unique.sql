-- Rollback 224 — 게시 slug 유일 인덱스를 걷는다(코드도 함께 되돌릴 것).
-- ⚠️ 224 이후 코드는 slug 를 스케줄 하나만 쓴다고 보고, 계정을 지울 때 그 사용자 스케줄의 slug 디렉토리를 다른 스케줄 확인 없이 지운다.
--    인덱스만 걷고 코드를 두면 여러 스케줄이 다시 같은 slug 를 쓸 수 있어, 다른 사용자의 게시본까지 지울 수 있다.
-- 224 가 비운 slug 는 되살리지 않는다(어느 값이었는지 남기지 않았다 — 게시를 멈췄을 뿐 파일은 지우지 않았다).
DROP INDEX IF EXISTS uq_agent_task_schedules_publish_slug;
COMMENT ON COLUMN agent_task_schedules.publish_slug IS NULL;
