-- Migration 224 — 예약 리포트 게시 slug 를 스케줄 하나만 쓰게 한다 (2026-12-05)
--
-- 084 의 agent_task_schedules.publish_slug 는 유일하지 않아, 여러 스케줄(다른 사용자 포함)이 같은 slug 를 쓰면
-- 게시본 디렉토리(<AGENT_TASK_SCHEDULE_PUBLISH_DIR>/<slug>/{날짜,latest}.html)가 사용자 구분 없이 섞였다 — 남의 latest.html 을
-- 덮어쓰고, 계정을 지울 때는 그 사람 것만 가려낼 수 없어 디렉토리를 통째로 남겨야 했다.
--
-- 설계:
--   - 부분 UNIQUE 인덱스(NULL 제외 — NULL 은 "게시 안 함"이라 여럿이어도 된다).
--   - 대소문자를 가리지 않는다(lower) — 운영 Mac 의 APFS 는 기본이 대소문자 무시라 `Daily` 와 `daily` 가 같은 디렉토리다.
--     slug 규칙(SLUG_RE)이 ASCII 영숫자·-·_ 뿐이라 lower 는 로캘과 무관하다.
--   - 이미 겹친 slug 가 있어도 마이그레이션은 실패하지 않는다(부팅 fail-fast 를 막지 않게): 겹친 slug 마다 **가장 먼저 만든 스케줄**
--     (created_at, 같으면 id 순)만 slug 를 지키고 나머지는 NULL 로 비운다.
--       · NULL = 게시를 멈출 뿐이다 — 새 공개 주소를 만들지 않고(이름을 바꿔 주면 아무도 고르지 않은 공개 URL 이 생긴다),
--         이미 게시된 파일도 지우지 않는다(디렉토리는 남은 스케줄의 것으로 남는다).
--       · 먼저 만든 쪽이 그 주소를 처음 쓴 주인이다 — 나중 스케줄이 남의 주소에 덮어쓰고 있던 쪽이다.
--     비운 스케줄 수는 RAISE NOTICE 로 서버 로그에 남는다(값·키는 싣지 않는다).
--   운영 조회(2026-12-05): 스케줄 2개 중 slug 가 있는 것 1개, 겹침 0 — 비우는 행 없음.
--
-- 멱등 (겹침이 없으면 UPDATE no-op · CREATE UNIQUE INDEX IF NOT EXISTS). 정리와 인덱스 사이에 같은 slug 가 끼어들지 않게 표를 잠근다.

LOCK TABLE agent_task_schedules IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
    cleared INTEGER;
BEGIN
    WITH ranked AS (
        SELECT id, ROW_NUMBER() OVER (
                   PARTITION BY lower(publish_slug) ORDER BY created_at ASC NULLS LAST, id ASC) AS rn
          FROM agent_task_schedules
         WHERE publish_slug IS NOT NULL
    )
    UPDATE agent_task_schedules s SET publish_slug = NULL, updated_at = NOW()
      FROM ranked r
     WHERE s.id = r.id AND r.rn > 1;
    GET DIAGNOSTICS cleared = ROW_COUNT;
    IF cleared > 0 THEN
        RAISE NOTICE '[224] 다른 스케줄과 겹친 게시 slug 를 비움(먼저 만든 스케줄만 유지): % 개 스케줄', cleared;
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_task_schedules_publish_slug
    ON agent_task_schedules (lower(publish_slug)) WHERE publish_slug IS NOT NULL;

COMMENT ON COLUMN agent_task_schedules.publish_slug IS
    '설정 시 완료 산출물을 <게시 루트>/<slug>/{날짜,latest}.html 로 공개 게시. NULL 이면 게시 안 함. 스케줄 하나만 쓴다(224 — 대소문자 무시 유일)';
