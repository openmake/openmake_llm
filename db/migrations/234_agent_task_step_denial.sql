-- 234: 에이전트 작업 스텝의 거절 표지 — 실행하지 않은 도구 호출(승인 거절·정책 거절)을 구조로 남긴다 (task-step-denied, 2026-12-19)
--
-- 작업 화면(스텝 목록·상세)은 tool_result 스텝의 글만 보여, 승인을 받지 못한 호출과 정책이 막은 호출(역할 게이트·정책 훅·
-- 반출 관문·위험 인자/작업 폴더 밖 경로·SSRF)이 일반 실패("Error: …")와 구분되지 않았다. 거절한 자리(승인 게이트·디스패처·
-- 보안 실행기·task 도구 실행부)가 아는 종류를 그대로 싣는다 — 결과 글로 되짚어 채우지 않는다. 어휘는 채팅 도구 카드 요약과 같다:
--   {"deniedReason":"user|timeout|unattended|policy_floor"}(승인 거절) · {"deniedPolicy":"role|hook|egress|args|ssrf"}(정책 거절)
-- NULL 은 거절이 아닌 스텝(기존 행 포함 — 소급 분류하지 않는다). status 칸의 뜻·값은 그대로다(늘 completed).
-- 멱등(ADD COLUMN IF NOT EXISTS). 되돌리기: rollbacks/234_agent_task_step_denial.sql

ALTER TABLE agent_task_steps ADD COLUMN IF NOT EXISTS denial JSONB;

COMMENT ON COLUMN agent_task_steps.denial IS '실행하지 않은 도구 호출의 거절 표지 — {deniedReason}(승인 거절 사유) 또는 {deniedPolicy}(정책 거절 종류), services/agent-task/step-denial. 거절한 자리가 싣는다. NULL 은 거절이 아닌 스텝.';
