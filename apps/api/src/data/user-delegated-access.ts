/**
 * 로그인 없이 그 계정의 권한으로 실행되는 통로와, 남에게 닿는 출구를 닫는다(보안 점검 G-1).
 *
 * 남의 주소로 먼저 가입한 사람은 비밀번호·토큰·API 키를 잃어도 미리 걸어 둔 웹훅 트리거·예약·도구 서버로 계속 그 계정을 쓸 수
 * 있다. 실행 통로는 끄기만 하고(주인이 보고 다시 켤 수 있다) 푸시 구독·공유 링크처럼 남에게 닿는 것은 지운다.
 * 대화·메모리·맞춤 지침·에이전트·스킬 같은 내용물은 건드리지 않고, 주인이 살펴볼 것으로 수만 센다.
 *
 * add-on 이 소유한 표는 각 add-on 의 데이터 모듈(onCredentialsRevoked)이 맡는다.
 * 호출부: data/user-email-verification.ts — 그 트랜잭션 안에서만 쓴다(하나라도 실패하면 로그인을 거절한다).
 *
 * @module data/user-delegated-access
 */
import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { TransactionClient } from './retry-wrapper';
import { getPool } from './models/unified-database';
import { withTransitionEventSql } from './repositories/agent-task-event-sql';
import { getAddonDataModules } from '../addon-host/addon-data';
import { getScheduleOwnerChangedReason } from '../prompts/agent-task-schedule';
import { encryptToken } from '../utils/token-crypto';
import { createLogger } from '../utils/logger';

const logger = createLogger('UserDelegatedAccess');

type Tx = Pick<PoolClient, 'query'>;

/** 새 웹훅 비밀값의 바이트 수 — 아무에게도 알려 주지 않는다(주인이 다시 쓰려면 재발급한다) */
const TRIGGER_SECRET_BYTES = 32;

/** 주인이 직접 살펴볼 것 — 폐기가 건드리지 않은 내용물. add-on 이 가진 내용물은 그 데이터 모듈이 센 수가 함께 실린다 */
export interface AccountReviewItems {
    /** 대화에 자동으로 들어간다 */
    memories: number;
    /** 대화에 자동으로 들어간다 */
    customInstructions: boolean;
    agents: number;
    /** 설치된 확장 */
    extensions: number;
    taskTemplates: number;
    [addonItem: string]: number | boolean;
}

export interface ClosedAccess {
    /** 닫은 것의 종류별 수(0 은 싣지 않는다) — 감사 기록에 그대로 실린다 */
    closed: Record<string, number>;
    /** 취소한 작업 — 커밋 뒤 이 프로세스의 실행을 멈춘다(services/agent-task/stop-cancelled-tasks) */
    cancelledTaskIds: string[];
    /** 커밋 뒤 떠 있는 연결을 닫을 도구 서버(ToolRuntime.releaseServers) */
    toolServerIds: string[];
    review: AccountReviewItems;
}

/** 매개변수는 사용자 id 하나 */
const CLOSE_STATEMENTS: ReadonlyArray<readonly [key: string, sql: string]> = [
    // 외부 모델 키 — base URL·계정이 남의 것이면 주인의 대화가 그쪽으로 간다
    ['externalKeys', 'UPDATE user_external_api_keys SET enabled = FALSE, updated_at = NOW() WHERE user_id = $1 AND is_active = TRUE AND enabled = TRUE'],
    ['approvalGrants', 'DELETE FROM chat_approval_grants WHERE user_id = $1'],
    ['webPushSubscriptions', 'DELETE FROM push_subscriptions_store WHERE user_id = $1'],
    ['mobilePushTokens', 'DELETE FROM mobile_push_tokens WHERE user_id = $1'],
    // 공유를 끄는 화면과 같은 처리(행 삭제) — 원본 대화·작업·아티팩트는 그대로다
    ['taskShares', 'DELETE FROM agent_task_shares WHERE owner_user_id = $1'],
    ['conversationShares', 'DELETE FROM conversation_shares WHERE owner_user_id = $1'],
    ['conversationSharePreviews', 'DELETE FROM conversation_share_previews WHERE owner_user_id = $1'],
    ['artifactPublications', 'DELETE FROM artifact_publications WHERE owner_user_id = $1'],
];

/** 장기 실행 체인의 취소 표식은 루트에 둔다 — 없으면 중단 직전의 구간이 다음 구간을 만들 수 있다 */
const CANCEL_CHAINS_SQL = `
    UPDATE agent_tasks SET long_running = COALESCE(long_running, '{}'::jsonb) || '{"cancelled":true}'::jsonb WHERE id = ANY($1::text[])`;

/** 대기 중이거나 아직 쓰지 않은 승인 — 취소한 작업을 다시 실행해도 옛 승인이 쓰이지 않게 */
const VOID_APPROVALS_SQL = `
    UPDATE agent_task_approvals SET status = 'aborted', decided_at = COALESCE(decided_at, NOW())
     WHERE user_id = $1 AND (status = 'pending' OR (status = 'approved' AND consumed_at IS NULL))`;

/** 그 사용자의 끝나지 않은 작업을 취소로 적는다. 커밋 뒤 돌려받은 작업의 실행을 멈춘다(services/agent-task/stop-cancelled-tasks) */
export async function cancelUserTasks(tx: Pick<TransactionClient, 'query'>, userId: string): Promise<string[]> {
    const { rows } = await tx.query(
        `UPDATE agent_tasks SET status = 'cancelled', completed_at = NOW(), updated_at = NOW()
          WHERE user_id = $1 AND status IN ('pending', 'queued', 'running', 'paused')
          RETURNING id, chain_root_task_id`,
        [userId],
    );
    const cancelled = rows as Array<{ id: string; chain_root_task_id: string | null }>;
    const chainRoots = [...new Set(cancelled.flatMap((r) => r.chain_root_task_id ?? []))];
    if (chainRoots.length > 0) await tx.query(CANCEL_CHAINS_SQL, [chainRoots]);
    return cancelled.map((r) => r.id);
}

/**
 * 부팅 복구가 되살리지 않기로 한 작업을 취소로 적는다 — 재시작 마킹(failed)은 끝나지 않은 상태가 아니라서 cancelUserTasks 가 취소하지 않는다.
 * 전이 이벤트를 남겨, 취소 전의 승인이 나중의 재실행에 쓰이지 않게 한다. 닫힌 계정에 알릴 것은 없어 종료 알림 표식을 지운다.
 * @returns 취소했으면 true — 그 사이 계정이 다시 켜졌거나 작업이 끝났으면 건드리지 않는다
 */
export async function cancelInterruptedTaskOfClosedAccount(tx: Pick<TransactionClient, 'query'>, taskId: string): Promise<boolean> {
    const cancelled = await tx.query(withTransitionEventSql(
        `UPDATE agent_tasks t SET status = 'cancelled', error = NULL, failure_class = NULL, completed_at = NOW(), updated_at = NOW(), terminal_notify_pending = FALSE
           FROM (SELECT id, status AS prev FROM agent_tasks WHERE id = $1 FOR UPDATE) o
          WHERE t.id = o.id AND (o.prev IN ('pending', 'queued', 'running', 'paused') OR (o.prev = 'failed' AND t.error = 'server restarted'))
            AND EXISTS (SELECT 1 FROM users u WHERE u.id = t.user_id AND u.is_active IS NOT TRUE)
          RETURNING o.prev`, { taskId: '$1', to: "'cancelled'", reason: "'account_inactive'" }), [taskId]);
    if (cancelled.rows.length === 0) return false;
    const { rows } = await tx.query('SELECT chain_root_task_id FROM agent_tasks WHERE id = $1 AND chain_root_task_id IS NOT NULL', [taskId]);
    const roots = (rows as Array<{ chain_root_task_id: string }>).map((r) => r.chain_root_task_id);
    if (roots.length > 0) await tx.query(CANCEL_CHAINS_SQL, [roots]);
    return true;
}

export async function closeDelegatedAccess(tx: Tx, userId: string): Promise<ClosedAccess> {
    const counts: Record<string, number> = {};
    const count = (key: string, n: number | null): void => { if (n) counts[key] = (counts[key] ?? 0) + n; };

    const secret = encryptToken(randomBytes(TRIGGER_SECRET_BYTES).toString('base64url'));
    // 이미 꺼 둔 트리거도 비밀값은 바꾼다 — 주인이 다시 켰을 때 옛 비밀값이 통하지 않게. 수는 켜져 있던 것만 센다
    const triggers = await tx.query(
        `WITH before AS (SELECT id, enabled FROM agent_task_triggers WHERE user_id = $1 FOR UPDATE)
         UPDATE agent_task_triggers t SET enabled = FALSE, secret_encrypted = $2, updated_at = NOW()
           FROM before WHERE t.id = before.id RETURNING before.enabled`,
        [userId, secret],
    );
    count('triggers', (triggers.rows as Array<{ enabled: boolean }>).filter((r) => r.enabled).length);

    const schedules = await tx.query(
        `UPDATE agent_task_schedules SET enabled = FALSE, retry_at = NULL, disabled_reason = $2, updated_at = NOW()
          WHERE user_id = $1 AND enabled = TRUE`,
        [userId, getScheduleOwnerChangedReason()],
    );
    count('schedules', schedules.rowCount);

    const cancelledTaskIds = await cancelUserTasks(tx, userId);
    count('tasks', cancelledTaskIds.length);
    // 주인이 취소한 작업을 다시 실행해도 남이 켜 둔 자동 승인으로 돌지 않게
    if (cancelledTaskIds.length > 0) await tx.query('UPDATE agent_tasks SET auto_approve = FALSE WHERE id = ANY($1::text[])', [cancelledTaskIds]);
    count('approvals', (await tx.query(VOID_APPROVALS_SQL, [userId])).rowCount);
    for (const [key, sql] of CLOSE_STATEMENTS) count(key, (await tx.query(sql, [userId])).rowCount);

    // 꺼진 add-on 도 행은 남아 있어 다시 켜면 살아난다 — 불러오지 못했으면 닫지 못한 채로 두지 않고 전체를 되돌린다
    const toolServerIds: string[] = [];
    const addonReview: Record<string, number> = {};
    for (const { addonId, data, error } of getAddonDataModules()) {
        if (error) throw new Error(`add-on '${addonId}' 데이터 모듈을 불러오지 못해 계정 통로를 닫지 못했습니다: ${error}`);
        const result = await data?.onCredentialsRevoked?.(tx, userId);
        if (!result) continue;
        for (const [key, n] of Object.entries(result.closed)) count(key, n);
        toolServerIds.push(...(result.toolServerIds ?? []));
        Object.assign(addonReview, result.review);
    }

    const review = { ...addonReview, ...await countReviewItems(tx, userId) };
    return { closed: counts, cancelledTaskIds, toolServerIds, review };
}

async function countReviewItems(tx: Tx, userId: string): Promise<AccountReviewItems> {
    const row = (await tx.query(
        `SELECT (SELECT COUNT(*)::int FROM user_memories WHERE user_id = $1) AS memories,
                (SELECT COUNT(*)::int FROM user_agents WHERE user_id = $1) AS agents,
                (SELECT COUNT(*)::int FROM user_extensions WHERE user_id = $1 AND status = 'active') AS extensions,
                (SELECT COUNT(*)::int FROM agent_task_templates WHERE user_id = $1) AS task_templates,
                COALESCE((SELECT BTRIM(custom_instructions) <> '' FROM users WHERE id = $1), FALSE) AS custom_instructions`,
        [userId],
    )).rows[0] as { memories: number; agents: number; extensions: number; task_templates: number; custom_instructions: boolean };
    return {
        memories: row.memories, customInstructions: row.custom_instructions,
        agents: row.agents, extensions: row.extensions, taskTemplates: row.task_templates,
    };
}

/** 교환 코드를 만든 방식 — 비밀번호 세션으로 받은 SSO 코드('sso:<client>:session')는 이메일 소유의 근거가 아니라 여기 들지 않는다 */
const OAUTH_ORIGIN_SQL = `'^(sso:[^:]+:)?(google|github|kakao)$'`;

/** audit_logs 의 로그인 성공 행이 OAuth 로그인인지 — 보존 정리(data/db-retention)도 같은 조건으로 근거를 남긴다 */
export const OAUTH_LOGIN_SUCCEEDED_SQL = `(action = 'login.succeeded' AND (details->>'method' = 'oauth'
    OR (details->>'method' = 'exchange' AND details->>'provider' ~ ${OAUTH_ORIGIN_SQL})))`;

/**
 * 이 계정에 OAuth 로 로그인한 기록이 있는가 — 있으면 주인이 이미 쓰던 계정으로 보고 통로를 끄지 않는다(예약·도구 서버가 돌고 있다).
 * login.succeeded 는 보존 기간이 지나면 지워지지만 미확인 계정의 OAuth 로그인은 남긴다(purgeLoginAudit). 그 규칙이 생기기 전에
 * 지워진 기록은 되살릴 수 없어, 지우지 않는 auth.mobile_exchange 도 함께 본다.
 * 조회가 실패하면 false — 기록이 없는 것과 같게 다뤄 통로를 닫는다.
 */
export async function hasPriorOAuthLogin(userId: string): Promise<boolean> {
    try {
        const r = await getPool().query(
            `SELECT 1 FROM audit_logs
              WHERE user_id = $1
                AND (${OAUTH_LOGIN_SUCCEEDED_SQL}
                  OR (action = 'auth.mobile_exchange' AND details->>'detail' ~ ${OAUTH_ORIGIN_SQL}))
              LIMIT 1`,
            [userId],
        );
        return r.rows.length > 0;
    } catch (err) {
        logger.warn(`OAuth 로그인 기록 조회 실패 — 기록이 없는 것으로 보고 통로를 닫는다(user=${userId}): ${err instanceof Error ? err.message : String(err)}`);
        return false;
    }
}
