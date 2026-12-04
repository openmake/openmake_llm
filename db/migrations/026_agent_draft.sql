-- ============================================================
-- 026_agent_draft.sql — custom_agents 에 status + manifest_meta 추가
-- ============================================================
-- 목적: Phase 3 (Agent ingest) 의 draft 워크플로 지원
-- 기존 row 호환: status DEFAULT 'active', manifest_meta NULL
-- 멱등 ADD COLUMN IF NOT EXISTS
--
-- custom_agents 는 222 가 지웠고 baseline(002-schema)에도 없다 — 새 DB 에는 이 표가 없어
-- 여기서 멈추지 않게 표가 있을 때만 적용한다. 이미 적용된 DB 는 다시 돌지 않으므로 동작이 같다.
-- ============================================================

DO $$
BEGIN
    IF to_regclass('custom_agents') IS NOT NULL THEN
        ALTER TABLE custom_agents
          ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('draft', 'active', 'archived'));

        ALTER TABLE custom_agents
          ADD COLUMN IF NOT EXISTS manifest_meta JSONB;

        CREATE INDEX IF NOT EXISTS idx_custom_agents_status_created_by
          ON custom_agents (status, created_by)
          WHERE status = 'draft';
    END IF;
END $$;
