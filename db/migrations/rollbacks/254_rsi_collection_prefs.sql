-- Rollback 254 — 끈 사용자의 선택이 사라진다. 되돌린 코드는 이 표를 보지 않아 다시 모으므로, RSI_ENABLED 를 끈 뒤에 되돌린다.
SET LOCAL lock_timeout = '5s';

DROP TABLE IF EXISTS rsi_collection_prefs;
