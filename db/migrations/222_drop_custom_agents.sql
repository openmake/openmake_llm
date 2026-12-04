-- 222: 옛 custom_agents 표 DROP — 2단계 삭제 규칙의 2단계.
--
-- 1단계(#2205)가 이 표를 읽던 마지막 코드(에이전트 조회·내보내기·탈퇴 정리·감사 집계)를 지웠다.
-- 사용자 정의 에이전트는 user_agents(/api/users/me/agents)에 있고, 이 표는 쓰는 곳이 없다.
--
-- 이 표를 가리키는 외래 키는 agent_feedback.agent_id 하나다.
--   · baseline(002-schema) 경로: 010 이 fk_agent_feedback_agent_id 를 붙였고 099 가 이미 지웠다.
--   · legacy-schema 폴백 경로: CREATE TABLE 의 인라인 REFERENCES 라 이름이 agent_feedback_agent_id_fkey 이고
--     099 가 지우지 못했다. 이 FK 가 남아 있으면 산업 에이전트 id 피드백 INSERT 가 거부된다.
-- agent_feedback 은 자가개선 루프(agents/learning.ts)가 지금도 쓰므로 표는 두고 이 표를 가리키는 FK 만 지운다
-- (이름과 무관하게 pg_constraint 에서 찾는다). 그 뒤 DROP 은 CASCADE 없이 한다 — 다른 의존 객체가 있으면
-- 조용히 함께 지우지 말고 마이그레이션을 실패시킨다(171 과 같은 원칙).
--
-- 되돌리기: migrations/rollbacks/222_drop_custom_agents.sql (표 재생성만 — 지운 행은 되살릴 수 없다).

DO $$
DECLARE
    fk RECORD;
    row_count BIGINT;
BEGIN
    IF to_regclass('custom_agents') IS NULL THEN
        RETURN;
    END IF;

    EXECUTE 'SELECT count(*) FROM custom_agents' INTO row_count;
    RAISE NOTICE '222: custom_agents % 행과 함께 표를 지운다', row_count;

    FOR fk IN
        SELECT conrelid::regclass AS referencing_table, conname
        FROM pg_constraint
        WHERE contype = 'f'
          AND confrelid = 'custom_agents'::regclass
          AND conrelid <> 'custom_agents'::regclass
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.referencing_table, fk.conname);
        RAISE NOTICE '222: %.% 외래 키를 지운다', fk.referencing_table, fk.conname;
    END LOOP;
END $$;

DROP TABLE IF EXISTS custom_agents;
