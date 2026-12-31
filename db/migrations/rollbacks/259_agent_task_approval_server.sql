-- 259 되돌리기: 승인 기록의 대상 서버 칸 제거. 이 칸을 쓰는 코드(AgentTaskApprovalRepository)를 먼저 되돌린 뒤 돌린다 —
-- 코드가 남아 있으면 승인 저장 INSERT 가 없는 칸을 가리켜 실패한다.
ALTER TABLE agent_task_approvals DROP COLUMN IF EXISTS server_id;
ALTER TABLE agent_task_approvals DROP COLUMN IF EXISTS server_name;
