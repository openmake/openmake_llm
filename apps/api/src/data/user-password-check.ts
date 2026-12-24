/**
 * 로그인한 사용자의 현재 비밀번호 확인과, 쓸 수 있는 비밀번호가 있는 계정인지의 판정(재인증용) — 사용자 id 로만 찾는다.
 *
 * UserManager.authenticate 를 쓰지 않는 이유: 이메일·이름으로 행을 찾아 다른 계정에 걸릴 수 있고,
 * last_login 갱신과 로그인 잠금 카운터까지 건드린다. 실패 횟수 제한은 호출부(auth/reauth)가 따로 센다.
 *
 * @module data/user-password-check
 */
import * as bcrypt from 'bcryptjs';
import { getPool } from './models/unified-database';
import type { TransactionClient } from './retry-wrapper';

export async function verifyUserPassword(userId: string, password: string): Promise<boolean> {
    const result = await getPool().query<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = $1 AND is_active = TRUE',
        [userId],
    );
    const hash = result.rows[0]?.password_hash;
    return hash ? bcrypt.compare(password, hash) : false;
}

/** 이 기록이 있으면 사용자가 아는 비밀번호가 있다 — 셀프 가입·첫 실행 셋업. OAuth 가입은 어느 것도 남기지 않는다. */
const PASSWORD_SET_ACTIONS = ['user.register', 'setup.completed'];
/** 비밀번호를 바꾼 기록 — 관리자가 초기화하면 user_id 는 관리자이고, 비밀번호가 바뀐 계정은 resource_id 다 */
const PASSWORD_CHANGED_ACTION = 'password.changed';
/** details.method 가 password 일 때만 증거가 되는 기록 (login.succeeded 는 보존 기간이 지나면 지워진다) */
const PASSWORD_USED_ACTIONS = ['login.succeeded', 'api_key.reveal'];
/** 비밀번호를 임의 값으로 바꾼 기록 — 그 앞의 증거는 더 이상 맞지 않는다 */
const PASSWORD_REVOKED_ACTION = 'user.unverified_credentials_revoked';

/**
 * 쓸 수 있는 비밀번호가 있다고 **감사 기록으로 확인되는** 계정인가.
 * users 에는 이를 알려 주는 열이 없다(OAuth 계정도 임의 비밀번호의 해시를 가진다).
 * false 는 "없다"가 아니라 "확인되지 않는다" — 기록 없이 만든 계정(관리자가 만든 뒤 비밀번호로 로그인한 적 없음)이 여기 든다.
 * @param db 트랜잭션 안에서 부를 때 그 연결
 */
export async function hasKnownPassword(userId: string, db: Pick<TransactionClient, 'query'> = getPool()): Promise<boolean> {
    const result = await db.query(
        `SELECT EXISTS (
             SELECT 1 FROM audit_logs
              WHERE ((user_id = $1 AND (action = ANY($2) OR (action = ANY($3) AND details->>'method' = 'password')))
                     OR (action = $5 AND resource_id = $1))
                AND timestamp > COALESCE(
                    (SELECT MAX(timestamp) FROM audit_logs WHERE user_id = $1 AND action = $4), '-infinity')
         ) AS known`,
        [userId, PASSWORD_SET_ACTIONS, PASSWORD_USED_ACTIONS, PASSWORD_REVOKED_ACTION, PASSWORD_CHANGED_ACTION],
    );
    return (result.rows[0] as { known: boolean }).known;
}
