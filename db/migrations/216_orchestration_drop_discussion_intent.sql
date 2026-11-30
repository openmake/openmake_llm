-- Migration 216 — orchestration_dispatch_decisions 의 구 열 discussion_intent(086) 제거 (PR-H1-5)
--
-- 코드 참조는 215 배포(v1.158.0)에서 없앴다 — 2단계 삭제의 두 번째 단계. 215 뒤 구 코드로 되돌린 동안 구 열만 기록된
-- 행이 있을 수 있어 지우기 직전에 한 번 더 옮긴다. 구 열이 없으면 아무것도 하지 않는다(멱등).
-- ⚠️ 이 뒤에 코드를 v1.158.0 이전으로 되돌리면 셰도우 INSERT 가 실패한다(fire-and-forget — 채팅은 막히지 않고 경고만).
--    그때는 rollbacks/216_orchestration_drop_discussion_intent.sql 을 먼저 적용한다.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_attribute
         WHERE attrelid = 'orchestration_dispatch_decisions'::regclass
           AND attname = 'discussion_intent' AND NOT attisdropped
    ) THEN
        UPDATE orchestration_dispatch_decisions
           SET addon_tool_intent = true
         WHERE discussion_intent AND NOT addon_tool_intent;
        ALTER TABLE orchestration_dispatch_decisions DROP COLUMN discussion_intent;
    END IF;
END $$;
