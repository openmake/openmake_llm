-- Migration 240 — OAuth 신원: 제공자의 사용자 번호로 계정을 찾는다 (2026-12-24, 보안 점검 후속)
--
-- 지금까지는 OAuth 로그인이 이메일로만 계정을 찾았다. 제공자 쪽에서 주소가 바뀌면 쓰던 계정 대신 빈 새 계정이 열리고, 그 주소가
-- 다른 사람에게 다시 주어지면 그 사람이 앞사람의 계정으로 들어간다. 제공자의 사용자 번호(subject)는 바뀌지 않으므로 그것을 적어 둔다.
--   · (provider, subject) 가 유일하다 — 한 신원은 한 계정에만 붙는다.
--   · (user_id, provider) 가 유일하다 — 한 계정에 같은 제공자의 신원은 하나다. 같은 주소로 온 다른 번호는 다른 사람으로 본다.
--   · 계정을 지우면 함께 지워진다(ON DELETE CASCADE).
-- 채우는 곳: OAuth 로그인 성공(services/AuthService findOrCreateOAuthUser) — 행이 없으면 종전처럼 이메일로 찾은 뒤 적는다.
-- 지우는 곳: 미확인 계정의 자격증명 폐기(data/user-email-verification) · 관리자의 이메일 변경(data/user-manager-update).
--
-- 백필하지 않는다 — 저장된 값에는 제공자의 사용자 번호가 없다. 기존 사용자는 다음 OAuth 로그인 때 행이 생긴다.
--
-- 카카오의 회원번호는 앱마다 다르다. KAKAO_CLIENT_ID 를 다른 앱의 것으로 바꾸면 provider = 'kakao' 행을 지워야 한다(.env.example).
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다.
-- 되돌리기: rollbacks/240_user_oauth_identities.sql

CREATE TABLE IF NOT EXISTS user_oauth_identities (
    provider   TEXT NOT NULL,
    subject    TEXT NOT NULL,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (provider, subject)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_oauth_identities_user_provider ON user_oauth_identities (user_id, provider);

COMMENT ON TABLE user_oauth_identities IS
    'OAuth 신원 — 제공자의 사용자 번호(subject)와 계정의 연결. 로그인 수단이므로 자격증명을 폐기할 때 함께 지운다(240, 2026-12-24)';
