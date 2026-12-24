-- Migration 246 — RSI 후보와 제안 사이클 (2026-12-25)
--
-- 루브릭 하나를 구현 하나(프롬프트 지침·스킬 개정·절차·도구 가이드 중 하나)로 옮긴 제안이다. 이 표에 있다고 프롬프트에 들어가지 않는다 —
-- 평가·게이트·관리자 승인을 거친 뒤의 일이고, 여기서는 늘 초안(draft)으로 시작한다.
--   · 범위(scope)는 비울 수 없다. 전역 후보는 만들지 못한다.
--   · code_patch 는 자리만 있다. 만드는 코드는 아직 없다.
--   · candidate_hash 는 같은 범위의 같은 제안을 두 번 넣지 않게 한다(띄어쓰기·문장부호·대소문자는 보지 않는다).
--   · 루브릭이 지워지면(계정 삭제로 근거가 모두 사라진 때) 후보도 함께 지워진다.
-- rsi_cycles 는 진단·제안 한 바퀴의 기록이다. 돌고 있는 사이클은 하나뿐이고(부분 고유 인덱스), 쓴 토큰과 결과를 남긴다.
-- 채우는 곳: apps/api/src/rsi/proposer.ts 와 rsi/cycle.ts. RSI_ENABLED 가 꺼져 있으면 아무것도 쓰지 않는다.
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다. 243(rsi_rubrics)이 먼저 있어야 한다.
-- 되돌리기: rollbacks/246_rsi_candidates.sql

CREATE TABLE IF NOT EXISTS rsi_cycles (
    id             BIGSERIAL PRIMARY KEY,
    trigger        TEXT NOT NULL CHECK (trigger IN ('schedule', 'admin')),
    status         TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
    budget_tokens  INTEGER NOT NULL CHECK (budget_tokens > 0),
    tokens_used    INTEGER NOT NULL DEFAULT 0,
    result         JSONB NOT NULL DEFAULT '{}'::jsonb,   -- 건수와 버린 이유, 제안에 실패한 루브릭 id. 글은 싣지 않는다
    started_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at   TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_rsi_cycles_one_running ON rsi_cycles ((TRUE)) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS idx_rsi_cycles_started ON rsi_cycles (started_at DESC);

CREATE TABLE IF NOT EXISTS rsi_candidates (
    id               BIGSERIAL PRIMARY KEY,
    rubric_id        BIGINT NOT NULL REFERENCES rsi_rubrics(id) ON DELETE CASCADE,
    cycle_id         BIGINT REFERENCES rsi_cycles(id) ON DELETE SET NULL,
    kind             TEXT NOT NULL CHECK (kind IN ('prompt', 'skill', 'procedural', 'tool_guide', 'code_patch')),
    surface          TEXT NOT NULL CHECK (surface IN ('agent_task', 'chat', 'code_agent')),
    scope_type       TEXT NOT NULL CHECK (scope_type IN ('agent', 'task_type', 'repo', 'model')),
    scope_id         TEXT NOT NULL CHECK (btrim(scope_id) NOT IN ('', '*')),
    target           TEXT,                          -- 스킬 id(skill) 또는 도구 이름(tool_guide)
    parent_version   TEXT,                          -- 고칠 스킬 본문의 해시 — 그사이 본문이 바뀌었으면 적용하지 않는다
    replaces         TEXT NOT NULL DEFAULT '',      -- 지울 글(skill). 비어 있으면 더하기만 한다
    content          TEXT NOT NULL CHECK (content <> ''),
    hypothesis       TEXT NOT NULL,                 -- 무엇이 왜 좋아지는가 — 사전 등록에 옮긴다
    editor_id        TEXT NOT NULL,                 -- 제안기 판(프롬프트 해시)
    generator_model  TEXT,
    budget_used      INTEGER NOT NULL DEFAULT 0,    -- 이 제안을 만드는 데 쓴 토큰
    candidate_hash   CHAR(64) NOT NULL UNIQUE,
    status           TEXT NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'pilot', 'sealed', 'gated', 'approved', 'canary', 'active', 'demoted', 'rejected', 'expired')),
    expires_at       TIMESTAMPTZ NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((kind IN ('skill', 'tool_guide')) = (target IS NOT NULL)),
    CHECK (kind = 'skill' OR replaces = '')
);

CREATE INDEX IF NOT EXISTS idx_rsi_candidates_status ON rsi_candidates (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rsi_candidates_scope ON rsi_candidates (surface, scope_type, scope_id);
CREATE INDEX IF NOT EXISTS idx_rsi_candidates_rubric ON rsi_candidates (rubric_id);

COMMENT ON TABLE rsi_cycles IS 'RSI 진단·제안 사이클 기록 — 예산·쓴 토큰·결과 건수(246)';
COMMENT ON TABLE rsi_candidates IS 'RSI 후보 — 루브릭 하나를 구현 하나로 옮긴 제안. 이 표만으로는 주입되지 않는다(246)';
