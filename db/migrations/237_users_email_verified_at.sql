-- Migration 237 — 사용자 이메일 소유 확인 시각 (2026-12-23, 보안 점검 A1-1)
--
-- 셀프 가입은 이메일 소유를 확인하지 않는다. NULL 인 행에 OAuth 로그인이 붙으면 그 전에 심어 둔 비밀번호·토큰·API 키를
-- 먼저 폐기한다(data/user-email-verification.ts resetUnverifiedAccount) — 남의 주소로 미리 가입해 둔 계정의 탈취를 막는다.
-- 채우는 곳: OAuth 로그인 성공(신규 생성 포함) · 첫 실행 셋업 관리자 · ADMIN_PASSWORD 로 만든 관리자 · 관리자가 만든 계정.
--
-- 백필: 지금 관리자인 행만. users 에는 "OAuth 로 만들었다"를 알려 주는 열·표가 없다. 감사 기록 login.succeeded 의
-- method=oauth 는 로그인 사실일 뿐이라 쓰지 않는다 — 남이 먼저 가입한 행에 주인이 OAuth 로 들어온 경우와 구분되지 않고,
-- 그 행을 확인됨으로 적으면 심어 둔 비밀번호가 계속 유효하다. 그 밖의 행은 NULL 로 두고 다음 OAuth 로그인 때 한 번 정리한다.
--
-- 멱등: 열은 IF NOT EXISTS. 백필은 열을 이번에 만들었을 때만 한다 — 다시 돌려도 그 뒤 승격된 미확인 계정을 확인됨으로 바꾸지 않는다.
-- 되돌리기: rollbacks/237_users_email_verified_at.sql

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
         WHERE attrelid = 'users'::regclass AND attname = 'email_verified_at' AND NOT attisdropped
    ) THEN
        ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMPTZ NULL;
        UPDATE users SET email_verified_at = NOW() WHERE role = 'admin';
    END IF;
END $$;

COMMENT ON COLUMN users.email_verified_at IS
    '이메일 소유를 확인한 시각 — NULL 이면 미확인(셀프 가입). 미확인 행에 OAuth 로그인이 붙으면 기존 자격증명을 폐기한다(보안 점검 A1-1, 2026-12-23)';
