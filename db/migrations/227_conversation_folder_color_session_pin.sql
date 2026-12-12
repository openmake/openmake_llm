-- 227: 대화 폴더 색 · 대화 고정 (2026-12-13, 시안 G10 · H7 · RM1)
-- 폴더 색은 정해진 이름(@openmake/config CONVERSATION_FOLDER_COLORS — blue·green·…)만 저장한다. 16진수 같은 자유 값을 막으려고
-- 소문자 이름 모양만 DB 에서도 확인한다(목록 자체는 Zod enum 이 고른다 — 이름을 더할 때 마이그레이션이 필요 없게).
-- 고정은 pinned_at 하나로 여부(NULL 이면 고정 안 함)와 순서(최근에 고정한 것이 위)를 함께 나타낸다. 고정해도 updated_at 은 그대로다.
ALTER TABLE conversation_folders ADD COLUMN IF NOT EXISTS color TEXT
    CONSTRAINT conversation_folders_color_name CHECK (color IS NULL OR color ~ '^[a-z]{1,24}$');
COMMENT ON COLUMN conversation_folders.color IS '폴더 색 이름(227) — CONVERSATION_FOLDER_COLORS 중 하나, NULL 이면 색 없음(폴더 아이콘)';

ALTER TABLE conversation_sessions ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
COMMENT ON COLUMN conversation_sessions.pinned_at IS '대화 고정 시각(227) — NULL 이면 고정 안 함. 목록은 고정 대화를 먼저 골라 담고, 고정 묶음은 이 시각 내림차순';
CREATE INDEX IF NOT EXISTS idx_sessions_pinned ON conversation_sessions(user_id, pinned_at DESC) WHERE pinned_at IS NOT NULL;
