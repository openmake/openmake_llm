-- Migration 215 — add-on 도구 의도 backfill 재실행 (2026-11-30, PR-H1-4)
--
-- 이 배포부터 코드는 중립 열 addon_tool_intent(196)만 읽고 쓴다. 196 이후 구 코드로 되돌린 동안 구 열만 기록된 행이
-- 있으면 옮긴다(196 과 같은 문장, 멱등). 구 열은 NOT NULL DEFAULT false 라 새 코드가 값을 주지 않아도 INSERT 된다.
-- 구 열 DROP 은 다음 배포(PR-H1-5) — 그때까지는 코드만 되돌려도 구 코드가 두 열을 OR 로 세어 동작한다.
UPDATE orchestration_dispatch_decisions
   SET addon_tool_intent = true
 WHERE discussion_intent AND NOT addon_tool_intent;

COMMENT ON COLUMN orchestration_dispatch_decisions.addon_tool_intent IS
    'add-on 기여 오케스트레이션 도구의 의도 프리필터 적중 (086 구 열의 중립 이름).';
