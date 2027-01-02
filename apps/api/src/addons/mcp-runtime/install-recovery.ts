/**
 * 깨진 npx 캐시를 치운 뒤의 재설치를 마쳐 준다.
 *
 * npx 서버는 띄울 때 컨테이너 안에서 패키지를 설치한다. 그때만 메모리를 많이 써서(config/mcp-install-recovery 실측) 평소 상한으로는
 * 설치가 끊기고, 끊긴 설치는 깨진 캐시로 남는다. 감독기가 그 캐시를 치우면(runner-cache-repair) 여기서 상한을 올려 한 번 띄워 설치를
 * 마치고 닫는다. 그 뒤 감독기가 원래 상한으로 띄운다.
 *
 * 여기서는 캐시를 지우지 않는다. 설치하며 띄운 컨테이너는 없어진 것을 확인할 때까지 기억하고, 남아 있는 동안 그 서버를 띄우지 않는다.
 *
 * @module mcp/install-recovery
 */
import { randomUUID } from 'crypto';
import { MCP_INSTALL_RECOVERY } from '../../config/mcp-install-recovery';
import { createLogger } from '../../utils/logger';
import type { ExternalMCPClient } from './external-client';
import type { ServerSpawnConfig } from './lifecycle-supervisor';
import { removeContainers } from './runner-cache-repair';
import { sandboxResourceLimits } from './sandbox-browser';
import { defaultSandboxConfig, sandboxStartLabel } from './sandbox-docker';

const logger = createLogger('McpInstallRecovery');

/** 설치하며 띄운 컨테이너가 남아 있어 띄우지 않을 때의 사유 */
export const MCP_INSTALL_LEFTOVER_MESSAGE = '앞서 설치하며 띄운 컨테이너를 정리하지 못해 시작을 미뤘습니다. 잠시 뒤 다시 시도해 주세요';

/** 상한을 올려 설치할 서버인가 — 격리해 띄우는 npx 서버이고, 올리면 상한이 실제로 커진다 */
export function raisesInstallMemory(config: Pick<ServerSpawnConfig, 'command' | 'args' | 'env'>, sandbox = defaultSandboxConfig()): boolean {
    if (!sandbox.enabled || config.command !== 'npx') return false;
    const input = { command: config.command, args: config.args ?? [], env: config.env ?? undefined };
    return sandboxResourceLimits({ ...input, installing: true }, sandbox).memory !== sandboxResourceLimits(input, sandbox).memory;
}

/** 시작 한 건의 진행 상태(lifecycle-supervisor) */
interface StartRun {
    stopped: boolean;
    client: ExternalMCPClient | null;
    /** 기다리기만 하는 중일 때 그만두게 한다 */
    cancelWait?: () => void;
}

/** 설치하며 띄운 것 하나 — 띄우기 전에 적고, docker 에서 없어진 것을 확인한 뒤에만 지운다 */
interface Launched {
    serverId: string;
    /** 설치하는 중이다. 아니면 끝났는데 없어진 것을 아직 확인하지 못한 것이다 */
    active: boolean;
    retriesLeft: number;
    timer?: NodeJS.Timeout;
    removing?: Promise<void>;
}

/** 상한을 올려 한 번 띄워 설치를 마친다. 한 번에 한 서버씩 — 여럿이 함께 하면 Docker VM 의 메모리를 다 쓴다. */
export class InstallFinisher {
    private queue: Promise<unknown> = Promise.resolve();
    /** 시작 ID → 설치하며 띄운 것 */
    private readonly launched = new Map<string, Launched>();
    private closed = false;

    constructor(private readonly start: (config: ServerSpawnConfig) => ExternalMCPClient, private readonly remove: (label: string) => Promise<void> = removeContainers) {}

    /**
     * 설치를 마치고 그 컨테이너가 없어진 것까지 확인하면 끝난다. 마치지 못하면 그 실패로 reject.
     * 차례를 기다리는 동안 멈추면 앞 설치가 끝나기를 기다리지 않고 바로 끝난다 — 멈췄는지는 부른 쪽이 본다.
     */
    finish(config: ServerSpawnConfig, run: StartRun, stopped: () => boolean): Promise<void> {
        const done = this.queue.then(async () => {
            run.cancelWait = undefined;
            if (!stopped()) await this.install(config, run, stopped);
        });
        this.queue = done.catch(() => undefined);
        return Promise.race([done, new Promise<void>((resolve) => { run.cancelWait = resolve; })]);
    }

    /**
     * 설치가 끝났는데 남은 컨테이너를 그 ID 로만 없앤다(`serverId` 를 주면 그 서버의 것만). 설치하는 중인 것은 건드리지 않는다.
     * 없어진 것을 확인하지 못하면 reject — 부른 쪽은 띄우지 않는다. 남은 것이 없으면 docker 를 부르지 않는다.
     */
    async removeLeftovers(serverId?: string): Promise<void> {
        for (const [startId, entry] of [...this.launched]) {
            if (!entry.active && (serverId === undefined || entry.serverId === serverId)) await this.release(startId, entry);
        }
    }

    /** 이 서버를 지금 설치하는 중인가 */
    isInstalling(serverId: string): boolean {
        return [...this.launched.values()].some((entry) => entry.active && entry.serverId === serverId);
    }

    /** 앱 종료 — 더 기다리지 않고 남은 것을 한 번 없애 본다. 그래도 남으면 다음 부팅의 고아 정리(sandbox-bootstrap)가 거둔다 */
    async close(): Promise<void> {
        this.closed = true;
        await Promise.allSettled([...this.launched].map(([startId, entry]) => this.release(startId, entry)));
    }

    private async install(config: ServerSpawnConfig, run: StartRun, stopped: () => boolean): Promise<void> {
        const server = `u=${config.user_id} s=${config.id}`;
        // 다른 서버의 것이라도 앞 설치가 남아 있으면 메모리를 함께 쓴다 — 없애지 못하면 설치하지 않는다
        await this.removeLeftovers();
        if (stopped()) return;
        logger.info(`상한을 올려 설치한다 ${server}`);
        const startId = randomUUID();
        const entry: Launched = { serverId: config.id, active: true, retriesLeft: MCP_INSTALL_RECOVERY.LEFTOVER_RETRIES };
        this.launched.set(startId, entry);
        try {
            run.client = this.start({ ...config, startId, installing: true });
            await run.client.connect();
        } catch (e) {
            await run.client?.disconnect().catch(() => undefined);
            await this.release(startId, entry).catch(() => undefined);
            throw e;
        }
        await run.client.disconnect().catch(() => undefined);
        await this.release(startId, entry);
        logger.info(`설치를 마쳤다 ${server} — 원래 상한으로 다시 띄운다`);
    }

    /** 끝난 설치의 컨테이너를 없애고 적어 둔 것을 지운다. 확인하지 못하면 적어 둔 채 나중에 다시 해 보고 reject. 함께 부르면 한 번만 한다 */
    private release(startId: string, entry: Launched): Promise<void> {
        entry.active = false;
        clearTimeout(entry.timer);
        entry.removing ??= this.remove(sandboxStartLabel(startId)).then(() => { this.launched.delete(startId); }, (left: unknown) => {
            entry.removing = undefined;
            logger.error(`설치 컨테이너를 없애지 못했다 s=${entry.serverId} start=${startId} (남은 재시도 ${entry.retriesLeft}): ${left instanceof Error ? left.message : String(left)}`);
            if (!this.closed && entry.retriesLeft > 0) {
                entry.retriesLeft -= 1;
                entry.timer = setTimeout(() => { void this.release(startId, entry).catch(() => undefined); }, MCP_INSTALL_RECOVERY.LEFTOVER_RETRY_MS);
                entry.timer.unref();
            }
            throw new Error(MCP_INSTALL_LEFTOVER_MESSAGE);
        });
        return entry.removing;
    }
}
