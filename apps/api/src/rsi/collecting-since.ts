/**
 * 신호를 모으기 시작한 때 — 그 앞에 끝난 일은 꺼져 있던 동안의 것이므로 켠 뒤에도 읽지 않는다. 사용자가 저마다 끈 것은 rsi_collection_prefs(254)가 따로 가린다.
 *
 * - 관리자 화면에서 켰으면 그 설정 행을 바꾼 때다. 서버를 다시 띄워도 이어진다.
 * - 환경변수로 켰으면 언제 켰는지 남지 않는다. 이 프로세스가 뜬 때로 본다 — 앞서도 켜져 있었는지 알 수 없으니 모으지 않는 쪽으로 틀린다.
 *   재시작 직전 1분쯤의 작업을 놓칠 수 있다.
 *
 * @module rsi/collecting-since
 */
import type { Pool } from 'pg';
import { SystemSettingsRepository } from '../data/repositories/system-settings-repo';

let bySelf: Date | null = null;
/** 이 프로세스가 꺼진 것을 본 적이 있다 — 다시 켜진 것을 처음 본 때부터 모은다 */
let sawOff = false;

/** 꺼져 있는 것을 보았다. 수집 회차가 부른다 */
export function noteCollectionOff(): void {
    bySelf = null;
    sawOff = true;
}

/** 켜져 있을 때만 부른다. DB 의 시계로 잰다 — 작업이 끝난 때도 DB 가 적는다 */
export async function collectingSince(pool: Pool): Promise<Date> {
    const setting = await new SystemSettingsRepository(pool).findByKey('RSI_ENABLED');
    if (setting?.value === 'true') return setting.updatedAt;
    if (!bySelf) {
        const { rows: [{ now }] } = await pool.query<{ now: Date }>('SELECT NOW() AS now');
        bySelf = new Date(now.getTime() - (sawOff ? 0 : process.uptime() * 1000));
    }
    return bySelf;
}
