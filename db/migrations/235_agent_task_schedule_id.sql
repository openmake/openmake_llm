-- 235: 에이전트 작업이 어느 예약의 실행인지 — 다시 도는 예약 작업도 예약 전용 입력으로 돈다 (schedule-recovery-inputs)
--
-- 예약 실행기의 처음 실행에는 예약 전용 입력(종료 결과 반영 — 연속 실패·모델 미도달 재실행, 완료 산출물 게시, "보고할 것 없음" 안내,
-- 예약 총 예산)이 붙는다. 부팅 복구·주차 재개·후속 세그먼트로 다시 도는 실행은 행만으로 입력을 다시 만드는데, 행에는 예약 작업이라는
-- 것(233 unattended_origin)만 있고 어느 예약인지가 없어 이 입력이 빠졌다. 다시 도는 실행이 이 칸으로 예약을 찾는다
-- (services/agent-task/schedule-run-inputs). 이어가기 후속은 부모 값을 물려받는다.
--
-- FK 는 두지 않는다 — 예약 쪽 다른 칸과 같다(068 agent_task_schedule_runs.schedule_id·065 last_task_id 모두 FK 없음). 예약이 지워지면
-- 값이 남지만 다시 도는 실행이 예약을 찾지 못해 예약 전용 입력 없이 종전처럼 돈다. 작업 쪽에서 예약 id 로 찾는 질의가 없어 색인도 없다.
--
-- 백필: 무인 출처가 예약인 행(233)만, 아직 비어 있는 칸만(멱등). 근거는 둘 — 발화 이력의 'fired' 행(068 — 발화가 만든 작업, 기록 실패는
-- 삼켜 빠질 수 있다)과 예약의 마지막 작업(065 last_task_id — 건너뛴 발화는 바꾸지 않아 늘 그 예약이 만든 작업이다). 233 전의 행은
-- 출처가 없어 채우지 않는다. agent_tasks 에는 UPDATE 트리거가 없어 updated_at 은 그대로다(겹침 판단·복구 창이 그 값을 본다).
-- 멱등(ADD COLUMN IF NOT EXISTS·NULL 인 칸만 채움). 되돌리기: rollbacks/235_agent_task_schedule_id.sql

ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS schedule_id TEXT;

UPDATE agent_tasks t SET schedule_id = r.schedule_id
  FROM (SELECT DISTINCT ON (task_id) task_id, schedule_id FROM agent_task_schedule_runs
         WHERE outcome = 'fired' AND task_id IS NOT NULL ORDER BY task_id, created_at DESC) r
 WHERE r.task_id = t.id AND t.schedule_id IS NULL AND t.unattended_origin = 'schedule';

UPDATE agent_tasks t SET schedule_id = s.id
  FROM agent_task_schedules s
 WHERE s.last_task_id = t.id AND t.schedule_id IS NULL AND t.unattended_origin = 'schedule';

COMMENT ON COLUMN agent_tasks.schedule_id IS '이 작업을 만든 예약(agent_task_schedules.id, FK 없음) — 다시 도는 실행(부팅 복구·주차 재개·후속 세그먼트)이 예약 전용 입력을 되살릴 때 쓴다. NULL 은 예약이 만든 작업이 아님(233 전의 예약 작업 포함).';
