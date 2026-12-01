-- Migration 217 — 설치 계획 (설치 체계 재설계, 2026-11-30)
--
-- 설치는 "주소 → 계획 → 사람 확인 → 적용" 한 길로만 간다. 계획 행에는 검토한 그대로의 내용(스킬 본문·번들 파일·MCP 실행 명령·
-- 고정 커밋)이 들어 있고 적용은 이 행만 읽는다 — 검토와 설치 사이에 원본이 바뀌어도 본 것이 그대로 설치된다.
--
-- 담지 않는 것: 접근 토큰, 사용자가 입력한 env 값(적용 요청에만 실리고 mcp_servers 에 암호화 저장).
-- 수명: 적용 전 계획은 expires_at 에 만료. 적용하면 plan 본문을 비우고 result 만 남긴다(db-retention 이 정리).
CREATE TABLE IF NOT EXISTS extension_install_plans (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    address       TEXT NOT NULL,
    plan          JSONB,
    status        TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'applied')),
    extension_id  TEXT REFERENCES user_extensions(id) ON DELETE SET NULL,
    result        JSONB,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at    TIMESTAMPTZ NOT NULL,
    applied_at    TIMESTAMPTZ,
    -- 적용 전에는 내용이, 적용 뒤에는 결과가 있어야 한다
    CHECK ((status = 'ready' AND plan IS NOT NULL) OR (status = 'applied' AND result IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_extension_install_plans_user ON extension_install_plans (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_extension_install_plans_expires ON extension_install_plans (expires_at);
