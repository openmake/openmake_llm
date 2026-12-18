/**
 * 공유 샌드박스 브라우저 데몬의 docker 인자 조립과 응답 판정(PURE) — browser-daemon-client 가 쓴다.
 *
 * 컨테이너는 작업 폴더를 붙이지 않는다(로그인 상태·화면을 에이전트 셸이 볼 수 없게). 격리 플래그·망·프록시 환경변수는
 * 영속 샌드박스·일회성 러너와 같다. 명령 전송의 시간 초과는 실패가 아니라 "모름"이다 — 데몬이 받았을 수 있다.
 *
 * @module services/task-sandbox/browser-daemon-args
 */
import { createHash } from 'crypto';
import { BROWSER_DAEMON, browserDaemonEnvLabel } from '../../config/agent-task-browser-web';
import { BROWSER_SESSION, browserDestGuardEnv, type TaskSandboxConfig } from '../../config/task-sandbox';
import type { DaemonResult, BrowserActionResult } from '../../utils/browser-call-rules';
import type { ExecResult } from './executor';
import { egressProxyUrl } from './egress-proxy-url';
import { browserNetworkOf, EXEC_ID_ENV, isolationFlags, sanitizeId } from './sandbox-docker-cli';

/** 서버 소유 번호와 제어 세대 — 모든 명령에 싣는다 */
export interface BrowserDaemonFence {
    ownerGeneration: string;
    epoch: number;
}

export type BrowserDaemonCommand =
    | { op: 'init'; storageState?: unknown; url?: string }
    | { op: 'run'; callId: string; specHash: string; actions: readonly unknown[]; allowlist?: readonly string[]; timeoutMs?: number }
    | { op: 'result'; callId: string; waitMs?: number }
    | { op: 'ack' | 'cancel'; callId: string }
    | { op: 'pause'; waitMs?: number }
    | { op: 'reset'; storageState?: unknown }
    | { op: 'input'; input: Record<string, unknown>; budgetMs?: number }
    | { op: 'ping' | 'resume' | 'shot' | 'observe' | 'state' | 'close' };

/** 데몬 응답 — 모든 응답에 데몬의 instanceId·epoch 가 실린다 */
export interface BrowserDaemonReply {
    ok: boolean;
    error?: string;
    instanceId: string;
    epoch: number;
    ownerGeneration: string;
    [key: string]: unknown;
}

export type BrowserDaemonOutcome =
    | { kind: 'reply'; reply: BrowserDaemonReply }
    /** 데몬이 받았는지 모른다 — 같은 id 로 다시 조회한다 */
    | { kind: 'unknown'; reason: 'timeout' | 'transport' | 'bad_reply' }
    /** 데몬이 없다(받지 않았음이 확실) */
    | { kind: 'unavailable'; reason: 'no_container' | 'not_listening' };

/** curl 종료 코드 — 연결 거부(듣는 프로세스 없음), 시간 초과 */
const CURL_CONNECT_REFUSED = 7;
const CURL_TIMEOUT = 28;
/** docker 가 컨테이너를 찾지 못했거나 멈춘 상태라 exec 를 시작하지 못함 */
const NO_CONTAINER = /No such container|is not running/i;

export function browserDaemonContainerName(taskId: string): string {
    return `${BROWSER_DAEMON.CONTAINER_PREFIX}${sanitizeId(taskId)}`;
}

/**
 * PURE: 데몬이 시작 때 받는 외부 연결 설정(망·프록시 주소·검사 프록시 설정)의 지문.
 * 프록시 주소는 env(컨테이너 이름·포트)로 정해져 서버를 다시 띄우며 바뀔 수 있다 — 바뀌면 옛 주소를 쥔 데몬의 연결이 모두 실패한다.
 */
export function browserDaemonEgressLabel(cfg: TaskSandboxConfig): string {
    const proxy = cfg.egressProxyEnabled ? egressProxyUrl(cfg) : '';
    const parts = [browserNetworkOf(cfg, proxy || undefined), proxy, ...(proxy ? [] : browserDestGuardEnv())];
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

/** 컨테이너 라벨(키, 값) — 정리 점검이 설치 환경·작업·규약 버전으로 대조한다 */
export function browserDaemonLabels(taskId: string, cfg: TaskSandboxConfig): Array<[string, string]> {
    return [
        [BROWSER_DAEMON.LABEL.ROLE, BROWSER_DAEMON.ROLE],
        [BROWSER_DAEMON.LABEL.TASK, taskId],
        [BROWSER_DAEMON.LABEL.ENV, browserDaemonEnvLabel(cfg.workspaceRoot)],
        [BROWSER_DAEMON.LABEL.PROTOCOL, String(BROWSER_DAEMON.PROTOCOL)],
        [BROWSER_DAEMON.LABEL.EGRESS, browserDaemonEgressLabel(cfg)],
    ];
}

/**
 * PURE: 데몬 컨테이너 `docker run -d --rm` 인자 (유닛테스트 대상). 작업 폴더 마운트는 없다.
 * 프록시가 없는 배포에서는 데몬이 컨테이너 안 검사 프록시를 띄울 때 쓰는 설정(일회성 러너와 같은 값)을 넘긴다.
 */
export function buildBrowserDaemonRunArgs(
    taskId: string,
    cfg: TaskSandboxConfig,
    opts: { proxyUrl?: string; guardEnv?: readonly string[] } = {},
): string[] {
    const a: string[] = ['run', '-d', '--rm', '--init', '--name', browserDaemonContainerName(taskId)];
    for (const [key, value] of browserDaemonLabels(taskId, cfg)) a.push('--label', `${key}=${value}`);
    a.push('--network', browserNetworkOf(cfg, opts.proxyUrl));
    a.push(...isolationFlags(cfg, { memory: cfg.browserMemory }));
    a.push('-w', '/tmp');
    a.push('-e', `OMK_DAEMON_PORT=${BROWSER_DAEMON.PORT}`);
    a.push('-e', `OMK_DAEMON_IDLE_EXIT_MS=${BROWSER_DAEMON.IDLE_EXIT_MS}`);
    a.push('-e', `OMK_INPUT_TIMEOUT_MS=${BROWSER_DAEMON.INPUT_TIMEOUT_MS}`);
    a.push('-e', `OMK_VIEW_W=${BROWSER_SESSION.VIEWPORT.width}`, '-e', `OMK_VIEW_H=${BROWSER_SESSION.VIEWPORT.height}`);
    a.push('-e', `OMK_JPEG_QUALITY=${BROWSER_SESSION.JPEG_QUALITY}`);
    a.push('-e', `OMK_SCREENSHOT_BUDGET_CHARS=${BROWSER_DAEMON.SCREENSHOT_BUDGET_CHARS}`);
    if (opts.proxyUrl) a.push('-e', `BROWSER_PROXY=${opts.proxyUrl}`);
    else for (const kv of opts.guardEnv ?? browserDestGuardEnv()) a.push('-e', kv);
    a.push(cfg.image, 'node', BROWSER_DAEMON.SCRIPT_PATH);
    return a;
}

/** PURE: 명령 하나를 보내는 `docker exec` 인자. 본문(JSON)은 stdin 으로 넘긴다 — 명령줄·로그에 남지 않는다. */
export function buildBrowserDaemonExecArgs(containerName: string): string[] {
    // curl 이 먼저 끝나야(종료 코드 28) 시간 초과를 구분할 수 있다 — CLI 상한보다 2초 짧게
    const maxTimeSec = Math.max(1, Math.floor(BROWSER_DAEMON.COMMAND_TIMEOUT_MS / 1000) - 2);
    return [
        'exec', '-i', containerName, 'curl', '-sS', '--noproxy', '*', '--max-time', String(maxTimeSec),
        '-H', 'content-type: application/json', '--data-binary', '@-',
        `http://127.0.0.1:${BROWSER_DAEMON.PORT}/cmd`,
    ];
}

/**
 * PURE: 화면 흐름을 여는 `docker exec … curl -N` 인자 — 응답을 버퍼링하지 않고 줄 단위로 흘려받는다.
 * execId 꼬리표(EXEC_ID_ENV)로 CLI 를 죽인 뒤 컨테이너 안에 남는 curl 을 찾아 정리하고, maxTimeSec 가 마지막 안전장치다.
 */
export function buildBrowserStreamExecArgs(containerName: string, execId: string, maxTimeSec: number): string[] {
    return [
        'exec', '-i', '-e', `${EXEC_ID_ENV}=${execId}`, containerName, 'curl', '-sS', '-N', '--noproxy', '*',
        '--max-time', String(Math.max(1, Math.floor(maxTimeSec))),
        '-H', 'content-type: application/json', '--data-binary', '@-',
        `http://127.0.0.1:${BROWSER_DAEMON.PORT}/stream`,
    ];
}

/** PURE: 화면 흐름 본문 — 상태를 바꾸지 않으므로 규약 버전만 싣는다 */
export function buildBrowserStreamBody(): string {
    return JSON.stringify({ protocol: BROWSER_DAEMON.PROTOCOL });
}

/** PURE: 명령 본문 — 규약 버전·소유 번호·세대를 늘 싣는다 */
export function buildBrowserDaemonBody(fence: BrowserDaemonFence, command: BrowserDaemonCommand): string {
    return JSON.stringify({
        protocol: BROWSER_DAEMON.PROTOCOL, ownerGeneration: fence.ownerGeneration, epoch: fence.epoch, ...command,
    });
}

function isReply(value: unknown): value is BrowserDaemonReply {
    if (!value || typeof value !== 'object') return false;
    const r = value as Record<string, unknown>;
    return typeof r.ok === 'boolean' && typeof r.instanceId === 'string' && typeof r.epoch === 'number';
}

/** PURE: `docker exec … curl` 결과를 응답·모름·없음으로 가른다 */
export function classifyDaemonExec(r: ExecResult): BrowserDaemonOutcome {
    if (r.timedOut) return { kind: 'unknown', reason: 'timeout' };
    if (r.exitCode === 0) {
        if (r.truncated) return { kind: 'unknown', reason: 'bad_reply' };
        try {
            const parsed: unknown = JSON.parse(r.stdout);
            return isReply(parsed) ? { kind: 'reply', reply: parsed } : { kind: 'unknown', reason: 'bad_reply' };
        } catch {
            return { kind: 'unknown', reason: 'bad_reply' };
        }
    }
    if (NO_CONTAINER.test(r.stderr)) return { kind: 'unavailable', reason: 'no_container' };
    if (r.exitCode === CURL_CONNECT_REFUSED) return { kind: 'unavailable', reason: 'not_listening' };
    if (r.exitCode === CURL_TIMEOUT) return { kind: 'unknown', reason: 'timeout' };
    return { kind: 'unknown', reason: 'transport' };
}

/**
 * PURE: run 의 응답이 "이 호출은 접수된 적이 없다"를 뜻하는가 — 그러면 결과를 조회하지 않고 미실행으로 닫는다.
 * instance 가 다르면 앞선 데몬이 받았을 수 있어 조회로 정한다. 다시 보낸 run 의 closing 도 같다 — 늦게 닿은 첫 run 이
 * 이미 접수됐을 수 있고, 닫히는 데몬은 중복인지 확인하기 전에 거절한다.
 */
export function runNeverAccepted(outcome: BrowserDaemonOutcome, instanceId: string, resend: boolean): boolean {
    if (outcome.kind !== 'reply' || outcome.reply.ok || outcome.reply.instanceId !== instanceId) return false;
    const error = outcome.reply.error;
    return error === 'not_initialized' || error === 'bad_request' || (error === 'closing' && !resend);
}

/**
 * PURE: result 명령의 결과를 실행 판정(decideBrowserResult)의 입력으로 바꾼다.
 * 모름·그 밖의 거절은 다시 조회(timeout), 데몬 없음은 unavailable. 결과 없이 끝난 표시(ack 뒤·재설정·보관 상한)는
 * 결과가 사라진 것이므로 데몬 손실과 같이 다룬다 — 같은 id 로 다시 보내도 데몬이 실행하지 않아 조회가 끝나지 않는다.
 * 실행 도중 데몬 오류(aborted)도 어디까지 했는지 모르므로 같다 — 빈 results 를 "아무 일도 없었음"으로 읽지 않는다.
 */
export function toDaemonResult(outcome: BrowserDaemonOutcome): DaemonResult {
    if (outcome.kind === 'unavailable') return { state: 'unavailable' };
    if (outcome.kind === 'unknown') return { state: 'timeout' };
    const r = outcome.reply;
    if (!r.ok) return r.error === 'stale_owner' || r.error === 'stale_epoch' ? { state: r.error } : { state: 'timeout' };
    const at = { instanceId: r.instanceId, epoch: r.epoch };
    if (r.state === 'running' || r.state === 'missing') return { state: r.state, ...at };
    const result = r.result as { results?: unknown; aborted?: unknown } | undefined;
    if (r.state === 'done' && result?.aborted !== true && Array.isArray(result?.results)) {
        return { state: 'done', ...at, results: result.results as BrowserActionResult[] };
    }
    if (r.state === 'done') return { state: 'unavailable' };
    return { state: 'timeout' };
}
