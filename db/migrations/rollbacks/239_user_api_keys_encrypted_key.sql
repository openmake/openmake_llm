-- 239 되돌리기: 암호화한 키 원문 칸 제거. 이 칸을 쓰는 코드(ApiKeyRepository 의 발급·재발급·비활성화·확인)를 먼저 되돌린 뒤 돌린다 —
-- 코드가 남아 있으면 키 발급 INSERT 가 없는 칸을 가리켜 실패한다. 키 인증(key_hash)에는 영향이 없다.
-- 저장된 원문은 사라지며 되살릴 수 없다(다시 적용하면 이후 발급·재발급한 키부터 채워진다).
ALTER TABLE user_api_keys DROP COLUMN IF EXISTS encrypted_key;
