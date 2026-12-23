-- 239: 발급한 API 키 값을 웹에서 다시 확인 — 암호화한 원문 칸 (api-key-reveal, 2026-12-24)
--
-- user_api_keys 는 key_hash·last_4 만 가져 발급 화면을 닫으면 값을 다시 볼 수 없었다. 이 칸은 발급·재발급 때의 원문을
-- utils/token-crypto(AES-256-GCM, `v1:iv:ct:tag`)로 암호화해 둔다. 인증은 종전대로 key_hash 로만 한다 — 이 칸은
-- 재인증을 거친 확인 API(POST /api/api-keys/:id/reveal)만 읽는다. 비활성화하면 NULL 로 지운다.
-- NULL 은 다시 볼 수 없는 키(239 이전에 발급·비활성화한 적 있음) — 원문이 없어 소급해 채울 수 없고, 재발급하면 채워진다.
-- 멱등(ADD COLUMN IF NOT EXISTS). 되돌리기: rollbacks/239_user_api_keys_encrypted_key.sql

ALTER TABLE user_api_keys ADD COLUMN IF NOT EXISTS encrypted_key TEXT;

COMMENT ON COLUMN user_api_keys.encrypted_key IS '암호화한 키 원문(token-crypto v1:iv:ct:tag) — 확인 API 전용, 인증에는 쓰지 않는다. NULL 은 다시 볼 수 없는 키.';
