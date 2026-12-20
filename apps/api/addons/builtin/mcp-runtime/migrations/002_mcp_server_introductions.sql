-- MCP 서버 소개(2026-12-21) — 연결 때 서버가 스스로 밝힌 소개. 네임스페이스 addon:mcp-runtime:002. 멱등.
--
-- serverInfo.title·description, instructions 의 첫 줄, 앞쪽 도구 이름 몇 개. 채팅의 "연결된 MCP 서버" 목록이
-- 카탈로그·확장 설명이 없는 서버의 한 줄 소개로 쓴다. 서버당 1행(마지막 연결 기준)이고 서버 행이 지워지면
-- 함께 지워진다(사용자 삭제 → mcp_servers CASCADE). 서버가 보낸 문자열은 한 줄·길이 상한으로 잘라 저장한다.
CREATE TABLE IF NOT EXISTS mcp_server_introductions (
    server_id         TEXT PRIMARY KEY REFERENCES mcp_servers(id) ON DELETE CASCADE,
    title             TEXT,
    description       TEXT,
    instructions_line TEXT,
    tool_names        JSONB NOT NULL DEFAULT '[]'::jsonb,
    observed_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
