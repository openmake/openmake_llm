-- Migration 254 — RSI 신호 수집 끄기 (2026-12-25)
--
-- 사용자가 "개선용 신호 수집" 을 껐는가. 끄면 그 사용자의 새 신호를 rsi_evidence 에 넣지 않고, 이미 모은 것도 지운다.
--   · 행이 없으면 모은다. 한 번이라도 끈 사용자만 행이 생기고, 다시 켜면 collecting 만 바뀐다.
--   · changed_at 보다 앞선 신호는 다시 켠 뒤에도 넣지 않는다 — 꺼 둔 동안의 것을 나중에 거슬러 모으지 않는다.
--   · 계정이 지워지면 함께 지워진다.
-- 채우는 곳: apps/api/src/routes/rsi.routes.ts(본인만). 읽는 곳: 증거를 넣고 세는 저장소들(data/repositories/rsi-collection-repository 의 COLLECTED).
--
-- 멱등: 표는 IF NOT EXISTS. 기존 표는 바꾸지 않는다.
-- 되돌리기: rollbacks/254_rsi_collection_prefs.sql

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS rsi_collection_prefs (
    user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    collecting  BOOLEAN NOT NULL,
    changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE rsi_collection_prefs IS 'RSI 개선용 신호 수집을 끈 사용자 — 행이 없으면 모은다(254)';
