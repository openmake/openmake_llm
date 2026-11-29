-- Migration 214 — 제거된 내장 에이전트 팩의 시스템 스킬 보관 (2026-11-29)
--
-- 18개 산업 에이전트 팩(industry-pack)을 레포에서 지웠다. 팩 스킬 보관은 발견된 팩의 매니페스트 패턴으로만 도므로,
-- 팩이 사라지면 그 팩이 심은 스킬이 active 로 남아 카탈로그·주입에 계속 나온다 — 같은 패턴으로 한 번 보관한다.
-- Base 스킬(agents/prompts/<파일>)과 사용자 스킬(created_by 있음)은 걸리지 않는다. 삭제하지 않으므로 사용 이력은 남고,
-- 코드를 되돌리면 시더 upsert 가 active 로 되살린다. addon_installations 행도 관리자 결정 보존을 위해 그대로 둔다.
UPDATE agent_skills
   SET status = 'archived', updated_at = NOW()
 WHERE created_by IS NULL
   AND status = 'active'
   AND source_path LIKE 'agents/prompts/%/%';
