/**
 * 설치하다 메모리 상한에 걸려 죽은 서버 — 알아보기와, 끝나지 않은 설치 치우기.
 *
 * npx·uvx 서버는 처음 띄울 때와 새 판으로 올릴 때 컨테이너 안에서 패키지를 설치한다. 그때만 메모리를 많이 써서
 * (config/mcp-install-recovery 실측) 평소 상한으로는 몇 번을 띄워도 죽는 서버가 있다. 감독기는 그런 실패를 보면 상한을 올려
 * 한 번 띄워 설치를 마치고 닫은 뒤, 원래 상한으로 다시 띄운다(lifecycle-supervisor).
 *
 * 메모리에 걸렸는지는 docker 의 사건 기록으로 안다 — 컨테이너는 `--rm` 이라 끝나면 사라지고, SDK 는 종료 코드를 주지 않는다.
 * docker 는 최근 256건만 남긴다(운영에서 5분 남짓). 길어야 연결 제한(60초) 전에 시작한 것을 묻는다.
 *
 * @module mcp/install-recovery
 */
import { randomUUID } from 'crypto';
import { MCP_RUNNER_CACHE_REPAIR } from '../../config/mcp-runner-cache';
import { MCP_INSTALL_RECOVERY } from '../../config/mcp-install-recovery';
import { createLogger } from '../../utils/logger';
import { defaultDockerExec, runnerCacheContainerArgs, SANDBOX_NPM_CACHE_DIR } from './runner-cache-repair';
import { classifyConnectError } from './connect-error';
import type { ExternalMCPClient } from './external-client';
import type { ServerSpawnConfig } from './lifecycle-supervisor';
import { defaultSandboxConfig, MCP_SANDBOX_INSTALLING_LABEL, MCP_SANDBOX_PID_LABEL_KEY, sandboxStartLabel, type SandboxConfig } from './sandbox-docker';

const logger = createLogger('McpInstallRecovery');

/** 원래 상한으로 다시 띄우는 starting 행에 남기는 사유 — 크래시가 아니다. 시간 초과는 설치를 마쳤는지 모르므로 따로 적는다 */
export const MCP_INSTALL_FINISHED_NOTE = 'install finished with a higher memory limit';
export const MCP_INSTALL_TIMED_OUT_NOTE = 'timed out with a higher memory limit, retrying with the normal one';

/** 테스트 주입용 — 미지정 시 환경의 샌드박스 설정과 실제 docker */
interface InstallRecoveryDeps {
    config?: () => SandboxConfig;
    dockerExec?: typeof defaultDockerExec;
    sleep?: (ms: number) => Promise<void>;
}

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
const seconds = (ms: number): string => (ms / 1000).toFixed(3);

/**
 * PURE: 사건 기록(`<컨테이너> <사건> <종료 코드>` 줄들)에 메모리 부족이 있는가. docker 가 oom 기록을 가끔 빠뜨려(실측),
 * 아무도 죽이지 않았는데(kill 기록 없음) SIGKILL(137)로 끝난 것도 메모리 부족으로 본다.
 */
function showsOutOfMemory(events: string): boolean {
    const rows = events.split('\n').map((line) => line.trim().split(/\s+/));
    const killed = new Set(rows.filter(([, action]) => action === 'kill').map(([id]) => id));
    return rows.some(([id, action, exitCode]) => action === 'oom' || (action === 'die' && exitCode === '137' && !killed.has(id)));
}

/** `since` 에 띄운 이 시작의 컨테이너가 메모리 상한에 걸렸는가 — 같은 서버를 쓰는 다른 사용자의 것은 보지 않는다. throw 하지 않는다 — 알 수 없으면 아니라고 본다. */
export async function ranOutOfMemory(startId: string, since: number, deps: InstallRecoveryDeps = {}): Promise<boolean> {
    const cfg = (deps.config ?? defaultSandboxConfig)();
    if (!cfg.enabled || !cfg.dockerPath) return false;
    const margin = MCP_INSTALL_RECOVERY.CLOCK_MARGIN_MS;
    try {
        const events = await (deps.dockerExec ?? defaultDockerExec)(cfg.dockerPath, [
            'events', '--since', seconds(since - margin), '--until', seconds(Date.now() + margin),
            '--filter', 'event=oom', '--filter', 'event=die', '--filter', 'event=kill',
            '--filter', `label=${sandboxStartLabel(startId)}`,
            '--format', '{{.Actor.ID}} {{.Action}} {{.Actor.Attributes.exitCode}}',
        ], MCP_INSTALL_RECOVERY.DOCKER_TIMEOUT_MS);
        return showsOutOfMemory(events);
    } catch (e) {
        logger.warn(`메모리 부족 기록을 읽지 못했다 start=${startId}: ${text(e)}`);
        return false;
    }
}

/**
 * `$1`(npm 캐시의 `_npx`) 바로 아래에서 package.json 이 없는 폴더를 지운다 — npx 는 설치를 마칠 때 그 파일을 쓴다.
 * 그 폴더나 위의 폴더가 링크면(들어가 보니 다른 곳이면) 아무것도 지우지 않는다.
 */
export const UNFINISHED_NPX_CLEANUP_SCRIPT = 'cd -P -- "$1" 2>/dev/null && [ "$(pwd -P)" = "$1" ] || exit 0; for d in ./*; do [ -f "$d/package.json" ] || rm -rf -- "$d"; done';

/** 죽은 설치가 남긴 npx 폴더를 그 서버의 캐시 볼륨에서 치운다 — 남아 있으면 다음 설치가 깨진 캐시로 실패할 수 있다. */
export async function clearUnfinishedInstalls(serverId: string, deps: InstallRecoveryDeps = {}): Promise<void> {
    const cfg = (deps.config ?? defaultSandboxConfig)();
    if (!cfg.enabled || !cfg.dockerPath) return;
    const args = runnerCacheContainerArgs(serverId, cfg, 'sh', ['-c', UNFINISHED_NPX_CLEANUP_SCRIPT, 'sh', `${SANDBOX_NPM_CACHE_DIR}/_npx`]);
    await (deps.dockerExec ?? defaultDockerExec)(cfg.dockerPath, args, MCP_RUNNER_CACHE_REPAIR.TIMEOUT_MS);
}

/**
 * 이 프로세스가 띄운 것 가운데 `label` 이 붙은 컨테이너를 없애고, 없어진 것을 확인한다. 남아 있거나 확인하지 못하면 throw.
 * 연결을 닫는 것으로는 모자라다 — 입력이 닫혀도 끝나지 않는 서버는 docker 명령만 죽고 컨테이너가 남는다(sandbox-bootstrap 실사례).
 */
export async function removeContainers(label: string, deps: InstallRecoveryDeps = {}): Promise<void> {
    const cfg = (deps.config ?? defaultSandboxConfig)();
    const { dockerPath } = cfg;
    if (!cfg.enabled || !dockerPath) return;
    const docker = (args: string[]): Promise<string> => (deps.dockerExec ?? defaultDockerExec)(dockerPath, args, MCP_INSTALL_RECOVERY.DOCKER_TIMEOUT_MS);
    for (let attempt = 0; ; attempt++) {
        const left = (await docker([
            'ps', '-aq', '--filter', `label=${label}`, '--filter', `label=${MCP_SANDBOX_PID_LABEL_KEY}=${cfg.ownerPid}`,
        ])).split(/\s+/).filter(Boolean);
        if (left.length === 0) return;
        if (attempt >= MCP_INSTALL_RECOVERY.REMOVE_ATTEMPTS) throw new Error(`컨테이너가 사라지지 않는다: ${left.join(' ')}`);
        if (attempt > 0) await (deps.sleep ?? sleep)(MCP_INSTALL_RECOVERY.REMOVE_RETRY_MS);
        // `--rm` 이라 스스로 사라지는 중이면 실패한다 — 없어졌는지는 다음 바퀴가 본다
        await docker(['rm', '-f', ...left]).catch(() => undefined);
    }
}

const defaultSteps = { ranOutOfMemory, clearUnfinishedInstalls, removeContainers };
/** 테스트 주입용 */
export type InstallSteps = { [K in keyof typeof defaultSteps]: (...args: Parameters<(typeof defaultSteps)[K]>) => ReturnType<(typeof defaultSteps)[K]> };

type FailedStart = ServerSpawnConfig & { startId: string };

/** 시작 한 건의 진행 상태(lifecycle-supervisor) */
interface StartRun {
    stopped: boolean;
    client: ExternalMCPClient | null;
    /** 기다리기만 하는 중일 때 그만두게 한다 */
    cancelWait?: () => void;
}

/** 상한을 올려 한 번 띄워 설치를 마친다. 한 번에 한 서버씩 — 여럿이 함께 하면 Docker VM 의 메모리를 다 쓴다. */
export class InstallFinisher {
    private queue: Promise<unknown> = Promise.resolve();
    private readonly steps: InstallSteps;

    constructor(private readonly start: (config: ServerSpawnConfig) => ExternalMCPClient, steps: Partial<InstallSteps> = {}) {
        this.steps = { ...defaultSteps, ...steps };
    }

    ranOutOfMemory(startId: string, since: number): Promise<boolean> {
        return this.steps.ranOutOfMemory(startId, since);
    }

    /**
     * `config` 는 실패한 시작의 것. 원래 상한으로 다시 띄워 볼 만하면 기록할 사유, 아니면 null. 설치하려고 띄운 것은 이미 없앴다.
     * 차례를 기다리는 동안 멈추면 앞 설치가 끝나기를 기다리지 않고 바로 null 을 준다.
     */
    finish(config: FailedStart, run: StartRun, stopped: () => boolean): Promise<string | null> {
        const done = this.queue.then(() => {
            run.cancelWait = undefined;
            return stopped() ? null : this.install(config, run, stopped);
        });
        this.queue = done.catch(() => undefined);
        return Promise.race([done, new Promise<null>((resolve) => { run.cancelWait = () => resolve(null); })]);
    }

    private async install(config: FailedStart, run: StartRun, stopped: () => boolean): Promise<string | null> {
        const server = `u=${config.user_id} s=${config.id}`;
        logger.warn(`시작하다 메모리 상한에 걸렸다 ${server} — 상한을 올려 설치를 마친다`);
        // 앞 설치의 컨테이너가 남아 있으면 메모리를, 실패한 시작의 것이 남아 있으면 캐시 볼륨을 함께 쓴다 — 없애지 못하면 설치하지 않는다
        if (!await this.remove(MCP_SANDBOX_INSTALLING_LABEL, server) || !await this.remove(sandboxStartLabel(config.startId), server)) return null;
        await this.steps.clearUnfinishedInstalls(config.id).catch((e: unknown) => logger.warn(`끝나지 않은 설치를 치우지 못했다 ${server}: ${text(e)}`));
        if (stopped()) return null;
        const client = this.start({ ...config, startId: randomUUID(), installing: true });
        run.client = client;
        let note: string | null = null;
        try {
            await client.connect();
            note = MCP_INSTALL_FINISHED_NOTE;
            logger.info(`설치를 마쳤다 ${server} — 원래 상한으로 다시 띄운다(첫 실패는 크래시로 세지 않음)`);
        } catch (e) {
            // 시간 초과는 설치가 끝난 뒤 첫 준비가 느린 것일 수 있다 — 연결 제한 60초에 agentdb 는 설치 8초, 첫 응답까지 59초였다(실측)
            if (classifyConnectError(e).code === 'timeout') note = MCP_INSTALL_TIMED_OUT_NOTE;
            logger.warn(`상한을 올려도 시작하지 못했다 ${server}${note ? ' — 설치는 끝났을 수 있어 원래 상한으로 다시 띄워 본다' : ''}: ${text(e)}`);
        }
        await client.disconnect().catch((e: unknown) => logger.warn(`연결 닫기 실패 ${server}: ${text(e)}`));
        return await this.remove(MCP_SANDBOX_INSTALLING_LABEL, server) ? note : null;
    }

    private async remove(label: string, server: string): Promise<boolean> {
        try {
            await this.steps.removeContainers(label);
            return true;
        } catch (e) {
            logger.error(`남은 컨테이너를 없애지 못했다 ${server} ${label}: ${text(e)}`);
            return false;
        }
    }
}
