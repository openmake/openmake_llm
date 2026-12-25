-- Migration 257 — RSI 고지를 본 때 (2026-12-25)
--
-- 사용자가 신호 수집의 고지를 보았는가. 지금 판의 고지를 본 사용자의 신호만, 본 뒤에 시작한 일의 것부터 rsi_evidence 에 넣는다.
--   · notice_version 은 본 고지의 판이다(config/rsi 의 RSI_NOTICE_VERSION). 판이 오르면 다시 볼 때까지 모으지 않는다. 이미 모은 것은 남는다.
--   · 이제 행이 없는 사용자는 고지를 보지 않은 것이라 모으지 않는다(254 에서는 행이 없으면 모았다).
--     RSI_ENABLED 를 켜 둔 서버에 적용하면 이런 사용자의 수집이 그때 멈추고, 그전에 모은 행은 지우지 않는다.
--   · 사용자를 모르는(user_id NULL) 신호는 더 넣지 않는다.
--   · 고지를 본 사용자도 행이 생긴다. 수집을 끈 적이 없으면 collecting 은 TRUE 다.
-- 채우는 곳: apps/api/src/routes/rsi.routes.ts(본인만). 읽는 곳: data/repositories/rsi-collection-repository 의 COLLECTED.
--
-- 멱등: 열은 IF NOT EXISTS. 기본값이 없는 열이라 표를 다시 쓰지 않는다.
-- 되돌리기: rollbacks/257_rsi_notice_seen.sql

SET LOCAL lock_timeout = '5s';

ALTER TABLE rsi_collection_prefs
    ADD COLUMN IF NOT EXISTS notice_seen_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS notice_version INTEGER;

COMMENT ON TABLE rsi_collection_prefs IS 'RSI 개선용 신호 수집을 끈 사용자와 고지를 본 사용자 — 지금 판의 고지를 보았고 끄지 않은 사용자의 신호만 모은다(254·257)';
