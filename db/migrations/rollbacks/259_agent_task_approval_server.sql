-- 259 되돌리기: 승인 기록의 대상 서버 칸 제거.
-- 순서: API 를 내린다 → 이 파일을 돌린다 → 이전 판을 올린다. 이 칸을 쓰는 코드가 떠 있으면 승인 저장 INSERT 가 없는 칸을 가리켜 실패한다.
-- 서버(id 든 이름이든)가 적힌 승인은 그 서버의 호출에만 쓰는 것이라, 칸을 지우기 전에 닫는다. 미소비 승인과 대기 중인 요청은 aborted, 미소비 거절은 상태를
-- 둔 채 소비 표시. 행과 이력은 남는다. 두 번 돌려도 같다.
-- 서버가 적힌 승인을 기다리던 주차 작업은 (다른 답이 없으면) 다시 묻지 않고 만료로 끝난다. 사용자가 이어하기를 하면 다시 묻는다.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'agent_task_approvals' AND column_name = 'server_id'
    ) THEN
        WITH closed AS (
            UPDATE agent_task_approvals
               SET status = CASE WHEN status = 'rejected' THEN status ELSE 'aborted' END,
                   consumed_at = CASE WHEN status = 'rejected' THEN NOW() ELSE consumed_at END,
                   decided_at = COALESCE(decided_at, NOW())
             WHERE (server_id IS NOT NULL OR server_name IS NOT NULL) AND status IN ('pending', 'approved', 'rejected') AND consumed_at IS NULL
            RETURNING approval_id, server_id)
        INSERT INTO agent_task_approval_events (approval_id, kind, detail)
        SELECT approval_id, 'aborted', jsonb_build_object('reason', 'server_column_rollback', 'serverId', server_id) FROM closed;
    END IF;
END $$;
ALTER TABLE agent_task_approvals DROP COLUMN IF EXISTS server_id;
ALTER TABLE agent_task_approvals DROP COLUMN IF EXISTS server_name;
