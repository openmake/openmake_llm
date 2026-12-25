/**
 * RSI kill-switch — 켜지면 단계와 관계없이 모든 자기개선 주입을 멈춘다. 상태는 `system_settings` 의 RSI_KILL_SWITCH 행이다.
 *
 * - env 나 DB 중 **하나라도** 켜면 켜진 것이다. 다른 설정과 달리 DB 의 'false' 가 env 의 'true' 를 덮지 않는다.
 * - 상태를 확인할 수 없으면 켜진 것으로 본다. 부팅 때 설정 overlay 를 못 읽고 뜬 프로세스가 멈춰 둔 주입을 되살리지 않도록,
 *   overlay 가 아니라 DB 행을 직접 읽는다.
 *
 * @module rsi/kill-switch
 */
import { getConfig, readRawEnvValue } from '../config/env';
import { RSI_KILL_SWITCH_CACHE_MS, RSI_KILL_SWITCH_KEY } from '../config/rsi';
import { getPool } from '../data/models/unified-database';
import { SystemSettingsRepository } from '../data/repositories/system-settings-repo';
import { getSystemSettingsService } from '../services/system-settings-service';
import { AppError } from '../utils/error-handler';
import { createLogger } from '../utils/logger';
import type { EvidenceSurface } from './evidence-types';
import { isSurfaceOpen } from './surfaces';

const logger = createLogger('RsiKillSwitch');

export interface KillSwitchState {
    engaged: boolean;
    /** 무엇이 정한 상태인가 — unavailable 은 DB 를 읽지 못해 켜진 것으로 본 경우 */
    source: 'env' | 'db' | 'default' | 'unavailable';
    updatedAt: string | null;
}

let cached: { state: KillSwitchState; readAt: number } | null = null;
/** 캐시를 비운 횟수 — 비우기 전에 시작한 읽기가 옛 상태를 다시 채우지 않게 견준다 */
let generation = 0;

/** 캐시를 비운다 — 전환 직후와 시험에서 쓴다 */
export function clearKillSwitchCache(): void {
    cached = null;
    generation += 1;
}

const forcedByEnv = (): boolean => readRawEnvValue(RSI_KILL_SWITCH_KEY) === 'true';

async function loadState(): Promise<KillSwitchState> {
    if (forcedByEnv()) return { engaged: true, source: 'env', updatedAt: null };
    try {
        const row = await new SystemSettingsRepository(getPool()).findByKey(RSI_KILL_SWITCH_KEY);
        return row
            ? { engaged: row.value !== 'false', source: 'db', updatedAt: row.updatedAt.toISOString() }
            : { engaged: false, source: 'default', updatedAt: null };
    } catch (err) {
        // 프롬프트를 만들 때마다 부른다 — 장애가 이어지는 동안 같은 로그를 되풀이하지 않는다
        if (cached?.state.source !== 'unavailable') logger.error('kill-switch 상태를 읽지 못해 켜진 것으로 봅니다:', err);
        return { engaged: true, source: 'unavailable', updatedAt: null };
    }
}

/** 지금 상태 — 읽지 못했다는 판정까지 RSI_KILL_SWITCH_CACHE_MS 동안 그대로 쓴다. `.env` 와 DB 는 캐시가 지난 뒤에만 읽는다 */
export async function readKillSwitch(): Promise<KillSwitchState> {
    if (cached && Date.now() - cached.readAt < RSI_KILL_SWITCH_CACHE_MS) return cached.state;
    const startedAt = generation;
    const state = await loadState();
    if (startedAt === generation) cached = { state, readAt: Date.now() };
    return state;
}

/** 전환 — 이 프로세스에는 바로, 다른 프로세스에는 RSI_KILL_SWITCH_CACHE_MS 안에 적용된다 */
export async function setKillSwitch(engaged: boolean, updatedBy: string | null): Promise<KillSwitchState> {
    if (!engaged && forcedByEnv()) {
        throw new AppError(`${RSI_KILL_SWITCH_KEY} 가 환경변수로 켜져 있어 여기서 풀 수 없습니다`, 409, true, 'RSI_KILL_SWITCH_FORCED');
    }
    await getSystemSettingsService().update({ [RSI_KILL_SWITCH_KEY]: String(engaged) }, updatedBy);
    clearKillSwitchCache();
    return readKillSwitch();
}

/** 적용을 새로 시작하거나 넓히는 결정 앞에서 부른다 — 켜져 있으면 409. 멈춰 둔 사이에 쌓인 승인이 풀리는 순간 한꺼번에 적용되지 않게. 캐시를 쓰지 않는다 */
export async function assertKillSwitchReleased(): Promise<void> {
    clearKillSwitchCache();
    if ((await readKillSwitch()).engaged) {
        throw new AppError('RSI kill-switch 가 켜져 있어(또는 상태를 읽지 못해) 승인하거나 넓히거나 재개할 수 없습니다. 되돌리기·강등·물리기는 할 수 있습니다', 409, true, 'RSI_KILL_SWITCH_ENGAGED');
    }
}

/** 플래그 하나라도 꺼져 있어 지금은 지침이 실리지 않는가 — 카나리 감시도 돌지 않는다. 표면을 주면 그 표면이 닫혀 있는지도 본다 */
export function isInjectionOff(surface?: EvidenceSurface): boolean {
    const { enabled, injectionEnabled } = getConfig().rsi;
    return !enabled || !injectionEnabled || (surface !== undefined && !isSurfaceOpen(surface));
}

/** 승격된 지침을 주입해도 되는가 — 두 플래그가 모두 켜져 있고 kill-switch 가 꺼져 있을 때만. 표면을 주면 그 표면도 열려 있어야 한다. 플래그가 꺼져 있으면 DB 를 읽지 않는다 */
export async function isRsiInjectionAllowed(surface?: EvidenceSurface): Promise<boolean> {
    return !isInjectionOff(surface) && !(await readKillSwitch()).engaged;
}
