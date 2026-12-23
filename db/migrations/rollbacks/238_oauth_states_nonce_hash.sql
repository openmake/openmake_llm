-- 238 되돌리기 — OAuth state 의 브라우저 묶음 열 제거. 코드만 이전 버전으로 되돌리는 롤백에는 필요 없다(이전 코드는 이 열을 읽지 않는다).
-- 새 코드는 부팅 때 이 열을 다시 만든다(controllers/auth-oauth-helpers.ts ensureOauthStateTable) — 코드를 먼저 되돌린 뒤 적용한다.
ALTER TABLE oauth_states DROP COLUMN IF EXISTS nonce_hash;
