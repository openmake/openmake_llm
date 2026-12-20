-- 롤백: addon:mcp-runtime:002 — 서버 소개 기록만 지운다(연결 동작과 무관, 채팅 목록은 카탈로그·확장 설명·이름만 쓴다).
DROP TABLE IF EXISTS mcp_server_introductions;
