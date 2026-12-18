/**
 * 공유 샌드박스 브라우저 데몬 클라이언트 — 컨테이너 확인·시작·명령 전송·종료.
 *
 * 컨테이너 존재 여부는 DB 가 아니라 docker 가 기준이다. 명령은 `docker exec -i … curl` 의 stdin 으로만 보내고,
 * 본문(액션·입력값·로그인 상태)은 로그에 남기지 않는다. 시간 초과는 "모름"으로 돌려준다(browser-daemon-args).
 * 실행 흐름(호출 기록·인계)과의 연결은 이 모듈 밖에서 한다.
 *
 * @module services/task-sandbox/browser-daemon-client
 */
import { BROWSER_DAEMON, browserDaemonEnvLabel } from '../../config/agent-task-browser-web';
import { getTaskSandboxConfig, type TaskSandboxConfig } from '../../config/task-sandbox';
import { createLogger } from '../../utils/logger';
import type { ExecResult } from './executor';
import { runProcess } from './sandbox-docker-cli';
import {
    browserDaemonContainerName, browserDaemonEgressLabel, buildBrowserDaemonBody, buildBrowserDaemonExecArgs, buildBrowserDaemonRunArgs,
    classifyDaemonExec, type BrowserDaemonCommand, type BrowserDaemonFence, type BrowserDaemonOutcome,
} from './browser-daemon-args';

export * from './browser-daemon-args';

const logger = createLogger('BrowserDaemon');

const DOCKER_SHORT_TIMEOUT_MS = 10_000;
const READY_POLL_MS = 300;
const INSPECT_OUTPUT_CAP = 16 * 1024;
const LEGACY_MOUNT = '/workspace';

type Run = (dockerPath: string, args: string[], opts: Parameters<typeof runProcess>[2]) => Promise<ExecResult>;
export interface BrowserDaemonDeps {
    run?: Run;
    /** egress 프록시 주소(켜져 있을 때만). 기본은 egress-proxy 의 ensureEgressProxy */
    proxyUrl?: (cfg: TaskSandboxConfig) => Promise<string | undefined>;
    sleep?: (ms: number) => Promise<void>;
}

export type BrowserDaemonContainer =
    | { state: 'missing' }
    | {
        state: 'present';
        running: boolean;
        /** 작업 폴더를 붙인 옛 세션 컨테이너이거나 규약 버전이 다르다 — 다시 쓰지 않는다 */
        legacy: boolean;
        /** 시작 뒤 외부 연결 설정(프록시 주소·망)이 바뀌었다 — 옛 주소로는 모든 연결이 실패하므로 다시 쓰지 않는다 */
        egressChanged: boolean;
        /** 다른 설치(omk.env)의 컨테이너 — 건드리지 않는다 */
        foreign: boolean;
    };

export class BrowserDaemonError extends Error {
    constructor(message: string, readonly code: 'start_failed' | 'not_ready' | 'foreign' | 'rejected' | 'unknown') {
        super(message);
        this.name = 'BrowserDaemonError';
    }
}

const defaultProxyUrl = async (cfg: TaskSandboxConfig): Promise<string | undefined> => {
    if (!cfg.egressProxyEnabled) return undefined;
    const { ensureEgressProxy } = await import('./egress-proxy');
    return ensureEgressProxy(cfg);
};

/** 명령 하나를 보내고 응답·모름·없음을 돌려준다. 던지지 않는다. */
export async function sendBrowserDaemonCommand(
    taskId: string,
    fence: BrowserDaemonFence,
    command: BrowserDaemonCommand,
    cfg: TaskSandboxConfig = getTaskSandboxConfig(),
    deps: BrowserDaemonDeps = {},
): Promise<BrowserDaemonOutcome> {
    const run = deps.run ?? runProcess;
    const r = await run(cfg.dockerPath, buildBrowserDaemonExecArgs(browserDaemonContainerName(taskId)), {
        timeoutMs: BROWSER_DAEMON.COMMAND_TIMEOUT_MS, outputCap: BROWSER_DAEMON.OUTPUT_CAP,
        input: buildBrowserDaemonBody(fence, command),
    });
    const outcome = classifyDaemonExec(r);
    // 명령 이름과 판정만 남긴다(본문·응답·stderr 는 남기지 않는다)
    if (outcome.kind !== 'reply') logger.warn(`[${taskId}] 브라우저 데몬 ${command.op}: ${outcome.kind}(${outcome.reason})`);
    else if (!outcome.reply.ok) logger.info(`[${taskId}] 브라우저 데몬 ${command.op} 거절: ${String(outcome.reply.error).slice(0, 40)}`);
    return outcome;
}

/** 이 작업의 브라우저 컨테이너 상태 — 라벨·마운트로 옛 세션 컨테이너와 다른 설치의 것을 가린다 */
export async function inspectBrowserDaemon(
    taskId: string, cfg: TaskSandboxConfig = getTaskSandboxConfig(), deps: BrowserDaemonDeps = {},
): Promise<BrowserDaemonContainer> {
    const run = deps.run ?? runProcess;
    const r = await run(cfg.dockerPath, [
        'inspect', '-f', '{{json .Config.Labels}}\t{{.State.Running}}\t{{range .Mounts}}{{.Destination}} {{end}}',
        browserDaemonContainerName(taskId),
    ], { timeoutMs: DOCKER_SHORT_TIMEOUT_MS, outputCap: INSPECT_OUTPUT_CAP });
    if (r.exitCode !== 0) {
        if (/No such (object|container)/i.test(r.stderr)) return { state: 'missing' };
        throw new BrowserDaemonError('브라우저 컨테이너를 확인하지 못했습니다', 'unknown');
    }
    const [labelsJson, running, mounts = ''] = r.stdout.trim().split('\t');
    let labels: Record<string, string> = {};
    try { labels = (JSON.parse(labelsJson) as Record<string, string> | null) ?? {}; } catch { labels = {}; }
    const env = labels[BROWSER_DAEMON.LABEL.ENV];
    return {
        state: 'present',
        running: running === 'true',
        legacy: labels[BROWSER_DAEMON.LABEL.PROTOCOL] !== String(BROWSER_DAEMON.PROTOCOL)
            || mounts.split(' ').includes(LEGACY_MOUNT),
        egressChanged: labels[BROWSER_DAEMON.LABEL.EGRESS] !== browserDaemonEgressLabel(cfg),
        foreign: env !== undefined && env !== browserDaemonEnvLabel(cfg.workspaceRoot),
    };
}

async function removeContainer(taskId: string, cfg: TaskSandboxConfig, run: Run): Promise<void> {
    await run(cfg.dockerPath, ['rm', '-f', browserDaemonContainerName(taskId)], { timeoutMs: DOCKER_SHORT_TIMEOUT_MS, outputCap: 4096 });
}

/** 데몬이 알려 준 자기 상태 — epoch 는 init 전이면 0. initialized·paused 로 앞선 init·resume 이 닿았는지 안다 */
export interface BrowserDaemonIdentity { instanceId: string; epoch: number; initialized: boolean; paused: boolean }

function identity(outcome: BrowserDaemonOutcome): BrowserDaemonIdentity | 'rejected' | null {
    if (outcome.kind !== 'reply') return null;
    const { ok, instanceId, epoch, initialized, paused } = outcome.reply;
    return ok ? { instanceId, epoch, initialized: initialized === true, paused: paused === true } : 'rejected';
}

/** 데몬은 살았는데 브라우저 프로세스만 죽었다 — 모든 액션이 실패하므로 컨테이너째 다시 띄운다 */
const browserDead = (outcome: BrowserDaemonOutcome): boolean => outcome.kind === 'reply' && outcome.reply.browserAlive === false;

/** docker 가 같은 이름이 이미 있어 만들지 못했다 — 그 컨테이너는 이 호출의 것이 아니다 */
const NAME_IN_USE = /is already in use by container/i;

const lines = new Map<string, Promise<void>>();
/**
 * 한 작업의 컨테이너 띄우기·내리기를 한 줄로 세운다 — 에이전트의 첫 실행과 넘겨받기가 겹치면 뒤쪽이 아직 준비 중인 앞쪽
 * 컨테이너를 응답 없음으로 보고 지운다. 이 서버 안에서만 순서를 지키고, 다른 서버와는 이름 충돌로 가린다.
 */
function inLine<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
    const result = (lines.get(taskId) ?? Promise.resolve()).then(fn);
    const done = result.then(() => undefined, () => undefined);
    lines.set(taskId, done);
    void done.then(() => { if (lines.get(taskId) === done) lines.delete(taskId); });
    return result;
}

/**
 * 이 작업의 데몬이 떠 있게 한다. 이미 떠 있는 같은 규약의 데몬은 그대로 쓰고(started:false), 옛 세션 컨테이너·멈춘 것은
 * 지우고 새로 띄운다. 다른 설치의 컨테이너는 건드리지 않고 던진다. 떠 있는 데몬이 응답을 "모름"으로 주면 지우지 않고 던진다
 * — 지우면 받아 둔 결과가 사라진다.
 */
export function ensureBrowserDaemon(
    taskId: string,
    fence: BrowserDaemonFence,
    cfg: TaskSandboxConfig = getTaskSandboxConfig(),
    deps: BrowserDaemonDeps = {},
): Promise<BrowserDaemonIdentity & { started: boolean }> {
    return inLine(taskId, () => ensureInLine(taskId, fence, cfg, deps));
}

async function ensureInLine(
    taskId: string, fence: BrowserDaemonFence, cfg: TaskSandboxConfig, deps: BrowserDaemonDeps,
): Promise<BrowserDaemonIdentity & { started: boolean }> {
    const run = deps.run ?? runProcess;
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const ping = () => sendBrowserDaemonCommand(taskId, fence, { op: 'ping' }, cfg, deps);
    /** 듣기 시작할 때까지 ping — 응답을 받았거나(모름 포함), 컨테이너가 사라졌거나, 상한이 지나면 마지막 결과 */
    const pingUntilListening = async (stopOnUnknown: boolean): Promise<BrowserDaemonOutcome> => {
        const deadline = Date.now() + BROWSER_DAEMON.READY_TIMEOUT_MS;
        for (;;) {
            const outcome = await ping();
            if (outcome.kind === 'reply' || (outcome.kind === 'unknown' && stopOnUnknown)) return outcome;
            // 데몬이 바로 끝났으면(--rm 으로 컨테이너도 사라진다) 끝까지 기다리지 않는다
            if (outcome.kind === 'unavailable' && outcome.reason === 'no_container') return outcome;
            if (Date.now() >= deadline) return outcome;
            await sleep(READY_POLL_MS);
        }
    };
    const found = await inspectBrowserDaemon(taskId, cfg, deps);
    if (found.state === 'present') {
        if (found.foreign) throw new BrowserDaemonError('다른 설치의 브라우저 컨테이너가 같은 이름으로 있습니다', 'foreign');
        if (found.running && !found.legacy && !found.egressChanged) {
            // 다른 서버가 막 띄워 아직 듣지 않는 컨테이너일 수 있다 — 지우기 전에 준비되기를 기다린다
            const outcome = await pingUntilListening(true);
            const id = identity(outcome);
            if (id === 'rejected') throw new BrowserDaemonError('브라우저 데몬이 명령을 거절했습니다', 'rejected');
            if (id && !browserDead(outcome)) return { ...id, started: false };
            if (outcome.kind === 'unknown') throw new BrowserDaemonError('브라우저 데몬의 응답을 알 수 없습니다', 'unknown');
            if (id) logger.warn(`[${taskId}] 브라우저 프로세스가 죽어 데몬을 다시 띄웁니다`);
        } else if (found.running && found.egressChanged && !found.legacy) {
            logger.warn(`[${taskId}] 외부 연결 설정이 바뀌어 브라우저 데몬을 다시 띄웁니다`);
        }
        await removeContainer(taskId, cfg, run);
    }
    const proxyUrl = await (deps.proxyUrl ?? defaultProxyUrl)(cfg);
    const started = await run(cfg.dockerPath, buildBrowserDaemonRunArgs(taskId, cfg, { proxyUrl }),
        { timeoutMs: BROWSER_DAEMON.READY_TIMEOUT_MS, outputCap: 8192 });
    // 다른 서버가 먼저 띄웠다 — 지우지 않고 그 데몬이 준비되기를 기다려 함께 쓴다
    const othersContainer = started.exitCode !== 0 && NAME_IN_USE.test(started.stderr);
    if (started.exitCode !== 0 && !othersContainer) {
        await removeContainer(taskId, cfg, run);
        throw new BrowserDaemonError(`브라우저 데몬 시작 실패: ${(started.stderr || started.stdout).trim().slice(0, 300)}`, 'start_failed');
    }
    if (othersContainer) {
        // 먼저 띄운 쪽이 같은 설치·규약·외부 연결 설정일 때만 함께 쓴다 — 이름에는 설치가 들어 있지 않다
        const theirs = await inspectBrowserDaemon(taskId, cfg, deps);
        if (theirs.state === 'present' && theirs.foreign) {
            throw new BrowserDaemonError('다른 설치의 브라우저 컨테이너가 같은 이름으로 있습니다', 'foreign');
        }
        if (theirs.state === 'present' && (theirs.legacy || theirs.egressChanged)) {
            throw new BrowserDaemonError('다른 설정으로 먼저 띄운 브라우저 컨테이너가 있습니다 — 잠시 뒤 다시 시도합니다', 'not_ready');
        }
    }
    const id = identity(await pingUntilListening(false));
    if (id === 'rejected') throw new BrowserDaemonError('브라우저 데몬이 명령을 거절했습니다', 'rejected');
    if (id) {
        if (!othersContainer) logger.info(`[${taskId}] 브라우저 데몬 시작 (${browserDaemonContainerName(taskId)})`);
        return { ...id, started: !othersContainer };
    }
    if (!othersContainer) await removeContainer(taskId, cfg, run);
    throw new BrowserDaemonError('브라우저 데몬이 준비되지 않았습니다', 'not_ready');
}

/**
 * 데몬 컨테이너를 강제로 내리고 사라졌는지 확인한다. 로그인 상태가 필요하면 호출 전에 `state` 로 받아 둔다.
 * 다른 설치의 컨테이너는 건드리지 않는다. 사라졌으면 true. 띄우는 중이면 끝난 뒤에 내린다.
 * before — 차례가 온 뒤 내리기 직전의 확인. false 면 내리지 않는다(그 사이 다시 쓰기 시작한 브라우저를 지우지 않게).
 */
export function stopBrowserDaemon(
    taskId: string, cfg: TaskSandboxConfig = getTaskSandboxConfig(), deps: BrowserDaemonDeps = {},
    before?: (found: BrowserDaemonContainer) => Promise<boolean>,
): Promise<boolean> {
    return inLine(taskId, async () => {
        const run = deps.run ?? runProcess;
        const found = await inspectBrowserDaemon(taskId, cfg, deps);
        if (before && !await before(found)) return false;
        if (found.state === 'missing') return true;
        if (found.foreign) return false;
        await removeContainer(taskId, cfg, run);
        return (await inspectBrowserDaemon(taskId, cfg, deps)).state === 'missing';
    });
}

/** 이 설치(omk.env)의 브라우저 컨테이너 — 라벨이 없거나 다른 것은 나오지 않는다. docker 를 읽지 못하면 null */
export async function listBrowserDaemons(
    cfg: TaskSandboxConfig = getTaskSandboxConfig(), deps: BrowserDaemonDeps = {},
): Promise<Map<string, { running: boolean }> | null> {
    const { LABEL, ROLE } = BROWSER_DAEMON;
    const r = await (deps.run ?? runProcess)(cfg.dockerPath, [
        'ps', '-a', '--filter', `label=${LABEL.ROLE}=${ROLE}`, '--filter', `label=${LABEL.ENV}=${browserDaemonEnvLabel(cfg.workspaceRoot)}`,
        '--format', `{{.Label "${LABEL.TASK}"}}\t{{.State}}`,
    ], { timeoutMs: DOCKER_SHORT_TIMEOUT_MS, outputCap: 1024 * 1024 });
    if (r.exitCode !== 0 || r.truncated) return null;
    const found = new Map<string, { running: boolean }>();
    for (const line of r.stdout.split('\n')) {
        const [taskId, state] = line.trim().split('\t');
        if (taskId) found.set(taskId, { running: state === 'running' });
    }
    return found;
}
