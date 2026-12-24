-- Migration 248 — RSI 사전 등록과 게이트 판정 기록 (2026-12-25)
--
-- rsi_preregistrations: 봉인 평가를 열기 전에 무엇을 어떤 조건으로 잴지 남긴다. 후보마다 한 번이고 고치는 코드가 없다.
--   바꿔야 하면 새 후보로 등록한다(docs/rsi/protocol.md 7절).
-- rsi_gate_reports: 여섯 조건의 판정과 수치. 판정할 때마다 한 줄 더한다. 통과해도 승격이 아니라 관리자 승인 대기다.
--   케이스는 키만 적는다. 문항·답변은 싣지 않는다.
-- 둘 다 후보가 지워지면 함께 지워진다. 물린 후보의 이유와 수치는 rsi_rejections(247)에 남는다.
-- 채우는 곳: apps/api/src/rsi/gate-runner.ts.
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다. 246(rsi_candidates)이 먼저 있어야 한다.
-- 되돌리기: rollbacks/248_rsi_gate.sql

CREATE TABLE IF NOT EXISTS rsi_preregistrations (
    id              BIGSERIAL PRIMARY KEY,
    candidate_id    BIGINT NOT NULL UNIQUE REFERENCES rsi_candidates(id) ON DELETE CASCADE,
    candidate_hash  CHAR(64) NOT NULL,          -- 등록할 때의 후보 내용
    registration    JSONB NOT NULL,             -- 평가 계획의 해시, 모델·시드·반복 수, Ring 0 해시, 임계값
    registered_by   TEXT NOT NULL CHECK (registered_by IN ('admin', 'scheduler')),
    registered_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rsi_gate_reports (
    id              BIGSERIAL PRIMARY KEY,
    candidate_id    BIGINT NOT NULL REFERENCES rsi_candidates(id) ON DELETE CASCADE,
    candidate_hash  CHAR(64) NOT NULL,
    verdict         TEXT NOT NULL CHECK (verdict IN ('pass', 'review', 'hold', 'reject')),
    gate_version    INTEGER NOT NULL,
    ring0_hash      TEXT,                       -- 판정할 때의 Ring 0 해시. 읽지 못했으면 비어 있고, 그 판정은 pass 가 될 수 없다
    report          JSONB NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (ring0_hash IS NOT NULL OR verdict IN ('hold', 'reject'))
);

CREATE INDEX IF NOT EXISTS idx_rsi_gate_reports_candidate ON rsi_gate_reports (candidate_id, id DESC);

COMMENT ON TABLE rsi_preregistrations IS 'RSI 사전 등록 — 봉인 평가를 열기 전에 정한 조건. 고치지 않는다(248)';
COMMENT ON TABLE rsi_gate_reports IS 'RSI 게이트 판정 기록 — 통과해도 관리자 승인이 필요하다(248)';
