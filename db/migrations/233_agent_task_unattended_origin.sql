-- 233: 에이전트 작업의 무인 출처(예약·트리거) 보존 — 재개된 작업도 무인으로 판단한다 (role-model-switch 추가 지시)
--
-- 예약 실행기·트리거가 만든 작업은 답할 사람이 없어 배정 외부 모델을 못 쓸 때 묻지 않고 로컬로 전환한다(auto).
-- 출처는 실행 입력(unattendedOrigin)으로만 넘어와, 다른 이유로 주차했다 재개되면(입력을 행에서 다시 만든다) 사람이 만든
-- 작업처럼 사용자 설정(기본 ask)으로 돌아가 답할 사람 없는 질문을 냈다. 기존 열로는 알 수 없다 — 트리거는 마지막 작업 id 만
-- 남기고(다음 발화가 덮어쓴다) 예약 실행 기록은 기록 실패를 삼킨다.
-- NULL 은 사람이 만든 작업(기존 행 포함 — 백필하지 않는다). 이어가기 후속은 부모 값을 물려받는다.
-- 멱등(ADD COLUMN IF NOT EXISTS). 되돌리기: rollbacks/233_agent_task_unattended_origin.sql

ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS unattended_origin TEXT
    CHECK (unattended_origin IN ('schedule', 'trigger'));

COMMENT ON COLUMN agent_tasks.unattended_origin IS '무인 출처(schedule|trigger) — 예약·트리거가 만든 작업. 재개 때 무인 판단(역할 모델 전환 auto)에 쓴다. NULL 은 사람이 만든 작업.';
