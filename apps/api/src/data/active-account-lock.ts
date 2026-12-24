/**
 * 켜진 계정인지 보고 트랜잭션이 끝날 때까지 그 상태로 붙잡는다 — 그 계정의 작업을 만들거나 다시 실행 대기로 올리는 쓰기가 먼저 부른다.
 *
 * 계정 닫기(비활성화·삭제)는 사용자 행을 FOR UPDATE 로 잠근 트랜잭션에서 끝나지 않은 작업을 취소한다(data/user-manager-update·user-manager).
 * 여기서 같은 행을 잠그므로 둘은 줄을 선다: 쓰기가 먼저면 닫기가 그 커밋을 기다렸다가 취소하고, 닫기가 먼저면 여기서 거절한다.
 * 잠그지 않고 is_active 만 읽으면, 닫기가 아직 커밋되지 않은 작업을 보지 못해 닫힌 계정에 대기 작업이 남는다.
 *
 * 잠금 순서는 사용자 행 → 작업 행이다(닫기와 같다). 작업 행을 먼저 잠근 트랜잭션에서 부르면 교착할 수 있다.
 *
 * @module data/active-account-lock
 */
import type { TransactionClient } from './retry-wrapper';
import { AppError } from '../utils/error-handler';

type Tx = Pick<TransactionClient, 'query'>;

/** 꺼졌거나 지워진 계정 — 인증을 통과한 뒤 계정이 닫힌 요청이 받는다 */
export class AccountInactiveError extends AppError {
    constructor() {
        super('비활성화된 계정입니다', 403, true, 'ACCOUNT_INACTIVE');
    }
}

/** @throws AccountInactiveError 꺼졌거나 없는 계정 */
export async function lockActiveAccount(tx: Tx, userId: string): Promise<void> {
    const { rows } = await tx.query('SELECT is_active FROM users WHERE id = $1 FOR SHARE', [userId]);
    if (!isActive(rows[0])) throw new AccountInactiveError();
}

/**
 * 작업 주인의 계정을 잠근다. 주인이 없거나 없는 작업이면 잠글 계정이 없어 그대로 지나간다 — 작업이 있는지는 호출부의 쓰기가 본다.
 * @throws AccountInactiveError 주인의 계정이 꺼졌을 때
 */
export async function lockActiveTaskOwner(tx: Tx, taskId: string): Promise<void> {
    const { rows } = await tx.query(
        'SELECT u.is_active FROM agent_tasks t JOIN users u ON u.id = t.user_id WHERE t.id = $1 FOR SHARE OF u', [taskId]);
    if (rows.length > 0 && !isActive(rows[0])) throw new AccountInactiveError();
}

const isActive = (row: unknown): boolean => (row as { is_active: boolean | null } | undefined)?.is_active === true;
