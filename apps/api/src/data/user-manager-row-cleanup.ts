/**
 * 계정 삭제 때 Base 가 소유한 표에서 그 사용자의 행을 정리한다 — `users` 를 지우는 것만으로는 사라지지 않는 것들이다
 * (FK 가 없거나 ON DELETE SET NULL). add-on 이 소유한 표는 각 add-on 의 데이터 모듈(onUserDelete)이 맡는다.
 * user-manager.ts 에서 분리(파일 크기 가드).
 *
 * 사용자 id 를 담는 열을 새로 만들면 여기에 넣거나, 남기는 이유를 `__tests__/user-manager-row-cleanup-coverage.db.test.ts` 에 적는다 —
 * 그 시험이 실제 스키마의 열을 이 목록과 대조한다(목록을 손으로만 관리해 표 11개가 빠져 있었다, 보안 점검 후속).
 *
 * 부르는 쪽(UserManager.deleteUser)의 트랜잭션 안에서만 쓴다 — 하나라도 실패하면 삭제 전체가 되돌려진다.
 *
 * @module data/user-manager-row-cleanup
 */
import type { PoolClient } from 'pg';

/** 순서대로 지운다 — 매개변수는 사용자 id 하나 */
const DELETE_USER_ROWS: readonly string[] = [
    'DELETE FROM user_memories WHERE user_id = $1',
    // 모델 배정(역할·기능 통합) — scope 가 '__global__' 도 담아 FK 를 못 걸므로 여기서 정리
    // (2026-09-24 170 이 user_model_roles·capability_models 를 model_assignments 로 합쳤다 — 사용자 배정은 scope=userId)
    'DELETE FROM model_assignments WHERE scope = $1',
    // 오케스트레이터 셰도우(계획 원문·user_id) — 계정 삭제 시 함께 제거
    'DELETE FROM orchestrator_runs WHERE user_id = $1',
    'DELETE FROM orchestrator_jobs WHERE user_id = $1',
    'DELETE FROM external_connections WHERE user_id = $1',
    'DELETE FROM user_api_keys WHERE user_id = $1',
    'DELETE FROM message_feedback WHERE user_id = $1',
    // 사용자가 쓴 글(피드백 코멘트·질문·답변, 사용 로그의 질문·응답 미리보기) — FK 가 ON DELETE SET NULL 이라
    // 지우지 않으면 user_id 만 NULL 이 된 채 글이 남는다. 자가개선 집계는 이 행만큼 줄어든다(agents/learning).
    'DELETE FROM agent_feedback WHERE user_id = $1',
    'DELETE FROM agent_usage_logs WHERE user_id = $1',
    'DELETE FROM research_sessions WHERE user_id = $1',
    // FK 없는 표 — 질문·답변 원문과 재현 묶음(015·144), 요청 기록(142), 푸시 구독의 기기 주소·키
    'DELETE FROM conversation_debug_queue WHERE user_id = $1',
    'DELETE FROM chat_requests WHERE user_id = $1',
    'DELETE FROM push_subscriptions_store WHERE user_id = $1',
    // FK 없는 표 — 코드 실행의 출력, 답변에서 뽑은 주장, 예약 실행의 오류 글(예약은 CASCADE 로 지워져도 이력은 남는다)
    'DELETE FROM artifact_executions WHERE user_id = $1',
    'DELETE FROM chat_grounding_gate_log WHERE user_id = $1',
    'DELETE FROM agent_task_schedule_runs WHERE user_id = $1',
    // 추가 한도 — 쓸 사람이 없으면 뜻이 없다
    `DELETE FROM quota_grants WHERE subject_type = 'user' AND subject_id = $1`,
    'DELETE FROM conversation_sessions WHERE user_id = $1',
];

/** user_id 를 비울 수 없는(NOT NULL) 지표 표에서 지운 사용자를 가리키는 값 — 사용자 id 는 시퀀스 번호라 겹치지 않는다 */
export const DELETED_USER_ID = 'deleted-user';

/**
 * 글 없이 지표만 담은 표 — 행을 지우면 모델 상태·게이트 보정·운영 통계가 바뀌므로 사용자 참조만 뗀다.
 * 매개변수는 사용자 id 하나.
 */
const ANONYMIZE_USER_ROWS: readonly string[] = [
    'UPDATE llm_request_metrics SET user_id = NULL WHERE user_id = $1',
    'UPDATE server_external_key_usage SET caller_user_id = NULL WHERE caller_user_id = $1',
    // 질문 앞부분(087)은 글이라 함께 비운다
    'UPDATE orchestration_dispatch_decisions SET user_id = NULL, query_preview = NULL WHERE user_id = $1',
    `UPDATE chat_task_gate_log SET user_id = '${DELETED_USER_ID}' WHERE user_id = $1`,
    `UPDATE browser_action_metrics SET user_id = '${DELETED_USER_ID}' WHERE user_id = $1`,
    `UPDATE conversation_audit_log SET user_id = '${DELETED_USER_ID}' WHERE user_id = $1`,
    // 월 명세서 — 비용 원장과 같이 금액은 남긴다. (대상, 기간)이 유일해야 해서 행 번호로 바꾼다
    `UPDATE billing_statements SET subject_id = 'anonymized:' || id::text WHERE subject_type = 'user' AND subject_id = $1`,
];

/**
 * 비용 원장은 지우지 않고 사용자 참조만 뗀다 — 금액·수량은 정산 근거라 남긴다(134 의 user_id 주석).
 * 저장공간 스냅숏은 idempotency_key 에도 사용자 id 가 들어 있어(services/cost/storage-snapshot) 그 행의 키를 행 번호로 바꾼다.
 */
const ANONYMIZE_COST_LEDGER = `
    UPDATE cost_ledger
       SET user_id = NULL,
           idempotency_key = CASE WHEN $1::text = ANY(string_to_array(idempotency_key, ':'))
                                  THEN 'anonymized:' || id::text ELSE idempotency_key END
     WHERE user_id = $1`;

/** 이 모듈이 돌리는 문장 전부 — 스키마 대조 시험용 */
export const USER_ROW_STATEMENTS: readonly string[] = [...DELETE_USER_ROWS, ...ANONYMIZE_USER_ROWS, ANONYMIZE_COST_LEDGER];

/** 사용자 행을 지우기 전에 부른다 */
export async function deleteUserRows(client: Pick<PoolClient, 'query'>, userId: string): Promise<void> {
    for (const sql of USER_ROW_STATEMENTS) await client.query(sql, [userId]);
}
