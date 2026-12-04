-- 225: 사용자 메시지에 붙인 이미지의 저장 메타 (2026-12-05) — 다시 연 대화의 말풍선 썸네일용
-- 원본은 파일로 둔다(행에 base64 를 넣지 않는다 — 메시지당 최대 FILE_ATTACH_LIMITS.MAX_IMAGES 장).
-- 파일 위치는 CHAT_MESSAGE_IMAGES_DIR/<세션 소유자 id>/<세션 id>/<file> 이고, 내려주기는 소유자·관리자만 통과하는
-- GET /api/chat/sessions/:sessionId/messages/:messageId/images/:index 가 맡는다(공개 정적 경로 밖).
ALTER TABLE conversation_messages ADD COLUMN IF NOT EXISTS images JSONB;
COMMENT ON COLUMN conversation_messages.images IS '[{file,mime,sizeBytes,sha256}] — 붙인 순서. 파일은 CHAT_MESSAGE_IMAGES_DIR 아래(225)';
