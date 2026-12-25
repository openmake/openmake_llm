/**
 * 이전 서버가 끊긴 채 남긴 작업과 리서치를 실패로 적는다 — 서버의 부팅만 부른다(server.ts).
 *
 * 스키마 초기화에 넣지 않는다. DB 를 여는 프로세스는 서버만이 아니다 — 마이그레이션 명령과 평가 명령이 서버 옆에서 DB 를 열면,
 * 서버가 돌리고 있는 사용자의 작업과 리서치까지 실패로 바뀐다. 부르는 쪽이 서버 하나라 새 명령이 생겨도 따로 표시할 것이 없다.
 *
 * @module data/models/interrupted-work
 */
import type { Pool } from 'pg';
import { leaseOwner } from '../../config/lease-owner';
import { createLogger } from '../../utils/logger';
import { claimableLeaseSql, notEvaluationTaskSql } from '../repositories/agent-task-lease-sql';
import { parkedTaskCondition } from '../repositories/agent-task-repository';

const logger = createLogger('InterruptedWork');

/** 마이그레이션보다 먼저 부른다 — 아직 없는 컬럼은 건너뛴다. 던지지 않는다 */
export async function failInterruptedWork(pool: Pool): Promise<void> {
    // 좀비 작업 정리: 이전 프로세스에서 running/paused 이던 AgentTask 는 in-memory 루프
    // (paused 는 승인 대기 waiter)가 사라져 복구 불가 → failed 로 마킹하여 프론트의
    // 무한 polling·영구 paused 를 방지한다.
    // checkpoint 가 있으면 프론트에서 '이어하기(resume)' 가능 (status=failed + error='server restarted').
    let marked: string[] = [];
    try {
        // 전이 이벤트(124)를 먼저 남긴다 — 이 마킹은 상태 머신을 거치지 않는 유일한 bulk 경로다.
        // 질문 응답 대기로 주차된 작업(F16.7)은 좀비가 아니다 — 메모리 루프 없이 DB 상태만으로 재개된다.
        // 이벤트 테이블이 없으면(124 이전) 주차 조건 자체가 실패하므로 종전 조건으로 마킹한다.
        const running = await pool.query('SELECT 1 FROM agent_task_events LIMIT 1')
            .then(() => `status IN ('running', 'paused') AND NOT ${parkedTaskCondition('agent_tasks')}`)
            .catch(() => `status IN ('running', 'paused')`);
        // 실행 소유권(176) — 다른 서버가 살아 있는 소유권으로 실행 중인 작업은 좀비가 아니다. 소유권이 없거나(종전 작업),
        // 내 것이거나(같은 자리에서 다시 뜸), 지난 작업만 마킹한다. 컬럼이 아직 없으면(176 적용 전 부팅) 종전 조건 그대로.
        const leased = await pool.query('SELECT lease_owner FROM agent_tasks LIMIT 0')
            .then(() => `${running} AND ${claimableLeaseSql(`'${leaseOwner()}'`)}`)
            .catch(() => running);
        // 평가의 작업은 다른 프로세스가 돌리고 있을 수 있다 — 소유권을 끈 설정에서는 소유권으로 가려지지 않는다. 컬럼(174)이 없으면 종전 조건 그대로.
        const zombie = await pool.query('SELECT create_idempotency_key FROM agent_tasks LIMIT 0')
            .then(() => `${leased} AND ${notEvaluationTaskSql('agent_tasks')}`)
            .catch(() => leased);
        await pool.query(
            `INSERT INTO agent_task_events (task_id, from_status, to_status, reason)
             SELECT id, status, 'failed', 'server restarted' FROM agent_tasks WHERE ${zombie}`,
        ).catch(() => { /* 이벤트 테이블 미생성(마이그레이션 전) — 마킹은 그대로 진행 */ });
        marked = (await pool.query<{ id: string }>(
            `UPDATE agent_tasks SET status = 'failed', error = 'server restarted', completed_at = NOW() WHERE ${zombie} RETURNING id`,
        )).rows.map((r) => r.id);
    } catch {
        // 테이블 미존재(최초 부팅) 등 — 무시
    }
    // 실패 분류(131) — 이 초기화는 마이그레이션보다 먼저 돈다. 컬럼이 아직 없으면(131 적용 전 부팅) 조용히 건너뛰고
    // 마이그레이션 백필이 분류한다. 위 마킹과 한 문장에 넣으면 컬럼 부재로 마킹까지 실패한다.
    await pool.query(
        `UPDATE agent_tasks SET failure_class = 'interrupted' WHERE status = 'failed' AND error = 'server restarted' AND failure_class IS NULL`,
    ).catch(() => { /* 131 적용 전 */ });
    // 종료 알림 표식(174) — 방금 위에서 재시작으로 실패 처리한 작업을 사용자에게 알리게 한다(주기 점검이 보낸다).
    // 부팅 복구가 되살릴 작업은 점검이 복구 인정 시간 동안 건너뛰고(recoverableRestartCondition), 살아나면 종료 상태가 아니게 되어 빠진다.
    // 방금 마킹한 행에만 세운다 — 시간 조건으로 세우면 정상 종료(shutdown-drain)가 남겨 이미 알림이 나간 행에 표식이 다시 선다.
    // 컬럼이 아직 없으면(174 적용 전 부팅) 조용히 건너뛴다 — 위 마킹과 한 문장에 넣지 않는 이유는 131 과 같다.
    if (marked.length > 0) {
        await pool.query(`UPDATE agent_tasks SET terminal_notify_pending = TRUE WHERE id = ANY($1)`, [marked])
            .catch(() => { /* 174 적용 전 */ });
    }

    // 좀비 리서치 정리: Deep Research 는 큐·워커 없이 in-process 파이프라인으로 돌기 때문에
    // (세션 생성 직후 같은 흐름에서 running 으로 전이) 이전 프로세스의 pending/running 세션은
    // 아무도 이어받지 못한다. 마킹하지 않으면 프론트에 영구 '진행 중' 으로 남는다.
    // 2026-07-30 실측: 7/26 중단으로 running 3건이 나흘째 방치돼 있었다(51건 중 3건).
    // agent_tasks 와 달리 resume 이 없어 error 컬럼도 없으므로 status/completed_at 만 정리한다.
    try {
        const r = await pool.query(
            `UPDATE research_sessions SET status = 'failed', completed_at = NOW() WHERE status IN ('pending', 'running')`,
        );
        if (r.rowCount) {
            logger.info(`중단된 리서치 세션 ${r.rowCount}건을 failed 로 정리`);
        }
    } catch {
        // 테이블 미존재(최초 부팅) 등 — 무시
    }
}
