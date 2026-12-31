-- 259: 에이전트 작업 승인 기록에 대상 서버를 남긴다 (approval-server-binding)
--
-- 승인을 물을 때 정한 외부 서버(server_id·server_name)를 승인 행에 함께 적는다. 재시작 뒤 저장된 결정은
-- 도구·인자에 더해 서버까지 같을 때만 이어받고, 승인 카드·대기 목록·감사 이력은 서버 이름을 보인다.
-- 서버를 정하지 못한 호출은 server_id 가 NULL 이고 server_name 에 호출이 댄 이름만 남는다.
-- 기존 행은 둘 다 NULL 이다(소급 채움 없음).
-- 멱등(ADD COLUMN IF NOT EXISTS). 되돌리기: rollbacks/259_agent_task_approval_server.sql

ALTER TABLE agent_task_approvals ADD COLUMN IF NOT EXISTS server_id TEXT;
ALTER TABLE agent_task_approvals ADD COLUMN IF NOT EXISTS server_name TEXT;

COMMENT ON COLUMN agent_task_approvals.server_id IS '승인을 물을 때 정한 대상 서버 id — 정하지 못했으면 NULL. 이어받기는 이 값이 같을 때만 한다(259).';
COMMENT ON COLUMN agent_task_approvals.server_name IS '대상 서버 이름 — 서버를 정하지 못한 호출은 호출이 댄 이름(args.server 또는 이름의 접두). 표시용이다(259).';
