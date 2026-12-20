-- 235 되돌리기: 작업의 예약 id 칸 제거. 코드를 먼저 되돌린 뒤 적용한다 — 235 를 아는 코드는 예약 발화 때 이 칸에 쓴다.
ALTER TABLE agent_tasks DROP COLUMN IF EXISTS schedule_id;
