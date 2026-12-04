-- Rollback 223 — owner_kind 를 걷으면 판정이 "소유자 NULL = 공개" 로 돌아간다(코드도 함께 되돌릴 것).
-- 소유자 계정이 지워진 user 행(owner NULL·미삭제)은 그대로 두면 다시 공개되므로, 열을 지우기 전에 삭제 표시한다(링크 404).
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'generated_artifacts' AND column_name = 'owner_kind'
    ) THEN
        UPDATE generated_artifacts SET deleted_at = NOW()
         WHERE owner_kind = 'user' AND owner_user_id IS NULL AND deleted_at IS NULL;
    END IF;
END $$;
ALTER TABLE generated_artifacts DROP CONSTRAINT IF EXISTS generated_artifacts_owner_kind_chk;
ALTER TABLE generated_artifacts DROP COLUMN IF EXISTS owner_kind;
