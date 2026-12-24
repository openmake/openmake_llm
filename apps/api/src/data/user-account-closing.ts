/**
 * 계정을 비활성화·삭제한 뒤 그 사용자의 진행 중 채팅·작업을 유예 없이 멈춘다(보안 점검 H-11).
 *
 * 닫기는 새 요청만 막는다 — 이미 인증을 통과한 채팅은 도구 루프를 끝까지 돌고, 돌고 있던 작업도 계속 도구를 부른다.
 * 자격증명 폐기(data/user-email-verification)와 같은 순서다: 열린 연결·채팅을 끊고 작업의 실행을 멈춘 뒤, 닫기 직전에 인증을
 * 통과한 요청이 그 뒤에 연 것을 잠깐 뒤 한 번 더 멈춘다. 닫힌 계정에 새 작업이 남지 않는 것은 이 기다림이 아니라 작업을 만들고
 * 다시 실행하는 쪽의 잠금이 맡는다(data/active-account-lock). 이 프로세스의 것만 멈춘다(utils/event-bus 와 같은 한계).
 *
 * @module data/user-account-closing
 */
import { setTimeout as delay } from 'node:timers/promises';
import { getPool } from './models/unified-database';
import { withTransaction } from './retry-wrapper';
import { emitUserAuthRevoked } from './user-manager-auth-revocation';
import { cancelUserTasks } from './user-delegated-access';
import { IN_FLIGHT_GRACE_MS } from './user-email-verification';
import { getLocalBridgeRegistry } from '../services/local-bridge/registry';
import { createLogger } from '../utils/logger';

const logger = createLogger('UserAccountClosing');

/**
 * 계정을 닫은 커밋 뒤에 부른다. 던지지 않는다 — 계정은 이미 닫혔고, 실패는 로그로 남긴다.
 * @param taskIds 같은 트랜잭션에서 취소한 작업(cancelUserTasks)
 */
export async function stopClosedAccount(
    userId: string, reason: 'account_disabled' | 'account_deleted', taskIds: readonly string[],
): Promise<void> {
    // 브리지 연결은 연결할 때만 계정을 검증한다 — 이미 붙어 있는 연결을 여기서 닫는다
    getLocalBridgeRegistry().disconnectByUser(userId, reason);
    emitUserAuthRevoked({ userId, reason });
    try {
        await stopTasks(taskIds);
        await delay(IN_FLIGHT_GRACE_MS);
        emitUserAuthRevoked({ userId, reason });
        // 닫을 때 이미 실행을 시작하던 작업이 취소를 덮고 running 으로 올랐을 수 있다 — 새 작업·재실행은 잠금이 막아 여기 오지 않는다
        const late = await withTransaction(getPool(), (tx) => cancelUserTasks(tx, userId));
        // 처음 것도 다시 — 대기열에 오르기 전에 취소된 작업은 그 뒤에 실행을 시작했을 수 있다
        await stopTasks([...taskIds, ...late]);
    } catch (err) {
        logger.error(`닫은 계정의 진행 중 작업을 모두 멈추지 못했습니다(user=${userId}):`, err);
    }
}

async function stopTasks(taskIds: readonly string[]): Promise<void> {
    if (taskIds.length === 0) return;
    // 작업 서비스는 데이터 계층을 불러온다 — 순환을 피해 쓸 때 불러온다
    const { stopCancelledTasks } = await import('../services/agent-task/stop-cancelled-tasks');
    await stopCancelledTasks(taskIds);
}
