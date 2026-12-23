/**
 * 로그인한 사용자의 현재 비밀번호 확인(재인증용) — 사용자 id 로만 찾는다.
 *
 * UserManager.authenticate 를 쓰지 않는 이유: 이메일·이름으로 행을 찾아 다른 계정에 걸릴 수 있고,
 * last_login 갱신과 로그인 잠금 카운터까지 건드린다. 실패 횟수 제한은 호출부(auth/reauth)가 따로 센다.
 *
 * @module data/user-password-check
 */
import * as bcrypt from 'bcryptjs';
import { getPool } from './models/unified-database';

export async function verifyUserPassword(userId: string, password: string): Promise<boolean> {
    const result = await getPool().query<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = $1 AND is_active = TRUE',
        [userId],
    );
    const hash = result.rows[0]?.password_hash;
    return hash ? bcrypt.compare(password, hash) : false;
}
