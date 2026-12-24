/**
 * 사용자 토큰 무효화(보안 점검 A2) — users.tokens_valid_after(마이그레이션 194) 갱신.
 *
 * 이 시각 이전에 발급된 토큰은 auth/token-invalidation.ts isIssuedBeforeInvalidation 이 거부한다.
 * 값은 앞으로만 간다(보안 점검 H-1) — 폐기가 다음 초 경계로 올려 둔 시각을 뒤이은 쓰기가 "지금"으로 되돌리면, 그 초에 발급해 둔
 * 토큰이 되살아난다. 그래서 이 열을 쓰는 UPDATE 는 모두 raiseTokensValidAfter 조각을 쓴다.
 *
 * @module data/user-manager-token-invalidation
 */
import { getPool } from './models/unified-database';
import { isIssuedBeforeInvalidation } from '../auth/token-invalidation';
import { createLogger } from '../utils/logger';

const logger = createLogger('UserTokenInvalidation');

/**
 * SET 절 조각 — 시각은 앞당겨지지 않고, 무효화할 때마다 적어도 1ms 앞으로 간다. 같은 초에 두 번 끊어도 값이 달라야 그 사이에
 * 발급하려던 쪽이 알아챈다(isSameInvalidation, 보안 점검 H-10). value 는 매개변수 자리(`$3`)나 `NOW()` 만 넘긴다
 */
export function raiseTokensValidAfter(value: string): string {
    return `tokens_valid_after = GREATEST(tokens_valid_after + INTERVAL '1 millisecond', ${value})`;
}

/** 토큰을 끊는 시도 횟수 — 커밋이 초 경계를 넘기면 다시 잡는다 */
const TOKEN_CUT_ATTEMPTS = 5;

/**
 * 지금 이 초에 발급된 토큰까지 끊는다(보안 점검 G-3) — 토큰의 iat 는 초 단위라 무효화 시각을 다음 초 경계로 올린다.
 * 저장이 그 경계보다 늦게 끝났으면 그 사이 옛 상태를 읽고 발급된 토큰이 살아남으므로 다시 한다.
 * @param write 받은 시각으로 UPDATE 하고 바뀐 행 수를 돌려준다
 * @returns 무효화 시각(ms) — 바꿀 행이 없으면 null
 */
export async function cutTokensOfThisSecond(write: (at: Date) => Promise<number>): Promise<number | null> {
    for (let attempt = 0; attempt < TOKEN_CUT_ATTEMPTS; attempt++) {
        const boundaryMs = (Math.floor(Date.now() / 1000) + 1) * 1000;
        if ((await write(new Date(boundaryMs))) === 0) return null;
        if (Date.now() < boundaryMs) return boundaryMs;
    }
    throw new Error('토큰 무효화 시각을 확정하지 못했습니다');
}

/**
 * 비밀번호처럼 다른 열과 함께 끊는다 — 저장이 경계보다 늦게 끝났으면 무효화 시각만 다시 올린다(다른 열을 두 번 쓰지 않는다).
 * @param write 받은 시각을 함께 적는 UPDATE. 바뀐 행 수를 돌려준다
 * @returns 이 호출이 정한 무효화 시각(ms) — 바꿀 행이 없으면 null. 다시 올리기 전에 다른 쪽이 끊었으면 그 전의 값을 돌려줘,
 *   저장된 값과 견주는 쪽(isSameInvalidation)이 알아채게 한다
 */
export async function cutTokensWith(userId: string, write: (at: Date) => Promise<number | null>): Promise<number | null> {
    let ours: Date | undefined;
    let cutByOthers = false;
    const cutAt = await cutTokensOfThisSecond(async (at) => {
        if (ours) {
            cutByOthers ||= (await raiseCutoff(userId, at, ours)) === 0;
            if (cutByOthers) return raiseCutoff(userId, at);
        } else if (!(await write(at))) return 0;
        ours = at;
        return 1;
    });
    return cutByOthers && ours ? ours.getTime() : cutAt;
}

/** @param from 있으면 무효화 시각이 이 값 그대로일 때만 올린다 */
async function raiseCutoff(userId: string, at: Date, from?: Date): Promise<number> {
    const sql = `UPDATE users SET ${raiseTokensValidAfter('$1')} WHERE id = $2`;
    const result = from
        ? await getPool().query(`${sql} AND tokens_valid_after = $3`, [at, userId, from])
        : await getPool().query(sql, [at, userId]);
    return result.rowCount ?? 0;
}

/**
 * refresh 재사용이 드러났을 때 그 사용자의 토큰을 모두 끊는다. 다시 온 토큰이 이미 무효화 시각 전에 발급된 것이면 아무것도 하지
 * 않는다 — 그 토큰에서 갱신된 것은 모두 죽어 있고, 다시 끊으면 옛 토큰을 쥔 사람이 새로 로그인한 주인을 계속 로그아웃시킬 수 있다.
 * @param issuedAtSec 다시 온 refresh 의 iat(서명을 확인한 값)
 * @returns 끊었는지
 */
export async function invalidateReusedTokenFamily(userId: string, issuedAtSec: number | undefined): Promise<boolean> {
    const row = (await getPool().query('SELECT tokens_valid_after FROM users WHERE id = $1', [userId])).rows[0] as { tokens_valid_after: Date | null } | undefined;
    if (!row || isIssuedBeforeInvalidation(issuedAtSec, row.tokens_valid_after)) return false;
    return (await cutTokensOfThisSecond((at) => raiseCutoff(userId, at))) !== null;
}

/**
 * 부팅 관리자 승격·비밀번호 덮어쓰기 UPDATE(보안 점검 A11) — 같은 UPDATE 에서 이전 토큰을 끊는다. 다른 폐기와 같이 다음 초 경계까지
 * 올린다: 토큰의 iat 는 초 단위라 "지금"으로 적으면 같은 초에 발급된 토큰이 살아남는다.
 * server.ts 는 마이그레이션 자동 적용 뒤에 UserManager 를 초기화하지만, DB_AUTO_MIGRATE=false 이고 194 를 수동 적용하지
 * 않았으면 열이 없다. 그때(42703 undefined_column)는 열 없이 같은 UPDATE 를 다시 실행한다 — 열이 없으면 무효화 검사도 없고,
 * 부팅을 막을 이유가 없다. 다른 오류는 그대로 던진다(부팅 Fail-Fast).
 * @param columns 바꿀 열과 값 — 열 이름은 코드에 적힌 것만 넘긴다
 */
export async function updateUserInvalidatingTokens(userId: string, columns: Readonly<Record<string, unknown>>): Promise<void> {
    const pool = getPool();
    const setSql = Object.keys(columns).map((column, i) => `${column} = $${i + 2}`).join(', ');
    const params = [userId, ...Object.values(columns)];
    try {
        await cutTokensWith(userId, async (at) => (await pool.query(
            `UPDATE users SET ${setSql}, ${raiseTokensValidAfter(`$${params.length + 1}`)} WHERE id = $1`, [...params, at],
        )).rowCount);
    } catch (err) {
        if ((err as { code?: string }).code !== '42703') throw err;
        logger.warn(`users.tokens_valid_after 없음(마이그레이션 194 미적용, DB_AUTO_MIGRATE=false?) — 토큰 무효화 없이 갱신: ${(err as Error).message}`);
        await pool.query(`UPDATE users SET ${setSql} WHERE id = $1`, params);
    }
}
