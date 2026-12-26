/**
 * 이메일 소유 확인(보안 점검 A1-1) — users.email_verified_at(마이그레이션 237) 기록과 미확인 계정의 자격증명 폐기.
 *
 * 셀프 가입은 이메일 소유를 확인하지 않으므로, 남의 주소로 먼저 가입해 둔 계정에 주인의 OAuth 로그인이 붙을 수 있다.
 * 그때 먼저 심어 둔 비밀번호·토큰·API 키가 살아 있으면 두 사람이 한 계정을 쓰게 된다 — 붙이기 전에 전부 폐기한다.
 * 로그인 없이 그 계정으로 실행되는 통로는 data/user-delegated-access.ts 가 닫는다(보안 점검 G-1).
 * 호출부: data/user-manager.ts(계정 생성·resetUnverifiedAccount), 판정은 services/AuthService.ts findOrCreateOAuthUser.
 *
 * @module data/user-email-verification
 */
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import * as bcrypt from 'bcryptjs';
import type { PoolClient } from 'pg';
import { getPool } from './models/unified-database';
import { withTransaction, type TransactionClient } from './retry-wrapper';
import { emitUserAuthRevoked } from './user-manager-auth-revocation';
import { cutTokensOfThisSecond, raiseTokensValidAfter } from './user-manager-token-invalidation';
import { waitForInvalidation } from '../auth/token-invalidation';
import { unlinkOAuthIdentities } from './oauth-identities';
import { closeDelegatedAccess, hasPriorOAuthLogin, type ClosedAccess } from './user-delegated-access';
import { recordAccountProtectionNotice } from './account-protection-notice';
import { getLocalBridgeRegistry } from '../services/local-bridge/registry';
import { createLogger } from '../utils/logger';

const logger = createLogger('UserEmailVerification');

/** 아무도 모르는 비밀번호의 바이트 수 */
const RANDOM_PASSWORD_BYTES = 32;

/**
 * 새로 만든 계정을 확인됨으로 적는다(OAuth 신규·첫 실행 관리자·관리자가 만든 계정).
 * 실패해도 계정 생성은 그대로 둔다 — NULL 은 "미확인"이라 다음 OAuth 로그인이 자격증명을 다시 정리할 뿐이고,
 * 던지면 이미 만들어진 계정을 두고 생성 실패로 응답하게 된다(237 미적용 DB 의 부팅 관리자 생성도 막힌다).
 */
export async function markEmailVerified(userId: string): Promise<void> {
    try {
        await getPool().query('UPDATE users SET email_verified_at = NOW() WHERE id = $1 AND email_verified_at IS NULL', [userId]);
    } catch (err) {
        logger.warn(`이메일 확인 시각 기록 실패 — 미확인으로 남긴다(user=${userId}): ${err instanceof Error ? err.message : String(err)}`);
    }
}

/** 폐기 결과 — 감사 기록과 커밋 뒤 정리에 쓴다 */
export interface UnverifiedResetResult {
    revokedApiKeys: number;
    /** 이전 OAuth 로그인 기록이 없어 실행 통로까지 닫았을 때만 있다 */
    access?: ClosedAccess;
}

/** DB 에서 닫은 통로의 실행 중인 몫(작업·도구 서버 연결)을 멈춘다 — 정리할 때마다 커밋 직후에 부른다. 던지지 않는다 */
export type StopRunningAccess = (userId: string, access: Pick<ClosedAccess, 'cancelledTaskIds' | 'toolServerIds'>) => Promise<void>;

/** 확인됨으로 적는 트랜잭션에서 함께 남기는 기록 */
export type AlongsideVerification = (db: TransactionClient, userId: string) => Promise<void>;

/** 토큰을 끊은 뒤 마지막 정리까지 두는 최소 간격(ms) — 이미 인증을 통과한 요청이 키·작업을 만들고 끝날 시간 */
export const IN_FLIGHT_GRACE_MS = 200;

/**
 * 비밀번호를 아무도 모르는 값으로 바꾸고, 지금 이 초에 발급된 것까지 옛 토큰을 끊는다(보안 점검 G-3).
 * @returns 무효화 시각(ms) — 이미 확인된 계정이면 null
 */
async function cutCredentials(userId: string, passwordHash: string): Promise<number | null> {
    return cutTokensOfThisSecond(async (at) => (await getPool().query(
        `UPDATE users SET password_hash = $1, ${raiseTokensValidAfter('$2')}, updated_at = NOW()
         WHERE id = $3 AND email_verified_at IS NULL`,
        [passwordHash, at, userId],
    )).rowCount ?? 0);
}

/**
 * 한 트랜잭션으로 API 키·OAuth 신원(과 실행 통로)을 닫는다. 다른 콜백이 먼저 끝냈으면 null.
 * @param opts.verifyIfCutAt 있으면 확인됨으로 적는다 — 무효화 시각이 이 값(ms)보다 앞당겨져 있으면 옛 토큰이 살아 있다는
 *   뜻이라 던진다(보안 점검 H-1). 미확인으로 남아 다음 OAuth 로그인이 처음부터 다시 한다.
 * @param opts.alongside 확인됨과 함께 남길 기록 — 적지 못하면 확인됨도 적지 않는다
 */
async function closeAccess(
    userId: string, opts: { closeChannels: boolean; verifyIfCutAt?: number; alongside?: AlongsideVerification },
): Promise<{ keyIds: string[]; access?: UnverifiedResetResult['access'] } | null> {
    return withTransaction(getPool(), async (tx) => {
        const client = tx as PoolClient; // getPool().connect() 가 준 실제 pg 클라이언트 — withTransaction 의 타입만 좁다
        const row = await client.query('SELECT tokens_valid_after FROM users WHERE id = $1 AND email_verified_at IS NULL FOR UPDATE', [userId]);
        if (row.rows.length === 0) return null;
        const keys = await client.query('DELETE FROM user_api_keys WHERE user_id = $1 RETURNING id', [userId]);
        await unlinkOAuthIdentities(client, userId);
        const access = opts.closeChannels ? await closeDelegatedAccess(client, userId) : undefined;
        if (access) await recordAccountProtectionNotice(client, userId, { revokedApiKeys: keys.rows.length, closed: access.closed, review: access.review });
        if (opts.verifyIfCutAt !== undefined) {
            const { tokens_valid_after: cutAt } = row.rows[0] as { tokens_valid_after: Date | null };
            if (!cutAt || cutAt.getTime() < opts.verifyIfCutAt) throw new Error('토큰 무효화 시각이 앞당겨져 계정을 확인됨으로 적지 않습니다');
            await client.query('UPDATE users SET email_verified_at = NOW() WHERE id = $1', [userId]);
            await opts.alongside?.(tx, userId);
        }
        return { keyIds: (keys.rows as Array<{ id: string }>).map((r) => r.id), access };
    });
}

function mergeResults(results: ReadonlyArray<NonNullable<Awaited<ReturnType<typeof closeAccess>>>>): UnverifiedResetResult {
    const merged: UnverifiedResetResult = { revokedApiKeys: results.reduce((n, r) => n + r.keyIds.length, 0) };
    for (const { access } of results) {
        if (!access) continue;
        merged.access ??= { closed: {}, cancelledTaskIds: [], toolServerIds: [], review: access.review };
        for (const [key, n] of Object.entries(access.closed)) merged.access.closed[key] = (merged.access.closed[key] ?? 0) + n;
        merged.access.cancelledTaskIds.push(...access.cancelledTaskIds);
        merged.access.toolServerIds.push(...access.toolServerIds);
        merged.access.review = access.review;
    }
    return merged;
}

/**
 * 미확인 계정의 비밀번호·토큰·API 키·OAuth 신원을 폐기하고 확인됨으로 적는다. 이 계정에 OAuth 로그인 기록이 없으면 로그인 없이 실행되는
 * 통로(트리거·예약·도구 서버 등)도 닫는다 — 기록이 있으면 주인이 쓰던 계정이라 그대로 둔다(hasPriorOAuthLogin).
 *
 * 정리를 두 번 한다: 토큰을 끊기 직전에 인증을 통과한 요청이 정리 뒤에 새 키·작업을 만들 수 있어, 잠깐 기다렸다가 한 번 더 닫고
 * 그때 확인됨으로 적는다. 중간에 실패하면 미확인으로 남아 다음 OAuth 로그인이 처음부터 다시 한다.
 * 닫을 때마다 바로 실행도 멈춘다 — 마지막 정리가 실패해도 이미 닫은 작업이 계속 돌지 않는다.
 * 돌아온 뒤에 발급하는 토큰은 무효화 시각을 지났다 — 이미 확인된 계정(null)도 다른 콜백이 정한 시각까지 기다린다.
 * @param alongside 이메일 주인의 기록(생년월일·동의) — 먼저 가입한 사람이 읽지 못하게, 그 사람의 접근을 모두 끊은 마지막 정리에서 남긴다
 * @returns 이미 확인된 계정이거나 동시에 온 다른 콜백이 끝냈으면 null — 이때 alongside 는 부르지 않는다
 */
export async function resetUnverifiedAccount(
    userId: string, bcryptRounds: number, stopRunning: StopRunningAccess, alongside?: AlongsideVerification,
): Promise<UnverifiedResetResult | null> {
    const passwordHash = await bcrypt.hash(randomBytes(RANDOM_PASSWORD_BYTES).toString('base64url'), bcryptRounds);
    const closeChannels = !(await hasPriorOAuthLogin(userId));

    let result: UnverifiedResetResult | null = null;
    const boundaryMs = await cutCredentials(userId, passwordHash);
    if (boundaryMs !== null) {
        // 열린 소켓과 진행 중 채팅·작업을 먼저 멈춘다 — 살아 있으면 마지막 정리 뒤에도 작업을 위임하고 도구를 부른다(보안 점검 H-4)
        emitUserAuthRevoked({ userId, reason: 'credentials_revoked' });
        const first = await closeAccess(userId, { closeChannels });
        disconnectBridges(first?.keyIds);
        if (first?.access) await stopRunning(userId, first.access);
        await delay(Math.max(boundaryMs - Date.now(), IN_FLIGHT_GRACE_MS));
        emitUserAuthRevoked({ userId, reason: 'credentials_revoked' }); // 끊기 직전에 인증을 통과해 그 뒤에 열린 소켓·채팅
        const last = first && await closeAccess(userId, { closeChannels, verifyIfCutAt: boundaryMs, alongside });
        disconnectBridges(last?.keyIds);
        if (last?.access) await stopRunning(userId, last.access);
        if (first && last) result = mergeResults([first, last]);
    }

    // 동시에 온 콜백이 무효화 시각을 더 뒤로 옮겼을 수 있다 — 마지막 값을 읽어 기다린다
    const row = (await getPool().query('SELECT tokens_valid_after FROM users WHERE id = $1', [userId])).rows[0] as { tokens_valid_after: Date | null } | undefined;
    await waitForInvalidation(row?.tokens_valid_after);
    return result;
}

function disconnectBridges(keyIds: readonly string[] = []): void {
    for (const keyId of keyIds) getLocalBridgeRegistry().disconnectByApiKey(keyId);
}
