-- Migration 247 — RSI 거부 원장 (2026-12-25)
--
-- 비평·게이트·관리자가 물린 후보를 남겨 같은 제안이 다시 올라오지 않게 한다.
--   · 후보의 글은 싣지 않는다. 견주는 것은 candidate_hash(띄어쓰기·문장부호·대소문자를 뺀 해시)와 이유 코드다.
--   · 한 해시에 한 줄이다. 먼저 남은 이유를 지킨다.
--   · 후보·루브릭이 지워져도 남아야 하므로 외래 키를 두지 않는다. 사용자 id 와 증거는 싣지 않는다.
-- 채우는 곳: apps/api/src/rsi/critic.ts(비평), 이후 게이트와 관리자 결정.
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다.
-- 되돌리기: rollbacks/247_rsi_rejections.sql

CREATE TABLE IF NOT EXISTS rsi_rejections (
    id              BIGSERIAL PRIMARY KEY,
    candidate_hash  CHAR(64) NOT NULL UNIQUE,
    stage           TEXT NOT NULL CHECK (stage IN ('critic', 'gate', 'admin')),
    reasons         TEXT[] NOT NULL CHECK (cardinality(reasons) > 0),
    rubric_id       BIGINT,
    kind            TEXT NOT NULL,
    surface         TEXT NOT NULL,
    scope_type      TEXT NOT NULL,
    scope_id        TEXT NOT NULL,
    gate_snapshot   JSONB NOT NULL DEFAULT '{}'::jsonb,   -- 판정에 쓴 수치와 견준 대상의 id. 글은 싣지 않는다
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rsi_rejections_created ON rsi_rejections (created_at DESC);

COMMENT ON TABLE rsi_rejections IS 'RSI 거부 원장 — 물린 후보의 해시와 이유. 같은 제안의 재등장을 막는다(247)';
