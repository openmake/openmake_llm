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
import { withTransaction } from './retry-wrapper';
import { emitUserAuthRevoked } from './user-manager-auth-revocation';
import {
    closeDelegatedAccess, countReviewItems, hasPriorOAuthLogin, type AccountReviewItems, type ClosedAccess,
} from './user-delegated-access';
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
    access?: ClosedAccess & { review: AccountReviewItems };
}

/** 비밀번호를 바꾸고 옛 토큰을 끊는 시도 횟수 — 커밋이 초 경계를 넘기면 다시 잡는다 */
const TOKEN_CUT_ATTEMPTS = 5;
/** 토큰을 끊은 뒤 마지막 정리까지 두는 최소 간격(ms) — 이미 인증을 통과한 요청이 키·작업을 만들고 끝날 시간 */
const IN_FLIGHT_GRACE_MS = 200;
/** 저장된 무효화 시각을 기다리는 상한(ms) — 정상이면 다음 초 경계라 1초를 넘지 않는다 */
const MAX_TOKEN_WAIT_MS = 1_500;

async function waitUntil(atMs: number): Promise<void> {
    for (let left = atMs - Date.now(); left > 0; left = atMs - Date.now()) await delay(left);
}

/**
 * 비밀번호를 아무도 모르는 값으로 바꾸고 옛 토큰을 끊는다. 토큰의 iat 는 초 단위라 무효화 시각을 다음 초 경계로 올려, 지금 이 초에
 * 발급된 토큰까지 거부한다(보안 점검 G-3). 저장이 그 경계보다 늦게 끝났으면 그 사이 옛 상태를 읽고 발급된 토큰이 살아남으므로 다시 한다.
 * @returns 무효화 시각(ms) — 이미 확인된 계정이면 null
 */
async function cutCredentials(userId: string, passwordHash: string): Promise<number | null> {
    for (let attempt = 0; attempt < TOKEN_CUT_ATTEMPTS; attempt++) {
        const boundaryMs = (Math.floor(Date.now() / 1000) + 1) * 1000;
        const updated = await getPool().query(
            `UPDATE users SET password_hash = $1, tokens_valid_after = $2, updated_at = NOW()
             WHERE id = $3 AND email_verified_at IS NULL`,
            [passwordHash, new Date(boundaryMs), userId],
        );
        if ((updated.rowCount || 0) === 0) return null;
        if (Date.now() < boundaryMs) return boundaryMs;
    }
    throw new Error('토큰 무효화 시각을 확정하지 못했습니다');
}

/** 한 트랜잭션으로 API 키(와 실행 통로)를 닫는다. markVerified 면 확인됨으로 적는다. 다른 콜백이 먼저 끝냈으면 null */
async function closeAccess(
    userId: string, opts: { closeChannels: boolean; markVerified: boolean },
): Promise<{ keyIds: string[]; access?: UnverifiedResetResult['access'] } | null> {
    return withTransaction(getPool(), async (tx) => {
        const client = tx as PoolClient; // getPool().connect() 가 준 실제 pg 클라이언트 — withTransaction 의 타입만 좁다
        const row = await client.query('SELECT 1 FROM users WHERE id = $1 AND email_verified_at IS NULL FOR UPDATE', [userId]);
        if (row.rows.length === 0) return null;
        const keys = await client.query('DELETE FROM user_api_keys WHERE user_id = $1 RETURNING id', [userId]);
        const access = opts.closeChannels
            ? { ...await closeDelegatedAccess(client, userId), review: await countReviewItems(client, userId) }
            : undefined;
        if (opts.markVerified) await client.query('UPDATE users SET email_verified_at = NOW() WHERE id = $1', [userId]);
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
 * 미확인 계정의 비밀번호·토큰·API 키를 폐기하고 확인됨으로 적는다. 이 계정에 OAuth 로그인 기록이 없으면 로그인 없이 실행되는
 * 통로(트리거·예약·도구 서버 등)도 닫는다 — 기록이 있으면 주인이 쓰던 계정이라 그대로 둔다(hasPriorOAuthLogin).
 *
 * 정리를 두 번 한다: 토큰을 끊기 직전에 인증을 통과한 요청이 정리 뒤에 새 키·작업을 만들 수 있어, 잠깐 기다렸다가 한 번 더 닫고
 * 그때 확인됨으로 적는다. 중간에 실패하면 미확인으로 남아 다음 OAuth 로그인이 처음부터 다시 한다.
 * 돌아온 뒤에 발급하는 토큰은 무효화 시각을 지났다 — 이미 확인된 계정(null)도 다른 콜백이 정한 시각까지 기다린다.
 * @returns 이미 확인된 계정이거나 동시에 온 다른 콜백이 끝냈으면 null
 */
export async function resetUnverifiedAccount(userId: string, bcryptRounds: number): Promise<UnverifiedResetResult | null> {
    const passwordHash = await bcrypt.hash(randomBytes(RANDOM_PASSWORD_BYTES).toString('base64url'), bcryptRounds);
    const closeChannels = !(await hasPriorOAuthLogin(userId));

    let result: UnverifiedResetResult | null = null;
    const boundaryMs = await cutCredentials(userId, passwordHash);
    if (boundaryMs !== null) {
        emitUserAuthRevoked({ userId, reason: 'password_changed' });
        const first = await closeAccess(userId, { closeChannels, markVerified: false });
        disconnectBridges(first?.keyIds);
        await waitUntil(Math.max(boundaryMs, Date.now() + IN_FLIGHT_GRACE_MS));
        const last = first && await closeAccess(userId, { closeChannels, markVerified: true });
        disconnectBridges(last?.keyIds);
        if (first && last) result = mergeResults([first, last]);
    }

    // 동시에 온 콜백이 무효화 시각을 더 뒤로 옮겼을 수 있다 — 마지막 값을 읽어 기다린다
    const row = (await getPool().query('SELECT tokens_valid_after FROM users WHERE id = $1', [userId])).rows[0] as { tokens_valid_after: Date | null } | undefined;
    const validAfterMs = row?.tokens_valid_after ? new Date(row.tokens_valid_after).getTime() : 0;
    await waitUntil(Math.min(validAfterMs, Date.now() + MAX_TOKEN_WAIT_MS));
    return result;
}

function disconnectBridges(keyIds: readonly string[] = []): void {
    for (const keyId of keyIds) getLocalBridgeRegistry().disconnectByApiKey(keyId);
}
