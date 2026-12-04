-- Migration 223 — 생성 산출물의 게스트 표시(owner_kind): "소유자 NULL = 공개" 판정을 걷어낸다
--
-- 2026-12-05. 168 의 generated_artifacts.owner_user_id 는 users FK ON DELETE SET NULL 이고, 읽기 판정(runtime-ports/artifact-store)은
-- 소유자 NULL 을 게스트 산출물로 보고 로그인 없이 공개(guest_public)했다. "처음부터 게스트" 와 "소유자 계정이 지워짐" 이 같은 값이라,
-- deleteUser 를 거치지 않고 users 행이 지워지면(직접 SQL·기본 관리자 정리·평가용 시드) 비공개 파일이 공개로 바뀔 수 있었다.
--
-- 설계:
--   - owner_kind: 'user' | 'guest'. 저장할 때 정한다(요청에 신원이 없으면 guest). 읽기 판정은 이 열로만 공개를 정한다 —
--     소유자 계정이 지워져 owner_user_id 가 NULL 이 돼도 'user' 그대로라 공개되지 않는다.
--   - 기본값 'user'(fail-closed): 이 열을 채우지 않는 INSERT 는 비공개가 된다.
--   - CHECK: guest 행은 소유자가 없다(소유자 있는 행을 guest 로 표시해 공개하는 일을 막는다).
--   - 백필은 열을 처음 만들 때 한 번만 돈다 — 지금 소유자 NULL·미삭제 행을 guest 로(종전처럼 공개). 삭제 표시된 행은 판정이
--     deleted_at 을 먼저 보므로(404) 'user' 로 둔다 — 게스트 것인지 지워진 계정의 것인지 가릴 근거가 없다(fail-closed).
--     다시 실행돼도 백필은 돌지 않는다 — 그 사이 소유자가 지워진 행을 guest 로 바꾸지 않게.
--   운영 조회(2026-12-05): 전체 83행 중 소유자 NULL·미삭제 0행.
--
-- 멱등 (열 존재 확인 DO 블록 · DROP/ADD CONSTRAINT).

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'generated_artifacts' AND column_name = 'owner_kind'
    ) THEN
        ALTER TABLE generated_artifacts ADD COLUMN owner_kind VARCHAR(10) NOT NULL DEFAULT 'user';
        UPDATE generated_artifacts SET owner_kind = 'guest' WHERE owner_user_id IS NULL AND deleted_at IS NULL;
    END IF;
END $$;

ALTER TABLE generated_artifacts DROP CONSTRAINT IF EXISTS generated_artifacts_owner_kind_chk;
ALTER TABLE generated_artifacts ADD CONSTRAINT generated_artifacts_owner_kind_chk
    CHECK (owner_kind IN ('user', 'guest') AND (owner_kind = 'user' OR owner_user_id IS NULL));

COMMENT ON COLUMN generated_artifacts.owner_kind IS
    'user | guest (223). guest(요청에 신원이 없던 생성물)만 로그인 없이 공개 — 소유자 계정이 지워져 owner_user_id 가 NULL 이 된 user 행은 공개되지 않는다';
