-- 234 되돌리기: 스텝 거절 표지 칸 제거. 이 칸을 쓰는 코드(AgentTaskRepository.addAgentTaskStep)를 먼저 되돌린 뒤 돌린다 —
-- 코드가 남아 있으면 스텝 저장 INSERT 가 없는 칸을 가리켜 실패한다.
ALTER TABLE agent_task_steps DROP COLUMN IF EXISTS denial;
