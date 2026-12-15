-- 230: 플러그인에 동봉된 MCP 서버의 파일 (2026-12-15, 동봉 MCP 서버 설치·실행)
-- 플러그인 폴더의 스크립트를 실행하는 서버(`node ${CLAUDE_PLUGIN_ROOT}/server.mjs`)는 설치 계획을 만들 때 고정 커밋에서 플러그인 폴더를
-- 통째로 받는다. 적용은 원본을 다시 읽지 않는다는 규칙을 지키려고 두 곳에 둔다.
--
-- ① extension_install_blobs (Base 설치 소유) — 계획이 받은 파일 내용. 내용 해시(sha256) 키라 같은 파일은 한 행이다.
--    계획 본문(extension_install_plans.plan, 상한 INSTALL_PLAN_MAX_BYTES)에는 경로·해시·크기만 싣는다.
--    계획을 만들 때 last_used_at 을 갱신하고, 계획 수명보다 오래 쓰지 않은 행은 db-retention 이 지운다(적용한 서버는 ② 에 자기 사본이 있다).
-- ② mcp_server_files (add-on mcp-runtime 소유) — 설치된 서버의 동봉 파일. 서버 행을 지우면(서버 삭제·확장 제거·업데이트로 빠짐) 함께 지워진다.
--    DB 에 있으므로 백업/복원 뒤에도 서버가 다시 뜬다 — 실행 직전 호스트 폴더에 해시를 확인하며 펼쳐 읽기 전용으로 마운트한다.
CREATE TABLE IF NOT EXISTS extension_install_blobs (
    sha256        TEXT PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    size          INTEGER NOT NULL CHECK (size >= 0),
    content       BYTEA NOT NULL,
    last_used_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (octet_length(content) = size)
);
CREATE INDEX IF NOT EXISTS idx_extension_install_blobs_last_used ON extension_install_blobs (last_used_at);
COMMENT ON TABLE extension_install_blobs IS '설치 계획이 받은 동봉 파일 내용(230) — 내용 해시 키, 계획 수명이 지나면 정리';

CREATE TABLE IF NOT EXISTS mcp_server_files (
    server_id  TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
    rel_path   TEXT NOT NULL CHECK (rel_path <> '' AND rel_path !~ '^/' AND rel_path !~ '(^|/)\.\.?(/|$)'),
    sha256     TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    size       INTEGER NOT NULL CHECK (size >= 0),
    content    BYTEA NOT NULL,
    PRIMARY KEY (server_id, rel_path),
    CHECK (octet_length(content) = size)
);
COMMENT ON TABLE mcp_server_files IS '설치된 MCP 서버의 동봉 파일(230) — 플러그인 폴더 기준 경로, 서버 행과 함께 지워진다';
