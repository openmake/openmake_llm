/**
 * 설치하다 메모리 상한에 걸려 죽은 서버 — 알아보기와, 끝나지 않은 설치 치우기.
 *
 * npx·uvx 서버는 처음 띄울 때와 새 판으로 올릴 때 컨테이너 안에서 패키지를 설치한다. 그때만 메모리를 많이 써서
 * (config/mcp-install-recovery 실측) 평소 상한으로는 몇 번을 띄워도 죽는 서버가 있다. 감독기는 그런 실패를 보면 상한을 올려
 * 한 번 띄워 설치를 마치고 닫은 뒤, 원래 상한으로 다시 띄운다(lifecycle-supervisor).
 *
 * 메모리에 걸렸는지는 docker 가 남긴 oom 기록으로 안다 — 컨테이너는 `--rm` 이라 끝나면 사라지고, 종료 코드 137 은 다른 이유로도 난다.
 *
 * @module mcp/install-recovery
 */
import { MCP_RUNNER_CACHE_REPAIR } from '../../config/mcp-runner-cache';
import { MCP_INSTALL_RECOVERY } from '../../config/mcp-install-recovery';
import { createLogger } from '../../utils/logger';
import { defaultDockerExec, runnerCacheContainerArgs, SANDBOX_NPM_CACHE_DIR } from './runner-cache-repair';
import { classifyConnectError } from './connect-error';
import type { ExternalMCPClient } from './external-client';
import type { ServerSpawnConfig } from './lifecycle-supervisor';
import { defaultSandboxConfig, MCP_SANDBOX_PID_LABEL_KEY, sandboxServerLabel, type SandboxConfig } from './sandbox-docker';

const logger = createLogger('McpInstallRecovery');

/** 설치하고 다시 띄우는 starting 행에 남기는 사유 — 크래시가 아니다(스스로 고쳤다) */
export const MCP_INSTALL_FINISHED_NOTE = 'install finished with a higher memory limit';

/** 테스트 주입용 — 미지정 시 환경의 샌드박스 설정과 실제 docker */
interface InstallRecoveryDeps {
    config?: () => SandboxConfig;
    dockerExec?: typeof defaultDockerExec;
}

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const seconds = (ms: number): string => (ms / 1000).toFixed(3);

/** `since` 뒤에 띄운 이 서버의 컨테이너가 메모리 상한에 걸렸는가. throw 하지 않는다 — 알 수 없으면 아니라고 본다. */
export async function ranOutOfMemory(serverId: string, since: number, deps: InstallRecoveryDeps = {}): Promise<boolean> {
    const cfg = (deps.config ?? defaultSandboxConfig)();
    if (!cfg.enabled || !cfg.dockerPath) return false;
    const margin = MCP_INSTALL_RECOVERY.CLOCK_MARGIN_MS;
    try {
        const events = await (deps.dockerExec ?? defaultDockerExec)(cfg.dockerPath, [
            'events', '--since', seconds(since - margin), '--until', seconds(Date.now() + margin),
            '--filter', 'event=oom',
            '--filter', `label=${sandboxServerLabel(serverId)}`, '--filter', `label=${MCP_SANDBOX_PID_LABEL_KEY}=${cfg.ownerPid}`,
            '--format', '{{.Action}}',
        ], MCP_INSTALL_RECOVERY.EVENTS_TIMEOUT_MS);
        return events.trim() !== '';
    } catch (e) {
        logger.warn(`메모리 부족 기록을 읽지 못했다 s=${serverId}: ${text(e)}`);
        return false;
    }
}

/** `$1`(npm 캐시의 `_npx`) 바로 아래에서 package.json 이 없는 폴더를 지운다 — npx 는 설치를 마칠 때 그 파일을 쓴다 */
export const UNFINISHED_NPX_CLEANUP_SCRIPT = 'for d in "$1"/*; do [ -f "$d/package.json" ] || rm -rf -- "$d"; done';

/** 죽은 설치가 남긴 npx 폴더를 그 서버의 캐시 볼륨에서 치운다 — 남아 있으면 다음 설치가 깨진 캐시로 실패할 수 있다. */
export async function clearUnfinishedInstalls(serverId: string, deps: InstallRecoveryDeps = {}): Promise<void> {
    const cfg = (deps.config ?? defaultSandboxConfig)();
    if (!cfg.enabled || !cfg.dockerPath) return;
    const args = runnerCacheContainerArgs(serverId, cfg, 'sh', ['-c', UNFINISHED_NPX_CLEANUP_SCRIPT, 'sh', `${SANDBOX_NPM_CACHE_DIR}/_npx`]);
    await (deps.dockerExec ?? defaultDockerExec)(cfg.dockerPath, args, MCP_RUNNER_CACHE_REPAIR.TIMEOUT_MS);
}

/** 상한을 올려 한 번 띄워 설치를 마친다. 한 번에 한 서버씩 — 여럿이 함께 하면 Docker VM 의 메모리를 다 쓴다. */
export class InstallFinisher {
    private queue: Promise<unknown> = Promise.resolve();

    constructor(
        private readonly start: (config: ServerSpawnConfig) => ExternalMCPClient,
        private readonly clear: (serverId: string) => Promise<void> = clearUnfinishedInstalls,
    ) {}

    /** 원래 상한으로 다시 띄워 볼 만하면 true — 띄운 것은 닫았다. 띄운 클라이언트는 `run` 에 적어 멈출 수 있게 한다. */
    finish(config: ServerSpawnConfig, run: { client: ExternalMCPClient | null }, stopped: () => boolean): Promise<boolean> {
        const done = this.queue.then(() => this.install(config, run, stopped));
        this.queue = done.catch(() => undefined);
        return done;
    }

    private async install(config: ServerSpawnConfig, run: { client: ExternalMCPClient | null }, stopped: () => boolean): Promise<boolean> {
        if (stopped()) return false;
        const server = `u=${config.user_id} s=${config.id}`;
        logger.warn(`시작하다 메모리 상한에 걸렸다 ${server} — 상한을 올려 설치를 마친다`);
        await this.clear(config.id).catch((e: unknown) => logger.warn(`끝나지 않은 설치를 치우지 못했다 ${server}: ${text(e)}`));
        if (stopped()) return false;
        const client = this.start({ ...config, installing: true });
        run.client = client;
        try {
            await client.connect();
            logger.info(`설치를 마쳤다 ${server} — 원래 상한으로 다시 띄운다(첫 실패는 크래시로 세지 않음)`);
            return true;
        } catch (e) {
            // 시간 초과는 설치가 끝난 뒤 첫 준비가 느린 것일 수 있다 — 연결 제한 60초에 agentdb 는 설치 8초, 첫 응답까지 59초였다(실측)
            const timedOut = classifyConnectError(e).code === 'timeout';
            logger.warn(`상한을 올려도 시작하지 못했다 ${server}${timedOut ? ' — 설치는 끝났을 수 있어 원래 상한으로 다시 띄워 본다' : ''}: ${text(e)}`);
            return timedOut;
        } finally {
            await client.disconnect().catch((e: unknown) => logger.warn(`연결 닫기 실패 ${server}: ${text(e)}`));
        }
    }
}
