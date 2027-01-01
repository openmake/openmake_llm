/**
 * 관리자 설정 따라가기 — API 프로세스가 여럿이면 다른 프로세스가 바꾼 값을 이 주기로 확인한다(schedulers/index.ts).
 * 저장한 프로세스에는 바로, 다른 프로세스에는 10초 안에 반영된다. 그 사이 다른 프로세스는 앞의 값으로 판정한다.
 * 사용자별 한도는 여기서 따라가지 않는다 — 캐시(services/cost/quota-overrides)가 풀리는 60초 안에 반영된다.
 * 저장소의 판만 견주므로 바뀌지 않았으면 설정을 다시 읽지 않는다.
 *
 * @module schedulers/settings-follow
 */
import { CLEANUP_INTERVALS } from '../config/timeouts';
import { getSystemSettingsService } from '../services/system-settings-service';
import { createLogger } from '../utils/logger';
import { singleFlight } from './single-flight';

const logger = createLogger('SettingsFollow');

export function startSettingsFollow(track: (timer: NodeJS.Timeout) => void, signal: AbortSignal): void {
    track(setInterval(singleFlight(() => getSystemSettingsService().followOthers(), signal,
        (e: unknown) => logger.warn('관리자 설정 확인 실패 (다음 주기 재시도):', e)), CLEANUP_INTERVALS.SETTINGS_FOLLOW_MS));
}
