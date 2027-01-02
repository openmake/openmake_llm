/**
 * 깨진 npx 캐시를 치운 뒤의 재설치를 마쳐 준다.
 *
 * npx 서버는 띄울 때 컨테이너 안에서 패키지를 설치한다. 그때만 메모리를 많이 써서(config/mcp-install-recovery 실측) 평소 상한으로는
 * 설치가 끊기고, 끊긴 설치는 깨진 캐시로 남는다. 감독기가 그 캐시를 치우면(runner-cache-repair) 여기서 상한을 올려 한 번 띄워 설치를
 * 마치고 닫는다. 그 뒤 감독기가 원래 상한으로 띄운다.
 *
 * 여기서는 캐시를 지우지 않는다.
 *
 * @module mcp/install-recovery
 */
import { randomUUID } from 'crypto';
import { createLogger } from '../../utils/logger';
import type { ExternalMCPClient } from './external-client';
import type { ServerSpawnConfig } from './lifecycle-supervisor';
import { removeContainers } from './runner-cache-repair';
import { sandboxResourceLimits } from './sandbox-browser';
import { defaultSandboxConfig, MCP_SANDBOX_INSTALLING_LABEL, sandboxStartLabel } from './sandbox-docker';

const logger = createLogger('McpInstallRecovery');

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

/** 상한을 올려 한 번 띄워 설치를 마친다. 한 번에 한 서버씩 — 여럿이 함께 하면 Docker VM 의 메모리를 다 쓴다. */
export class InstallFinisher {
    private queue: Promise<unknown> = Promise.resolve();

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

    private async install(config: ServerSpawnConfig, run: StartRun, stopped: () => boolean): Promise<void> {
        const server = `u=${config.user_id} s=${config.id}`;
        // 앞 설치의 컨테이너가 남아 있으면 메모리를 함께 쓴다 — 없애지 못하면 설치하지 않는다
        await this.remove(MCP_SANDBOX_INSTALLING_LABEL);
        if (stopped()) return;
        logger.info(`상한을 올려 설치한다 ${server}`);
        const startId = randomUUID();
        const client = this.start({ ...config, startId, installing: true });
        run.client = client;
        try {
            await client.connect();
        } catch (e) {
            await client.disconnect().catch(() => undefined);
            await this.remove(sandboxStartLabel(startId)).catch((left: unknown) => logger.error(`설치 컨테이너를 없애지 못했다 ${server}: ${String(left)}`));
            throw e;
        }
        await client.disconnect().catch(() => undefined);
        await this.remove(sandboxStartLabel(startId));
        logger.info(`설치를 마쳤다 ${server} — 원래 상한으로 다시 띄운다`);
    }
}
