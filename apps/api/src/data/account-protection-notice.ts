/**
 * 주인이 아직 확인하지 않은 보안 알림(보안 점검 H-2) — 남이 먼저 만든 계정의 자격증명·실행 통로를 닫았을 때 users.preferences 의
 * 키 하나에 적어 두고, 웹이 읽어 보인 뒤 주인이 닫으면 지운다.
 *
 * 주소 매개변수로 알리면 링크만으로 거짓 알림을 띄울 수 있고, 모바일·SSO 로 처음 들어온 주인은 알림을 받지 못한다.
 * 폐기와 같은 트랜잭션에서 적으므로 로그인이 중간에 실패해도 닫은 것이 남아, 다시 들어왔을 때 합쳐서 보인다.
 * 사용자가 값을 써 넣을 수는 없다 — 설정 저장(PUT /api/users/me/preferences)은 허용한 키만 받는다.
 *
 * @module data/account-protection-notice
 */
import type { PoolClient } from 'pg';
import type { AccountReviewItems } from './user-delegated-access';

/** users.preferences 의 키 — 웹(lib/account-protection-notice.ts)이 같은 이름으로 읽는다 */
export const ACCOUNT_PROTECTION_NOTICE_KEY = 'accountProtectionNotice';

export interface AccountProtectionNotice {
    /** 마지막으로 닫은 시각(ISO) */
    at: string;
    revokedApiKeys: number;
    /** 닫은 것의 종류별 수 — 감사 기록의 closed 와 같다 */
    closed: Record<string, number>;
    /** 주인이 살펴볼 것 — 감사 기록의 review 와 같다 */
    review: AccountReviewItems;
}

/** 이번에 닫은 것을 저장된 알림에 더한다. 닫은 것도 살펴볼 것도 없으면 적지 않는다. 부르는 쪽이 users 행을 잠근 트랜잭션 안에서만 쓴다 */
export async function recordAccountProtectionNotice(
    tx: Pick<PoolClient, 'query'>, userId: string, round: Omit<AccountProtectionNotice, 'at'>,
): Promise<void> {
    const stored = (await tx.query('SELECT preferences -> $2 AS notice FROM users WHERE id = $1', [userId, ACCOUNT_PROTECTION_NOTICE_KEY]))
        .rows[0] as { notice: AccountProtectionNotice | null } | undefined;
    const closed: Record<string, number> = { ...stored?.notice?.closed };
    for (const [key, n] of Object.entries(round.closed)) closed[key] = (closed[key] ?? 0) + n;
    const revokedApiKeys = (stored?.notice?.revokedApiKeys ?? 0) + round.revokedApiKeys;
    if (revokedApiKeys === 0 && Object.keys(closed).length === 0 && !Object.values(round.review).some(Boolean)) return;

    const notice: AccountProtectionNotice = { at: new Date().toISOString(), revokedApiKeys, closed, review: round.review };
    await tx.query('UPDATE users SET preferences = preferences || $2::jsonb WHERE id = $1', [userId, JSON.stringify({ [ACCOUNT_PROTECTION_NOTICE_KEY]: notice })]);
}
