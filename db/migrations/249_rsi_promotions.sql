-- Migration 249 — RSI 승격 상태와 카나리 참여자 (2026-12-25)
--
-- rsi_promotions: 관리자가 승인한 후보가 지금 어느 단계에 있는가. 행은 승인할 때만 생기므로 승인 없이 적용되는 지침은 없다.
--   approved → canary(admin → opt_in → all) → active, 어느 단계에서든 demoted. rsi_candidates.status 와 한 문장으로 함께 바뀐다.
--   만료는 여기에 두지 않는다 — rsi_candidates.expires_at 하나만 본다. 후보가 지워지면 함께 지워진다.
-- rsi_canary_opt_ins: 카나리에 참여하겠다고 한 사용자. 계정이 지워지면 함께 지워진다.
-- 채우는 곳: apps/api/src/rsi/promotion.ts. 읽는 곳: apps/api/src/rsi/guidance.ts.
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다. 246·248 이 먼저 있어야 한다.
-- 되돌리기: rollbacks/249_rsi_promotions.sql

CREATE TABLE IF NOT EXISTS rsi_promotions (
    id                BIGSERIAL PRIMARY KEY,
    candidate_id      BIGINT NOT NULL UNIQUE REFERENCES rsi_candidates(id) ON DELETE CASCADE,
    gate_report_id    BIGINT NOT NULL REFERENCES rsi_gate_reports(id) ON DELETE CASCADE,   -- 승인의 근거가 된 판정
    stage             TEXT NOT NULL DEFAULT 'approved' CHECK (stage IN ('approved', 'canary', 'active', 'demoted')),
    canary_stage      TEXT CHECK (canary_stage IN ('admin', 'opt_in', 'all')),
    approved_by       TEXT NOT NULL CHECK (btrim(approved_by) <> ''),   -- 관리자 계정 id. 계정이 지워져도 승인 기록은 남긴다
    approved_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    stage_changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    history           JSONB NOT NULL DEFAULT '[]'::jsonb,   -- 단계를 옮긴 기록 [{stage, canary_stage, by, at, reason}]
    CHECK ((stage = 'canary') = (canary_stage IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_rsi_promotions_live ON rsi_promotions (stage) WHERE stage IN ('canary', 'active');

CREATE TABLE IF NOT EXISTS rsi_canary_opt_ins (
    user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    opted_in_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE rsi_promotions IS 'RSI 승격 상태 — 관리자가 승인한 후보만 행이 생긴다(249)';
COMMENT ON TABLE rsi_canary_opt_ins IS 'RSI 카나리에 참여하겠다고 한 사용자(249)';
