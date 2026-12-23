/**
 * 컨테이너 정리 스케줄 — 서버가 치우지 못하고 남은 컨테이너·작업 폴더를 부팅 때와 주기로 거둔다.
 *
 * @module schedulers/container-sweeps
 */
import { CLEANUP_INTERVALS } from '../config/timeouts';
import { createLogger } from '../utils/logger';

const logger = createLogger('Schedulers');

/** 부팅 정리를 돌리고 주기 타이머를 `track` 에 맡긴다. 어느 단계가 실패해도 던지지 않는다(부팅을 막지 않는다). */
export async function startContainerSweeps(track: (timer: NodeJS.Timeout) => void): Promise<void> {
    // 일회성 컨테이너(코드 실행·내보내기·스냅숏 복원) — 기한 라벨이 지난 것만. docker 응답을 기다리느라 부팅을 늦추지 않는다.
    try {
        const { sweepOneShotContainers } = await import('../services/one-shot-container');
        const { ONE_SHOT_CONTAINER } = await import('../config/one-shot-container');
        void sweepOneShotContainers();
        track(setInterval(() => { void sweepOneShotContainers(); }, ONE_SHOT_CONTAINER.SWEEP_INTERVAL_MS));
    } catch (err) {
        logger.warn('일회성 컨테이너 정리 시작 실패 (계속):', err);
    }

    // Task 샌드박스 정리 (플래그 ON 시) — 고아 컨테이너(부팅 1회) + stale workspace(부팅 + 6h 주기).
    try {
        const { getTaskSandboxConfig } = await import('../config/task-sandbox');
        if (getTaskSandboxConfig().enabled) {
            const { reapOrphanTaskSandboxes, reapStaleWorkspaces } = await import('../services/task-sandbox/sandbox');
            await reapOrphanTaskSandboxes();
            await reapStaleWorkspaces(Date.now());
            track(setInterval(() => { void reapStaleWorkspaces(Date.now()).catch(() => { /* noop */ }); }, CLEANUP_INTERVALS.MAINTENANCE_SWEEP_MS));
            // 공유 브라우저 — 끝난 작업의 컨테이너(부팅·10분)와 유휴·사라진 것(1분). 둘 다 던지지 않는다
            const { checkSharedBrowsers, reapOrphanBrowsers } = await import('../services/task-sandbox/browser-lifecycle');
            const { BROWSER_LIFECYCLE } = await import('../config/agent-task-browser-web');
            await reapOrphanBrowsers();
            track(setInterval(() => { void reapOrphanBrowsers(); }, BROWSER_LIFECYCLE.ORPHAN_SWEEP_INTERVAL_MS));
            track(setInterval(() => { void checkSharedBrowsers(); }, BROWSER_LIFECYCLE.CHECK_INTERVAL_MS));
            logger.debug('TaskSandbox 정리 스케줄 등록 완료');
        }
    } catch (err) {
        logger.warn('TaskSandbox 정리 실패(무시):', err);
    }
}
