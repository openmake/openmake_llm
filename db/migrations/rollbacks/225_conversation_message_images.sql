-- Rollback 225 — 열을 지우면 저장된 이미지 파일(CHAT_MESSAGE_IMAGES_DIR 아래)은 어느 메시지에도 묶이지 않는다.
-- 코드도 함께 되돌리면 고아 스윕이 없어지므로, 열을 지운 뒤 그 디렉토리를 직접 비울 것.
ALTER TABLE conversation_messages DROP COLUMN IF EXISTS images;
