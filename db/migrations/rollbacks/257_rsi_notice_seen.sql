-- Rollback 257 — 누가 고지를 보았는지가 사라진다. 되돌린 코드는 고지를 보지 않은 사용자의 신호도 모으므로, RSI_ENABLED 를 끈 뒤에 되돌린다.
SET LOCAL lock_timeout = '5s';

ALTER TABLE rsi_collection_prefs
    DROP COLUMN IF EXISTS notice_seen_at,
    DROP COLUMN IF EXISTS notice_version;

COMMENT ON TABLE rsi_collection_prefs IS 'RSI 개선용 신호 수집을 끈 사용자 — 행이 없으면 모은다(254)';
