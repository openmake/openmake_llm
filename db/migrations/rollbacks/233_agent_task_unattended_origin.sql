-- 233 되돌리기: 무인 출처 칸 제거(CHECK 제약은 칸과 함께 지워진다).
ALTER TABLE agent_tasks DROP COLUMN IF EXISTS unattended_origin;
