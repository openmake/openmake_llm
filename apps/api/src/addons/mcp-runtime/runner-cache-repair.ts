/**
 * 깨진 실행기(npx) 캐시 치우기 — 서버별 캐시 볼륨 안의 `npm/_npx/<16진 해시>/` 한 폴더만 지운다 (2026-12-20).
 *
 * npx 설치가 중간에 끊겨 그 폴더에 package.json 없이 node_modules 만 남으면, npx 는 다음 실행부터 매번
 * `ENOENT … _npx/<해시>/package.json` 으로 끝나고 스스로 고치지 못한다(운영 desktop-commander 4번 연속 실패).
 * 감독기가 그 실패(`broken_runner_cache`)를 보면 여기서 그 폴더만 치우고, 같은 연결 시도 안에서 한 번만 다시 띄운다.
 *
 * 지우는 방법 — 호스트의 볼륨 경로를 직접 만지지 않는다. 서버를 띄울 때와 같은 런타임 이미지의 일회용 컨테이너를
 * 네트워크 없이(--network none)·권한 없이(cap-drop ALL, no-new-privileges)·같은 비root 사용자로·읽기 전용 rootfs 로
 * 띄우고, 그 서버의 캐시 볼륨 하나만 붙여 `_npx` 로 들어가 `rm -rf -- ./<해시>` 하나를 실행한다(링크면 하지 않는다). 인자는 고정 조립이고
 * 바뀌는 값은 서버 id(볼륨 이름 규칙이 안전화)와 16진 해시(다시 검사)뿐이다. 고아 컨테이너 라벨을 붙여, 이 프로세스가
 * 정리 중에 죽어도 부팅 스윕(reapOrphanSandboxContainers)이 거둔다.
 *
 * 격리 없이 도는 서버(호스트 npx)는 건드리지 않는다 — 사용자 서버는 늘 격리되므로 실제로는 샌드박스가 꺼진 설치에서만
 * 생기고, 그때는 이유만 돌려준다(감독기가 로그로 남긴다). 출력에 적힌 캐시 폴더가 컨테이너의 npm 캐시가 아니어도 같다.
 *
 * @module mcp/runner-cache-repair
 */
import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import {
    defaultSandboxConfig, sandboxCacheVolumeName, type SandboxConfig,
    MCP_SANDBOX_PID_LABEL_KEY, MCP_SANDBOX_ROLE_LABEL, SANDBOX_CACHE_DIR, sandboxStartLabel,
} from './sandbox-docker';
import { brokenNpxCache } from './connect-error';
import { MCP_NPX_CACHE_ENTRY_RE, MCP_RUNNER_CACHE_REPAIR } from '../../config/mcp-runner-cache';
import { MCP_INSTALL_RECOVERY } from '../../config/mcp-install-recovery';

/** 컨테이너 안 npm 캐시 — 서버를 띄울 때 주는 NPM_CONFIG_CACHE(sandbox-docker buildDockerArgs)와 같은 자리 */
export const SANDBOX_NPM_CACHE_DIR = `${SANDBOX_CACHE_DIR}/npm`;

/** 치우지 않은 이유 — 감독기가 로그로 남긴다 */
export type RunnerCacheSkipReason =
    /** 깨진 npx 캐시 실패가 아니다(폴더 이름을 뽑지 못함) */
    | 'not_broken_npx_cache'
    /** 출력에 적힌 캐시 폴더가 컨테이너의 npm 캐시가 아니다 — 지울 자리를 우리가 정하지 않는다 */
    | 'outside_sandbox_cache'
    /** 샌드박스가 꺼져 있다(호스트 npx) — 호스트 캐시는 건드리지 않는다 */
    | 'sandbox_off'
    /** 샌드박스는 켜져 있으나 docker 를 찾지 못했다 */
    | 'docker_unavailable'
    /** 그 서버의 캐시 볼륨을 쓰는 컨테이너가 있다 */
    | 'in_use'
    /** 지우기 전에 시작이 멈췄다 */
    | 'stopped'
    /** 정리 컨테이너가 실패했다(시간 초과 포함) */
    | 'failed';

export type RunnerCacheRepairOutcome =
    | { repaired: true; entry: string }
    | { repaired: false; reason: RunnerCacheSkipReason; detail?: string };

/**
 * 치운 뒤 다시 띄우는 시도의 starting 행에 남기는 사유 머리말 — 크래시가 아니라(스스로 고쳤다) 크래시 집계(status='crashed')에
 * 잡히지 않는다. starting 행은 pid 가 없어 헬스체크가 crashed 로 바꾸지 않고, 부팅 고아 정리는 stopped 로 마감하며 이 글을 남긴다.
 */
export const MCP_RUNNER_CACHE_REPAIRED_NOTE = 'runner cache repaired';

type RepairContainerConfig = Pick<SandboxConfig, 'image' | 'cacheVolume' | 'user' | 'ownerPid'>;

/**
 * `$1`(npm 캐시의 `_npx`)로 들어간다. 그 폴더나 위의 폴더가 링크면(들어가 보니 다른 곳이면) 실패한다. 이어지는 명령은 상대 경로만
 * 쓴다 — 들어온 뒤에 경로가 바뀌어도 다른 곳을 지우지 않는다.
 */
export const ENTER_NPX_DIR = 'cd -P -- "$1" && [ "$(pwd -P)" = "$1" ]';
export const REMOVE_ENTRY_SCRIPT = `${ENTER_NPX_DIR} && [ ! -L "./$2" ] && rm -rf -- "./$2"`;

/** PURE: 그 서버의 캐시 볼륨 하나만 붙인 일회용 컨테이너에서 `script`(`$1` 은 `_npx`, `$2` 부터 `args`)를 돌리는 docker 인자. */
export function runnerCacheContainerArgs(serverId: string, cfg: RepairContainerConfig, script: string, args: string[], labels: string[]): string[] {
    if (!MCP_NPX_CACHE_ENTRY_RE.test(args[0] ?? '')) throw new Error(`실행기 캐시 폴더 이름이 아니다: ${JSON.stringify(args[0])}`);
    const limits = MCP_RUNNER_CACHE_REPAIR;
    return [
        'run', '--rm', '--network', 'none',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--pids-limit', String(limits.PIDS_LIMIT), '--memory', limits.MEMORY, '--memory-swap', limits.MEMORY, '--cpus', limits.CPUS,
        '--user', cfg.user, '--read-only',
        ...[MCP_SANDBOX_ROLE_LABEL, `${MCP_SANDBOX_PID_LABEL_KEY}=${cfg.ownerPid}`, ...labels].flatMap((l) => ['--label', l]),
        '-v', `${sandboxCacheVolumeName(serverId, cfg.cacheVolume)}:${SANDBOX_CACHE_DIR}`,
        // 이미지의 진입 스크립트를 거치지 않는다
        '--entrypoint', 'sh',
        cfg.image, '-c', script, 'sh', `${SANDBOX_NPM_CACHE_DIR}/_npx`, ...args,
    ];
}

/** 테스트 주입용 — 미지정 시 환경의 샌드박스 설정과 실제 docker */
export interface RunnerCacheRepairDeps {
    config?: () => SandboxConfig;
    dockerExec?: (dockerPath: string, args: string[], timeoutMs: number) => Promise<string>;
    sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * docker 명령 한 번 — 표준 출력을 돌려준다. 제한 시간을 넘기면 SIGKILL 로 끝낸다: `docker run` 은 SIGTERM 을 컨테이너로 넘기기만 해서,
 * 컨테이너가 무시하면 명령도 끝나지 않는다. 남은 컨테이너는 부른 쪽이 없앤다(removeContainers).
 */
export function defaultDockerExec(dockerPath: string, args: string[], timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile(dockerPath, args, { encoding: 'utf-8', timeout: timeoutMs, killSignal: 'SIGKILL' }, (err, stdout, stderr) =>
            (err ? reject(new Error(String(stderr || err.message).trim())) : resolve(stdout)));
    });
}

/**
 * 이 프로세스가 띄운 것 가운데 `label` 이 붙은 컨테이너를 없애고, 없어진 것을 확인한다. 남아 있거나 확인하지 못하면 throw.
 * docker 명령이 끝난 것으로는 모자라다 — 입력이 닫혀도 끝나지 않는 서버나 제한 시간을 넘긴 명령은 컨테이너가 남는다(sandbox-bootstrap 실사례).
 */
export async function removeContainers(label: string, deps: RunnerCacheRepairDeps = {}): Promise<void> {
    const { enabled, dockerPath, ownerPid } = (deps.config ?? defaultSandboxConfig)();
    // 부른 쪽은 격리를 켠 채 띄운 것의 라벨만 준다 — 조회할 수 없으면 없어졌다고 볼 수 없다
    if (!enabled || !dockerPath) throw new Error('docker 로 조회할 수 없어 컨테이너가 없어졌는지 확인하지 못했다');
    const docker = (args: string[]): Promise<string> => (deps.dockerExec ?? defaultDockerExec)(dockerPath, args, MCP_INSTALL_RECOVERY.DOCKER_TIMEOUT_MS);
    for (let attempt = 0; ; attempt++) {
        const left = (await docker(['ps', '-aq', '--filter', `label=${label}`, '--filter', `label=${MCP_SANDBOX_PID_LABEL_KEY}=${ownerPid}`])).split(/\s+/).filter(Boolean);
        if (left.length === 0) return;
        if (attempt >= MCP_INSTALL_RECOVERY.REMOVE_ATTEMPTS) throw new Error(`컨테이너가 사라지지 않는다: ${left.join(' ')}`);
        if (attempt > 0) await (deps.sleep ?? defaultSleep)(MCP_INSTALL_RECOVERY.REMOVE_RETRY_MS);
        // `--rm` 이라 스스로 사라지는 중이면 실패한다 — 없어졌는지는 다음 바퀴가 본다
        await docker(['rm', '-f', ...left]).catch(() => undefined);
    }
}

/**
 * 그 서버의 캐시 볼륨에서 `script` 를 돌리고 출력을 돌려준다. 성공이든 실패든 컨테이너가 없어진 것을 확인한 뒤에 끝난다 — 시간 초과로
 * 실패한 정리가 뒤늦게 이어져 다음 설치와 겹치지 않게. 실패했거나 확인하지 못하면 throw.
 */
export async function runInRunnerCache(serverId: string, script: string, args: string[], deps: RunnerCacheRepairDeps = {}): Promise<string> {
    const cfg = (deps.config ?? defaultSandboxConfig)();
    if (!cfg.dockerPath) throw new Error('docker 를 찾지 못했다');
    const own = sandboxStartLabel(randomUUID());
    const command = runnerCacheContainerArgs(serverId, cfg, script, args, [own]);
    try {
        return await (deps.dockerExec ?? defaultDockerExec)(cfg.dockerPath, command, MCP_RUNNER_CACHE_REPAIR.TIMEOUT_MS);
    } finally {
        await removeContainers(own, deps);
    }
}

/** 그 볼륨을 쓰는 컨테이너 — 다른 프로세스가 띄운 것과 멈춘 것도 센다 */
async function volumeUsers(volume: string, dockerPath: string, deps: RunnerCacheRepairDeps): Promise<string[]> {
    const ids = await (deps.dockerExec ?? defaultDockerExec)(dockerPath, ['ps', '-aq', '--filter', `volume=${volume}`], MCP_INSTALL_RECOVERY.DOCKER_TIMEOUT_MS);
    return ids.split(/\s+/).filter(Boolean);
}

/** 깨진 캐시로 실패한 시작 */
export interface FailedStart {
    startId: string;
    stopped: () => boolean;
}

/**
 * 연결 실패(`error` — 서버 출력 요약이 붙은 원래 오류)가 깨진 npx 캐시면 그 서버 캐시 볼륨의 그 폴더만 치운다.
 * throw 하지 않는다 — 못 치운 이유를 돌려준다.
 */
export async function repairBrokenRunnerCache(serverId: string, error: unknown, failed: FailedStart, deps: RunnerCacheRepairDeps = {}): Promise<RunnerCacheRepairOutcome> {
    const broken = brokenNpxCache(error);
    if (!broken) return { repaired: false, reason: 'not_broken_npx_cache' };
    const cfg = (deps.config ?? defaultSandboxConfig)();
    if (!cfg.enabled) return { repaired: false, reason: 'sandbox_off' };
    if (broken.cacheDir !== SANDBOX_NPM_CACHE_DIR) return { repaired: false, reason: 'outside_sandbox_cache', detail: broken.cacheDir };
    if (!cfg.dockerPath) return { repaired: false, reason: 'docker_unavailable' };
    try {
        await removeContainers(sandboxStartLabel(failed.startId), deps);
        const users = await volumeUsers(sandboxCacheVolumeName(serverId, cfg.cacheVolume), cfg.dockerPath, deps);
        if (users.length > 0) return { repaired: false, reason: 'in_use', detail: users.join(' ') };
        if (failed.stopped()) return { repaired: false, reason: 'stopped' };
        await runInRunnerCache(serverId, REMOVE_ENTRY_SCRIPT, [broken.entry], deps);
        return { repaired: true, entry: broken.entry };
    } catch (e) {
        return { repaired: false, reason: 'failed', detail: e instanceof Error ? e.message : String(e) };
    }
}
