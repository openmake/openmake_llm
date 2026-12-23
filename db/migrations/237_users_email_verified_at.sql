-- Migration 237 — 사용자 이메일 소유 확인 시각 (2026-12-23, 보안 점검 A1-1·G-2)
--
-- 셀프 가입은 이메일 소유를 확인하지 않는다. NULL 인 행에 OAuth 로그인이 붙으면 그 전에 심어 둔 비밀번호·토큰·API 키를
-- 먼저 폐기한다(data/user-email-verification.ts resetUnverifiedAccount) — 남의 주소로 미리 가입해 둔 계정의 탈취를 막는다.
-- 채우는 곳: OAuth 로그인 성공(신규 생성 포함) · 첫 실행 셋업 관리자 · ADMIN_PASSWORD 로 만든 관리자 · 관리자가 만든 계정.
--
-- 백필하지 않는다 — 기존 행은 관리자까지 전부 NULL 이다. users 에는 "OAuth 로 만들었다"를 알려 주는 열·표가 없고, 관리자 역할도
-- 근거가 되지 않는다: ADMIN_EMAILS 주소를 남이 먼저 가입한 뒤 주인이 OAuth 로 들어와 승격된 행도 지금 관리자다. 그 행을
-- 확인됨으로 적으면 심어 둔 비밀번호·API 키가 계속 유효하다.
-- 관리자는 잠기지 않는다: 폐기는 OAuth 로그인 때만 일어나고 그 로그인은 성공한다. 비밀번호로만 들어오는 관리자는 그대로다.
--
-- 멱등: 열은 IF NOT EXISTS.
-- 되돌리기: rollbacks/237_users_email_verified_at.sql

ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ NULL;

COMMENT ON COLUMN users.email_verified_at IS
    '이메일 소유를 확인한 시각 — NULL 이면 미확인(셀프 가입·237 이전 계정). 미확인 행에 OAuth 로그인이 붙으면 기존 자격증명을 폐기한다(보안 점검 A1-1, 2026-12-23)';
