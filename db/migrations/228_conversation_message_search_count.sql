-- 228: 답 하나의 웹 검색 횟수 (2026-12-13, 시안 D12 — 요약 알약 "검색 N회")
-- 생성 중 WS search_count 로 보낸 값을 assistant 행 저장 때 그대로 남긴다(chat/message-search-count) — 다시 연 답의 숫자가 생성 중과 같다.
-- 세는 규칙은 @openmake/config search-count: 사전 검색을 돌렸으면 1회 + 모델이 부른 검색 도구(web_search · fact_check · research_topic)마다 1회.
-- 검색이 없었거나 이 열 이전의 답은 NULL — 이력 응답에 필드가 없고 화면은 종전대로다.
ALTER TABLE conversation_messages ADD COLUMN IF NOT EXISTS search_count INTEGER
    CONSTRAINT conversation_messages_search_count_positive CHECK (search_count IS NULL OR search_count > 0);
COMMENT ON COLUMN conversation_messages.search_count IS '이 답의 웹 검색 횟수(228) — 사전 검색 1회 + 검색 도구 호출 수, 없으면 NULL';
