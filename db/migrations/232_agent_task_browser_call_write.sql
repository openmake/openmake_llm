-- 공유 브라우저 호출의 쓰기 포함 여부 — 선점(running) 때 정규화한 액션으로 정해 남긴다.
-- 결과를 받지 못한 채 닫히는 호출(재시작 대조·강제 인계·유휴 정리)에서 읽기 전용이던 호출을 미해결 쓰기로 남기지 않는다.
-- NULL = 모름(이 열 전에 시작한 호출) — 쓰기로 본다.
ALTER TABLE agent_task_browser_calls ADD COLUMN IF NOT EXISTS has_write BOOLEAN;
