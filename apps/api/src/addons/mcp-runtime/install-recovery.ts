/**
 * 설치하다 메모리 상한에 걸려 죽은 npx 서버 — 알아보기와, 끊긴 설치 치우기.
 *
 * npx 서버는 처음 띄울 때와 새 판으로 올릴 때 컨테이너 안에서 패키지를 설치한다. 그때만 메모리를 많이 써서
 * (config/mcp-install-recovery 실측) 평소 상한으로는 몇 번을 띄워도 죽는 서버가 있다. 감독기는 그런 실패를 보면 상한을 올려
 * 한 번 띄워 설치를 마치고 닫은 뒤, 원래 상한으로 다시 띄운다(lifecycle-supervisor).
 *
 * 둘 다 맞을 때만 한다 — 확실하지 않으면 손대지 않고 실패로 남긴다.
 *   1. 이번 시작의 컨테이너가 메모리에 걸렸다. docker 의 사건 기록으로 안다 — 컨테이너는 `--rm` 이라 끝나면 사라지고, SDK 는 종료
 *      코드를 주지 않는다. docker 는 최근 256건만 남긴다(운영에서 5분 남짓). 길어야 연결 제한(60초) 전에 시작한 것을 묻는다.
 *   2. 설치하던 중이었다. 그 서버의 npx 설치 폴더에 npx 의 잠금이 남아 있다(NPX_INSTALL_LOCK). 다 설치한 서버가 돌다 죽은 것은 아니다.
 *
 * @module mcp/install-recovery
 */
import { createHash, randomUUID } from 'crypto';
import { MCP_INSTALL_RECOVERY, NPX_INSTALL_LOCK, NPX_REGISTRY_SPEC_RE } from '../../config/mcp-install-recovery';
import { createLogger } from '../../utils/logger';
import { defaultDockerExec, ENTER_NPX_DIR, removeContainers, runInRunnerCache, type RunnerCacheRepairDeps } from './runner-cache-repair';
import { classifyConnectError } from './connect-error';
import type { ExternalMCPClient } from './external-client';
import type { ServerSpawnConfig } from './lifecycle-supervisor';
import { sandboxResourceLimits } from './sandbox-browser';
import { defaultSandboxConfig, MCP_SANDBOX_INSTALLING_LABEL, sandboxCacheVolumeName, sandboxStartLabel } from './sandbox-docker';
import { splitNpxArgs } from './sandbox-playwright';

const logger = createLogger('McpInstallRecovery');

/** 원래 상한으로 다시 띄우는 starting 행에 남기는 사유 — 크래시가 아니다. 시간 초과는 설치를 마쳤는지 모르므로 따로 적는다 */
export const MCP_INSTALL_FINISHED_NOTE = 'install finished with a higher memory limit';
export const MCP_INSTALL_TIMED_OUT_NOTE = 'timed out with a higher memory limit, retrying with the normal one';

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const seconds = (ms: number): string => (ms / 1000).toFixed(3);

/**
 * PURE: 사건 기록(`<컨테이너> <사건> <종료 코드>` 줄들)에 메모리 부족이 있는가. docker 가 oom 기록을 가끔 빠뜨려(실측),
 * 아무도 죽이지 않았는데(kill 기록 없음) SIGKILL(137)로 끝난 것도 메모리 부족일 수 있다고 본다 — 설치하던 중이었을 때만 쓴다.
 */
function showsOutOfMemory(events: string): boolean {
    const rows = events.split('\n').map((line) => line.trim().split(/\s+/));
    const killed = new Set(rows.filter(([, action]) => action === 'kill').map(([id]) => id));
    return rows.some(([id, action, exitCode]) => action === 'oom' || (action === 'die' && exitCode === '137' && !killed.has(id)));
}

/** `since` 에 띄운 이 시작의 컨테이너가 메모리 상한에 걸렸는가 — 같은 서버를 쓰는 다른 사용자의 것은 보지 않는다. throw 하지 않는다 — 알 수 없으면 아니라고 본다. */
export async function ranOutOfMemory(startId: string, since: number, deps: RunnerCacheRepairDeps = {}): Promise<boolean> {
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
 * PURE: npx 가 이 명령의 패키지를 설치하는 폴더 이름(`_npx/<이름>`) — libnpmexec 와 같은 계산이다. 정하지 못하면 undefined.
 * 계산이 어긋나면 그 이름의 폴더가 없어 복구하지 않을 뿐, 다른 폴더를 지우지 않는다.
 */
export function npxInstallEntry(command: string, args: string[]): string | undefined {
    if (command !== 'npx') return undefined;
    const { packages, positional } = splitNpxArgs(args);
    const specs = packages.length > 0 ? packages : positional ? [positional] : [];
    if (specs.length === 0 || !specs.every((s) => NPX_REGISTRY_SPEC_RE.test(s))) return undefined;
    return createHash('sha512').update([...specs].sort((a, b) => a.localeCompare(b, 'en')).join('\n')).digest('hex').slice(0, 16);
}

/** 상한을 올려 설치를 마쳐 볼 서버면 그 설치 폴더 이름. npx 서버가 아니거나, 올려도 상한이 그대로면(이미 같거나 없음) undefined */
export function installTarget(config: Pick<ServerSpawnConfig, 'command' | 'args' | 'env'>, deps: RunnerCacheRepairDeps = {}): string | undefined {
    const input = { command: config.command ?? '', args: (config.args ?? []).map(String), env: config.env ?? undefined };
    const entry = npxInstallEntry(input.command, input.args);
    if (!entry) return undefined;
    const cfg = (deps.config ?? defaultSandboxConfig)();
    const raised = sandboxResourceLimits({ ...input, installing: true }, cfg).memory !== sandboxResourceLimits(input, cfg).memory;
    return raised ? entry : undefined;
}

/**
 * 설치 폴더(`$2`)에 남은 npx 잠금을 다룬다. `$3` 이 비었으면 잠금의 신원(inode·고친 시각)을 적는다 — 없으면 아무것도 적지 않는다.
 * `$3` 이 지금의 신원과 같으면 그 폴더만 지우고 `cleared` 를 적는다. 지우는 동안 다른 npx 가 쓰지 않게 이름부터 바꾼다.
 */
export const INTERRUPTED_INSTALL_SCRIPT = [
    `{ ${ENTER_NPX_DIR}; } 2>/dev/null || exit 0`,
    `lock="./$2/${NPX_INSTALL_LOCK}"`,
    '{ [ -d "$lock" ] && [ ! -L "$lock" ] && [ ! -L "./$2" ]; } || exit 0',
    'id=$(stat -c "%i %Y" "$lock" 2>/dev/null || stat -f "%i %m" "$lock")',
    'if [ -z "$3" ]; then echo "$id"; exit 0; fi',
    '[ "$id" = "$3" ] || exit 0',
    'rm -rf -- "./.cleared-$2" && mv -- "./$2" "./.cleared-$2" && rm -rf -- "./.cleared-$2" && echo cleared',
].join('\n');

/**
 * 그 서버의 설치가 끊긴 채 남아 있으면 그 폴더만 치우고 true. 끊긴 설치가 아니거나 다른 컨테이너가 같은 볼륨을 쓰고 있으면 false,
 * 알 수 없으면 throw.
 *
 * 다른 설치를 지우지 않는 근거: 잠금을 보고 → 그 볼륨을 쓰는 컨테이너가 (다른 프로세스의 것까지) 없음을 보고 → 잠금이 그대로일 때만
 * 지운다. 볼륨을 쓰는 것이 없을 때 이미 있던 잠금은 주인이 죽은 것이고, 그 뒤에 온 npx 는 그 잠금 때문에 들어오지 못한다.
 */
export async function clearInterruptedInstall(serverId: string, entry: string, stopped: () => boolean, deps: RunnerCacheRepairDeps = {}): Promise<boolean> {
    const cfg = (deps.config ?? defaultSandboxConfig)();
    if (!cfg.enabled || !cfg.dockerPath) return false;
    const inCache = async (lock: string): Promise<string> =>
        (await runInRunnerCache(serverId, INTERRUPTED_INSTALL_SCRIPT, [entry, lock], deps, [MCP_SANDBOX_INSTALLING_LABEL])).trim();
    const lock = await inCache('');
    if (!lock) return false;
    const volume = sandboxCacheVolumeName(serverId, cfg.cacheVolume);
    const users = (await (deps.dockerExec ?? defaultDockerExec)(cfg.dockerPath, ['ps', '-aq', '--filter', `volume=${volume}`], MCP_INSTALL_RECOVERY.DOCKER_TIMEOUT_MS)).trim();
    if (users) {
        logger.warn(`같은 캐시 볼륨을 쓰는 컨테이너가 있어 설치를 치우지 않는다 s=${serverId}: ${users.split(/\s+/).join(' ')}`);
        return false;
    }
    if (stopped()) return false;
    return await inCache(lock) === 'cleared';
}

const defaultSteps = { ranOutOfMemory, clearInterruptedInstall, removeContainers };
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

    /** 설치를 마쳐 볼 수 있는 서버이고, 그 시작이 메모리에 걸렸는가 */
    async ranOutOfMemory(config: FailedStart, since: number): Promise<boolean> {
        return installTarget(config) !== undefined && this.steps.ranOutOfMemory(config.startId, since);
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
        const entry = installTarget(config);
        if (!entry) return null;
        // 앞 설치의 컨테이너가 남아 있으면 메모리를, 실패한 시작의 것이 남아 있으면 캐시 볼륨을 함께 쓴다 — 없애지 못하면 설치하지 않는다
        if (!await this.remove(MCP_SANDBOX_INSTALLING_LABEL, server) || !await this.remove(sandboxStartLabel(config.startId), server) || stopped()) return null;
        try {
            if (!await this.steps.clearInterruptedInstall(config.id, entry, stopped)) {
                logger.warn(`시작하다 메모리에 걸렸지만 끊긴 설치를 치울 수 없다 ${server} — 그대로 둔다`);
                return null;
            }
        } catch (e) {
            logger.error(`끊긴 설치를 치웠는지 알 수 없다 ${server}: ${text(e)}`);
            return null;
        }
        if (stopped()) return null;
        logger.warn(`설치하다 메모리 상한에 걸렸다 ${server} — 상한을 올려 설치를 마친다`);
        const startId = randomUUID();
        const client = this.start({ ...config, startId, installing: true });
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
        return await this.remove(sandboxStartLabel(startId), server) ? note : null;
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
