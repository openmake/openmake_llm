/**
 * 이어가기(후속 작업)와 공유 브라우저 — 앞 작업의 브라우저는 닫고, 로그인 상태와 확인되지 않은 쓰기만 넘긴다.
 *
 * 페이지는 넘기지 않는다. 미해결 쓰기를 넘기지 않으면 후속이 같은 제출을 묻지 않고 다시 보낼 수 있으므로, 승계를 확인하지
 * 못하면 후속을 시작하지 않는다(호출부가 체인을 멈춘다).
 *
 * @module services/task-sandbox/browser-continuation
 */
import { BROWSER_CALL, BROWSER_LIFECYCLE } from '../../config/agent-task-browser-web';
import { getTaskSandboxConfig, type TaskSandboxConfig } from '../../config/task-sandbox';
import { getPool } from '../../data/models/unified-database';
import { AgentTaskBrowserRepository } from '../../data/repositories/agent-task-browser-repository';
import { createLogger } from '../../utils/logger';
import { stopTaskBrowser } from './browser-lifecycle';
import { copyLoginState } from './browser-login-state';

const logger = createLogger('SharedBrowser');

export interface ContinuationPorts {
    repo: Pick<AgentTaskBrowserRepository, 'getSession' | 'settleLostCalls' | 'inheritContinuation' | 'moveUnresolvedCalls'>;
    cfg: TaskSandboxConfig;
    stop: (taskId: string) => Promise<boolean>;
    sleep: (ms: number) => Promise<void>;
}
const defaultPorts = (): ContinuationPorts => ({
    repo: new AgentTaskBrowserRepository(getPool()), cfg: getTaskSandboxConfig(),
    stop: (taskId) => stopTaskBrowser(taskId, { saveState: true }),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

/**
 * 사용자가 브라우저를 쥐고 있으면 돌려줄 때까지 이어가기를 미룬다 — 이어가면 조작하던 화면이 닫힌다.
 * 조작이 없으면 점검이 돌려주므로 보통 그 안에 끝난다. 조작 없이 상한이 지났거나(점검이 돌지 않는다) 중단됐으면 false.
 */
export async function waitForBrowserReturn(
    taskId: string, opts: { signal?: AbortSignal; onWait?: () => void } = {}, ports: ContinuationPorts = defaultPorts(),
): Promise<boolean> {
    let quietSince = Date.now();
    let lastInput: number | undefined;
    for (let waited = false; ; waited = true) {
        // 제어권을 읽지 못하면 다음 확인까지 쥐고 있는 것으로 본다
        const row = await ports.repo.getSession(taskId).catch(() => null);
        if (row !== null && (row?.control ?? 'agent') === 'agent') return true;
        const input = row?.last_user_at?.getTime();
        if (input !== undefined && input !== lastInput) { lastInput = input; quietSince = Date.now(); }
        if (opts.signal?.aborted || Date.now() - quietSince >= BROWSER_LIFECYCLE.HANDOFF_IDLE_MS + BROWSER_LIFECYCLE.CHECK_INTERVAL_MS * 2) return false;
        if (!waited) logger.info(`[${taskId}] 사용자가 브라우저를 쓰고 있어 이어가기를 미룹니다`);
        opts.onWait?.();
        await ports.sleep(BROWSER_CALL.POLL_MS);
    }
}

/**
 * 앞 작업의 브라우저를 닫고 후속 작업에 넘긴다. 다시 실행해도 같다. 넘기지 못하면 던진다.
 * 세션이 있는지와 넘길 것이 있는지는 따로 본다 — 앞 작업이 브라우저를 열지 않았어도(세션 없음) 그 앞에서 물려받은 로그인 상태와
 * 미해결 쓰기는 다시 넘긴다. A→B→C 에서 B 가 파일 일만 해도 C 가 A 의 미해결 쓰기를 확인하게 한다.
 */
export async function inheritBrowser(parentId: string, childId: string, ports: ContinuationPorts = defaultPorts()): Promise<void> {
    const { repo } = ports;
    if (await repo.getSession(parentId)) {
        if (!await ports.stop(parentId)) logger.warn(`[${parentId}] 앞 작업의 브라우저를 아직 내리지 못했습니다(주기 정리가 다시 시도)`);
        // 결과를 받을 길이 없어진 호출 — 미해결로 닫아야 아래에서 함께 넘어간다
        await repo.settleLostCalls(parentId);
    }
    if (!await repo.getSession(childId)) await copyLoginState(parentId, childId, ports.cfg);
    if (await repo.inheritContinuation(parentId, childId)) return;
    // 후속이 이미 브라우저를 쓰기 시작했다(다시 실행했거나 사용자가 먼저 넘겨받았다) — 그 세션은 두고 미해결 쓰기만 넘긴다
    if (!await repo.getSession(childId)) throw new Error('앞 작업의 브라우저 기록을 넘기지 못했습니다');
    await repo.moveUnresolvedCalls(parentId, childId);
}
