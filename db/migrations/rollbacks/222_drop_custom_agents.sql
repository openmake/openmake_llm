-- Rollback 222 — 옛 custom_agents 표 재생성(002-schema 의 정의 + 026 의 status·manifest_meta + 색인 셋).
--
-- ⚠️ 표의 모양만 되돌린다. 222 가 지운 행은 되살릴 수 없다 — 필요하면 222 적용 전 백업에서 복원할 것.
-- agent_feedback.agent_id → custom_agents 외래 키는 다시 걸지 않는다 — 099 가 같은 이유(산업 에이전트 id
-- 피드백 거부)로 지운 것이고, 지금 코드도 이 표가 아닌 에이전트 id 를 그대로 저장한다.
-- 이 파일은 runner 가 스캔하지 않는다(rollbacks/ 는 비재귀 스캔 밖) — 손으로 적용하고 migration_versions 의 222 행을 지운다.

CREATE TABLE IF NOT EXISTS custom_agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    system_prompt TEXT NOT NULL,
    keywords JSONB,
    category TEXT,
    emoji TEXT DEFAULT '🤖',
    temperature REAL,
    max_tokens INTEGER,
    created_by TEXT REFERENCES users(id) ON DELETE CASCADE,
    enabled BOOLEAN DEFAULT TRUE,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'archived')),
    manifest_meta JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_custom_agents_created_by ON custom_agents(created_by);
CREATE INDEX IF NOT EXISTS idx_custom_agents_enabled ON custom_agents(enabled);
CREATE INDEX IF NOT EXISTS idx_custom_agents_status_created_by
    ON custom_agents (status, created_by)
    WHERE status = 'draft';
