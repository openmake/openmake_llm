-- Migration 242 — RSI 증거 원장 (2026-12-25)
--
-- 에이전트 작업·채팅·코드 에이전트에서 난 실패·성공 신호를 같은 모양으로 모은다. 루브릭과 제안이 "어떤 실패에서 나왔는지"를 가리키는 근거다.
--   · 대화·작업 본문은 넣지 않는다. 원본은 기존 표(agent_tasks·chat_requests·conversation_messages)에 있고 task_ref 가 가리킨다.
--   · masked_payload 는 정규화한 값(오류 종류·도구 이름·판정)과, 클라이언트가 올린 짧은 요약을 다시 마스킹한 것이다.
--   · hash 는 같은 종류의 신호를 묶는 지문이다(횟수는 뺀다).
--   · dedupe_key 는 같은 신호를 두 번 넣지 않게 한다. 없으면(NULL) 매번 새 행이다.
--   · 계정을 지우면 함께 지워진다(ON DELETE CASCADE). 보존 기간은 RSI_EVIDENCE_RETENTION_DAYS(기본 90일).
-- 채우는 곳: apps/api/src/rsi/evidence-ledger.ts 하나. RSI_ENABLED 가 꺼져 있으면 아무것도 쓰지 않는다.
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다.
-- 되돌리기: rollbacks/242_rsi_evidence.sql

CREATE TABLE IF NOT EXISTS rsi_evidence (
    id             BIGSERIAL PRIMARY KEY,
    ts             TIMESTAMPTZ NOT NULL,
    recorded_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    user_id        TEXT REFERENCES users(id) ON DELETE CASCADE,
    surface        TEXT NOT NULL CHECK (surface IN ('agent_task', 'chat', 'code_agent')),
    source         TEXT NOT NULL DEFAULT 'server' CHECK (source IN ('server', 'client')),
    signal_type    TEXT NOT NULL CHECK (signal_type IN ('task_outcome', 'tool_error', 'approval_denied', 'user_feedback', 'turn_interrupted', 'reasoning_only')),
    outcome        TEXT NOT NULL CHECK (outcome IN ('success', 'failure', 'cancelled', 'denied', 'timeout', 'unknown')),
    scope_type     TEXT NOT NULL CHECK (scope_type IN ('agent', 'task_type', 'repo', 'model')),
    scope_id       TEXT NOT NULL,
    agent_id       TEXT,
    model_id       TEXT,
    task_ref       TEXT,
    masked_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    hash           CHAR(64) NOT NULL,
    dedupe_key     TEXT UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_rsi_evidence_recorded ON rsi_evidence (recorded_at);
CREATE INDEX IF NOT EXISTS idx_rsi_evidence_scope ON rsi_evidence (scope_type, scope_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_rsi_evidence_task_ref ON rsi_evidence (task_ref) WHERE task_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_rsi_evidence_user ON rsi_evidence (user_id) WHERE user_id IS NOT NULL;

COMMENT ON TABLE rsi_evidence IS 'RSI 증거 원장 — 정규화한 신호와 지문만 둔다. 본문은 기존 표에 있고 task_ref 가 가리킨다(242)';
