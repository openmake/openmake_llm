/**
 * 계정이 지금 쓸 수 있는 상태인가 — 로그인한 요청 없이 그 계정의 권한으로 무언가를 시작하는 자리가 시작 직전에 묻는다.
 *
 * 로그인·API 키 요청은 인증 미들웨어가 is_active 를 본다. 예약 tick 과 웹훅 수신은 그 미들웨어를 지나지 않아, 여기서 묻지 않으면
 * 비활성화한 계정이 다음 예약 시각이나 외부 호출에 다시 실행된다(보안 점검 후속).
 *
 * @module data/account-active
 */
import { getPool } from './models/unified-database';

/** 없는 계정도 false. 조회가 실패하면 던진다 — 확인하지 못한 계정으로 실행을 시작하지 않는다 */
export async function isAccountActive(userId: string): Promise<boolean> {
    const { rows } = await getPool().query<{ is_active: boolean | null }>('SELECT is_active FROM users WHERE id = $1', [userId]);
    return rows[0]?.is_active === true;
}
