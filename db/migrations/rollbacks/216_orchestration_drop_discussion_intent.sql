-- Rollback 216 — 구 열 discussion_intent 를 다시 만들고 중립 열 값으로 채운다(두 열은 같은 뜻이라 값이 복원된다).
ALTER TABLE orchestration_dispatch_decisions
    ADD COLUMN IF NOT EXISTS discussion_intent BOOLEAN NOT NULL DEFAULT false;
UPDATE orchestration_dispatch_decisions
   SET discussion_intent = true
 WHERE addon_tool_intent AND NOT discussion_intent;
