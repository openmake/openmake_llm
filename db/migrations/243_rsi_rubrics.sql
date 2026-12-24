-- Migration 243 — RSI 행동 루브릭 (2026-12-25)
--
-- 실패 증거 묶음에서 뽑은 "어떤 상황에서 무엇을 해야 하는가" 초안이다. 이 표에 있다고 프롬프트에 들어가지 않는다 —
-- 제안·평가·승인을 거친 뒤의 일이고, 여기서는 늘 초안(draft)으로 시작한다.
--   · rsi_rubric_evidence 가 근거 링크다. 배열 대신 표로 둬서 없는 증거를 가리킬 수 없고, 계정 삭제로 증거가 사라지면 링크도 사라진다.
--   · 근거가 하나도 남지 않은 루브릭과 만료된 초안은 보존 정리가 지운다(rsi/evidence-scheduler). 루브릭이 인용한 증거는 그동안 지우지 않는다.
--   · content_hash 는 같은 범위의 같은 루브릭을 두 번 넣지 않게 한다.
-- 채우는 곳: apps/api/src/rsi/rubric.ts 하나.
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다. 242(rsi_evidence)가 먼저 있어야 한다.
-- 되돌리기: rollbacks/243_rsi_rubrics.sql

CREATE TABLE IF NOT EXISTS rsi_rubrics (
    id               BIGSERIAL PRIMARY KEY,
    surface          TEXT NOT NULL CHECK (surface IN ('agent_task', 'chat', 'code_agent')),
    scope_type       TEXT NOT NULL CHECK (scope_type IN ('agent', 'task_type', 'repo', 'model')),
    scope_id         TEXT NOT NULL,
    behavior         TEXT NOT NULL,
    context          TEXT NOT NULL,
    boundary         TEXT NOT NULL,
    counterexamples  TEXT[] NOT NULL CHECK (cardinality(counterexamples) > 0),
    status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'accepted', 'rejected', 'retired')),
    version          INTEGER NOT NULL DEFAULT 1,
    generator_model  TEXT,
    content_hash     CHAR(64) NOT NULL UNIQUE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rsi_rubric_evidence (
    rubric_id    BIGINT NOT NULL REFERENCES rsi_rubrics(id) ON DELETE CASCADE,
    evidence_id  BIGINT NOT NULL REFERENCES rsi_evidence(id) ON DELETE CASCADE,
    PRIMARY KEY (rubric_id, evidence_id)
);

CREATE INDEX IF NOT EXISTS idx_rsi_rubrics_status ON rsi_rubrics (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rsi_rubrics_scope ON rsi_rubrics (scope_type, scope_id);
CREATE INDEX IF NOT EXISTS idx_rsi_rubric_evidence_evidence ON rsi_rubric_evidence (evidence_id);

COMMENT ON TABLE rsi_rubrics IS 'RSI 행동 루브릭 초안 — 행동·적용 맥락·경계·반례. 근거는 rsi_rubric_evidence. 이 표만으로는 주입되지 않는다(243)';
