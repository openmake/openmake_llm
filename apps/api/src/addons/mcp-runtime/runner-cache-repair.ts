/**
 * 깨진 실행기(npx) 캐시 치우기 — 서버별 캐시 볼륨 안의 `npm/_npx/<16진 해시>/` 한 폴더만 지운다 (2026-12-20).
 *
 * npx 설치가 중간에 끊겨 그 폴더에 package.json 없이 node_modules 만 남으면, npx 는 다음 실행부터 매번
 * `ENOENT … _npx/<해시>/package.json` 으로 끝나고 스스로 고치지 못한다(운영 desktop-commander 4번 연속 실패).
 * 감독기가 그 실패(`broken_runner_cache`)를 보면 여기서 그 폴더만 치우고, 같은 연결 시도 안에서 한 번만 다시 띄운다.
 *
 * 지우는 방법 — 호스트의 볼륨 경로를 직접 만지지 않는다. 서버를 띄울 때와 같은 런타임 이미지의 일회용 컨테이너를
 * 네트워크 없이(--network none)·권한 없이(cap-drop ALL, no-new-privileges)·같은 비root 사용자로·읽기 전용 rootfs 로
 * 띄우고, 그 서버의 캐시 볼륨 하나만 붙여 `rm -rf -- <캐시>/npm/_npx/<해시>` 하나를 실행한다. 인자는 고정 조립이고
 * 바뀌는 값은 서버 id(볼륨 이름 규칙이 안전화)와 16진 해시(다시 검사)뿐이다. 고아 컨테이너 라벨을 붙여, 이 프로세스가
 * 정리 중에 죽어도 부팅 스윕(reapOrphanSandboxContainers)이 거둔다.
 *
 * 격리 없이 도는 서버(호스트 npx)는 건드리지 않는다 — 사용자 서버는 늘 격리되므로 실제로는 샌드박스가 꺼진 설치에서만
 * 생기고, 그때는 이유만 돌려준다(감독기가 로그로 남긴다). 출력에 적힌 캐시 폴더가 컨테이너의 npm 캐시가 아니어도 같다.
 *
 * @module mcp/runner-cache-repair
 */
import { execFile } from 'child_process';
import {
    defaultSandboxConfig, sandboxCacheVolumeName, type SandboxConfig,
    MCP_SANDBOX_PID_LABEL_KEY, MCP_SANDBOX_ROLE_LABEL, SANDBOX_CACHE_DIR,
} from './sandbox-docker';
import { brokenNpxCache } from './connect-error';
import { MCP_NPX_CACHE_ENTRY_RE, MCP_RUNNER_CACHE_REPAIR } from '../../config/mcp-runner-cache';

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

/** PURE: 그 서버의 캐시 볼륨 하나만 붙인 일회용 컨테이너에서 `entrypoint` 를 돌리는 docker 인자. */
export function runnerCacheContainerArgs(serverId: string, cfg: RepairContainerConfig, entrypoint: string, args: string[]): string[] {
    const limits = MCP_RUNNER_CACHE_REPAIR;
    return [
        'run', '--rm', '--network', 'none',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--pids-limit', String(limits.PIDS_LIMIT), '--memory', limits.MEMORY, '--memory-swap', limits.MEMORY, '--cpus', limits.CPUS,
        '--user', cfg.user, '--read-only',
        '--label', MCP_SANDBOX_ROLE_LABEL, '--label', `${MCP_SANDBOX_PID_LABEL_KEY}=${cfg.ownerPid}`,
        '-v', `${sandboxCacheVolumeName(serverId, cfg.cacheVolume)}:${SANDBOX_CACHE_DIR}`,
        // 이미지의 진입 스크립트를 거치지 않는다
        '--entrypoint', entrypoint,
        cfg.image, ...args,
    ];
}

/**
 * PURE: 정리 컨테이너의 docker 인자 — 고정 조립(유닛 시험 대상). 폴더 이름이 16진 한 단계가 아니면 throw.
 */
export function buildRunnerCacheRepairArgs(serverId: string, entry: string, cfg: RepairContainerConfig): string[] {
    if (!MCP_NPX_CACHE_ENTRY_RE.test(entry)) throw new Error(`지울 수 없는 실행기 캐시 폴더 이름: ${JSON.stringify(entry)}`);
    // rm 하나만 — 옵션 끝(--) 뒤에 고정 경로
    return runnerCacheContainerArgs(serverId, cfg, 'rm', ['-rf', '--', `${SANDBOX_NPM_CACHE_DIR}/_npx/${entry}`]);
}

/** 테스트 주입용 — 미지정 시 환경의 샌드박스 설정과 실제 docker */
interface RunnerCacheRepairDeps {
    config?: () => SandboxConfig;
    dockerExec?: (dockerPath: string, args: string[], timeoutMs: number) => Promise<unknown>;
}

/** docker 명령 한 번 — 표준 출력을 돌려준다 */
export function defaultDockerExec(dockerPath: string, args: string[], timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile(dockerPath, args, { encoding: 'utf-8', timeout: timeoutMs }, (err, stdout, stderr) =>
            (err ? reject(new Error(String(stderr || err.message).trim())) : resolve(stdout)));
    });
}

/**
 * 연결 실패(`error` — 서버 출력 요약이 붙은 원래 오류)가 깨진 npx 캐시면 그 서버 캐시 볼륨의 그 폴더만 치운다.
 * throw 하지 않는다 — 못 치운 이유를 돌려준다.
 */
export async function repairBrokenRunnerCache(serverId: string, error: unknown, deps: RunnerCacheRepairDeps = {}): Promise<RunnerCacheRepairOutcome> {
    const broken = brokenNpxCache(error);
    if (!broken) return { repaired: false, reason: 'not_broken_npx_cache' };
    const cfg = (deps.config ?? defaultSandboxConfig)();
    if (!cfg.enabled) return { repaired: false, reason: 'sandbox_off' };
    if (broken.cacheDir !== SANDBOX_NPM_CACHE_DIR) return { repaired: false, reason: 'outside_sandbox_cache', detail: broken.cacheDir };
    if (!cfg.dockerPath) return { repaired: false, reason: 'docker_unavailable' };
    try {
        const args = buildRunnerCacheRepairArgs(serverId, broken.entry, cfg);
        await (deps.dockerExec ?? defaultDockerExec)(cfg.dockerPath, args, MCP_RUNNER_CACHE_REPAIR.TIMEOUT_MS);
        return { repaired: true, entry: broken.entry };
    } catch (e) {
        return { repaired: false, reason: 'failed', detail: e instanceof Error ? e.message : String(e) };
    }
}
