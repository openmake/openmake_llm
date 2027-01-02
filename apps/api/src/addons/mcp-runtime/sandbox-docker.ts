/**
 * ============================================================
 * MCP Sandbox (Docker) — 외부 MCP stdio 서버 컨테이너 격리
 * ============================================================
 *
 * 외부(import·승인) MCP 서버를 호스트 자식 프로세스로 직접 spawn 하던 것을,
 * `docker run` 으로 감싸 컨테이너(Linux)로 격리한다. bubblewrap 과 달리
 * **macOS(Colima·Docker Desktop) 포함 docker 가 있는 모든 호스트에서 실제 격리**가 동작한다.
 * 단일 후킹: external-client createTransport 가 command/args 를 이 함수로 감싼다.
 *
 * 격리(컨테이너 기본):
 *  - 파일시스템: 호스트 경로 미마운트 → 호스트 FS·비밀 접근 불가(컨테이너 기본 격리).
 *  - env: config.env 만 주입(호스트 env 미상속 — #151 과 동일 원칙, 더 강력).
 *    값은 `-e KEY=값` 으로 인자에 넣지 않고 `-e KEY`(이름만) + docker 프로세스 env 로 전달한다.
 *    커맨드라인 인자는 같은 호스트의 모든 사용자가 `ps` 로 읽을 수 있어 API 키·세션 쿠키가
 *    평문 노출되기 때문(프로세스 env 는 소유자만 접근 가능).
 *  - 네트워크(유효값 effectiveNetwork): none → --network none · 사용자 소유 서버의 full·host → egress
 *    (internal 망 + egress 프록시 경유, MCP_SANDBOX_USER_EGRESS — 기본 on, 프록시 없으면 거부) ·
 *    관리자 전역 서버의 full → bridge. DB 값(sandbox_network)은 그대로 둔다(2026-11-08 점검).
 *    관리자가 허용한 사용자 서버(sandbox_bridge_allowed)는 bridge — host-gateway·loopback 치환은 주지 않는다.
 *  - 권한: --cap-drop ALL + no-new-privileges + 비-root user + pids/memory 상한(cgroups).
 *  - 내부 loopback(127.0.0.1/localhost) → host.docker.internal 자동 치환
 *    (컨테이너의 127.0.0.1 은 호스트가 아니므로 DB 등 내부 서비스 접속 인자 보정).
 *  - 홈·작업 디렉터리: 루트 FS 가 읽기 전용이라 HOME 과 cwd 는 서버별 캐시 볼륨 안
 *    (`SANDBOX_SERVER_HOME`)이다 — `~/.도구` 나 cwd 에 상태를 만드는 서버가 ENOENT·EROFS 로
 *    죽지 않게(agentic-qe 의 `mkdir ~/.agentic-qe`). 캐시 경로는 XDG_CACHE_HOME·`.cache -> ..` 로 그대로다.
 *
 * 안전/호환:
 *  - 게이트 미충족(flag off / docker 부재) → 원본 그대로 no-op + 경고(graceful).
 *  - 런타임 이미지(node+uv)는 사전 빌드 필요: infra/mcp-runtime/Dockerfile.
 *
 * @module mcp/sandbox-docker
 */

/** 'full'=bridge, 'none'=--network none, 'host'=컨테이너 없이 호스트 직접 실행(opt-out) */
type SandboxNetwork = 'full' | 'none' | 'host';

/** 컨테이너에 실제로 주는 네트워크 — 'egress' 는 internal 망 + egress 프록시 경유. */
export type EffectiveSandboxNetwork = 'bridge' | 'none' | 'egress';

interface SandboxInput {
    command: string;
    args: string[];
    serverId: string;
    network?: SandboxNetwork;
    /** 컨테이너에 -e 로 주입할 env (서버 config.env). 호스트 env 는 상속하지 않는다. */
    env?: Record<string, string>;
    /** 서버 소유 범위 — 'user'(사용자 소유)는 환경과 무관하게 비격리 실행을 거부한다(W3 S2·E1). 미지정은 종전 판정. */
    ownerScope?: 'user' | 'global';
    /** 관리자가 bridge 네트워크를 허용한 사용자 소유 서버(DB sandbox_bridge_allowed) — 관리자 bridge 허용 옵션(2026-11-08 점검 후속). */
    bridgeAllowed?: boolean;
    /**
     * 동봉 파일을 펼친 호스트 폴더(realpath, bundle-files) — 있으면 컨테이너에 읽기 전용으로 마운트하고 `${CLAUDE_PLUGIN_ROOT}` 를
     * 그 자리로 바꾼다. 없으면(null) `${CLAUDE_PLUGIN_ROOT}` 를 쓰는 서버는 거절한다. 격리 없이는 쓰지 않는다.
     */
    bundleDir?: string | null;
    /** 설치를 마치려고 한 번 띄우는 것 — 메모리 상한과 연결 제한만 올린다(install-recovery) */
    installing?: boolean;
    /** 이번 시작의 ID — 이 시작이 띄운 컨테이너만 찾을 때 쓴다(install-recovery) */
    startId?: string;
}

interface SandboxResult {
    command: string;
    args: string[];
    /** 실제 docker 로 감쌌는지 (false = no-op 통과) */
    sandboxed: boolean;
    /** sandboxed=true 일 때 컨테이너에 준 유효 네트워크(로그용). */
    network?: EffectiveSandboxNetwork;
    /**
     * sandboxed=true 일 때 docker 프로세스에 넘길 env — 컨테이너는 `-e KEY`(이름만) 로
     * 여기서 값을 상속받는다. env 값은 인자에 없으므로 `ps` 에 노출되지 않는다.
     * ⚠️ 예외: 서버 config 가 `{{env.KEY}}` 를 command/args 에 치환해 쓰면(lifecycle-supervisor
     * substituteEnvPlaceholders — 카탈로그 server-postgres 템플릿의 DATABASE_URL 위치 인자) 그 값은
     * `docker run` argv 에 실려 같은 호스트의 다른 로컬 계정이 볼 수 있다(2026-09-02 보안 리뷰 B5-01).
     * 위치 인자로만 비밀을 받는 서버에 한정된, 문서화된 트레이드오프.
     */
    env?: Record<string, string>;
}

/** 게이트/프로파일 입력 — 테스트 주입 가능(순수성). */
export interface SandboxConfig {
    enabled: boolean;
    /** resolve 된 docker 절대경로 또는 null(미발견) */
    dockerPath: string | null;
    image: string;
    /** per-server 캐시 볼륨 prefix — 실제 볼륨은 `${cacheVolume}-${serverId}` (상호 오염 차단) */
    cacheVolume: string;
    memory: string;
    pidsLimit: number;
    /** CPU 상한 (CPU DoS 방어) */
    cpus: string;
    user: string;
    /** read-only rootfs + tmpfs (기본 on — 일부 서버가 home 외 쓰기 시 깨지면 MCP_SANDBOX_READONLY=false 로 해제) */
    readonly: boolean;
    /**
     * 컨테이너 라벨(openmake.pid)에 새길 소유 프로세스 pid — 부팅 고아 스윕
     * (sandbox-bootstrap reapOrphanSandboxContainers)의 생존 판정 기준.
     */
    ownerPid: number;
    /** docker 접속처(DOCKER_HOST). macOS 의 전용 Colima 처럼 기본 컨텍스트가 아닌 데몬을 쓸 때 설치기가 .env 에 적는다. */
    dockerHost?: string;
    /** 사용자 소유 서버를 egress 프록시 경유로 실행할지(MCP_SANDBOX_USER_EGRESS, 모든 환경 기본 true). */
    userEgress: boolean;
    /** egress 프록시가 보장된 뒤 호출자(sandbox-egress)가 넣는 값 — 없으면 egress 대상 서버는 거부한다. */
    egress?: { network: string; proxyUrl: string };
}

/** MCP 샌드박스 컨테이너 식별 라벨 — ⚠️ task-sandbox(영속)·artifact-exec 와 절대 겹치면 안 됨 */
export const MCP_SANDBOX_ROLE_LABEL = 'openmake.role=mcp-sandbox';
export const MCP_SANDBOX_PID_LABEL_KEY = 'openmake.pid';
/** 설치를 마치려고 상한을 올려 띄운 컨테이너 — 끝났는지 확인하고 없앨 때 찾는다(install-recovery) */
export const MCP_SANDBOX_INSTALLING_LABEL = 'openmake.installing=true';

// docker 경로 해석은 Base 유틸(utils/docker-path)로 옮겼다 — 아티팩트 실행·보고서 내보내기도 같은 것을 쓴다 (2026-09-19).
import { resolveDocker } from '../../utils/docker-path';
import { boolEnvDefault } from '../../config/secure-defaults';
import { isControlEnvKey, isHostCliEnvKey } from '../../security/spawn-env-policy';
import { MCP_SANDBOX_BUNDLES } from '../../config/mcp-sandbox-bundles';
import { MCP_TELEMETRY_OPT_OUT_ENV } from '../../config/mcp-telemetry-opt-out';
import {
    expandPluginDataVar, expandPluginRootVar, PLUGIN_VAR_UNSUPPORTED_CODE, unsupportedPluginVars, usesPluginDataVar,
} from '../../runtime-ports/plugin-path-vars';
import { sandboxResourceLimits } from './sandbox-browser';
import { needsPlaywrightBrowser, playwrightBrowsersFromEnv, wrapWithPlaywrightInstall } from './sandbox-playwright';
import { wrapWithSelfNpxLink } from './sandbox-self-npx';
export { resolveDocker };

/** 사용자 MCP 서버를 격리할 수 없을 때의 거부 문구 (W3 S2·E1 — 환경 무관). */
export const MCP_SANDBOX_REQUIRED_MESSAGE = '사용자 MCP 서버는 격리 없이 실행하지 않습니다 — MCP_SANDBOX_ENABLED 와 Docker 를 확인하세요(관리자 전역 서버만 비격리 허용)';
/** 위 거부의 오류 code — lifecycle-supervisor 가 감사 기록(mcp_server.spawn_refused) 판별에 쓴다. */
export const MCP_SANDBOX_REQUIRED_CODE = 'MCP_SANDBOX_REQUIRED';
/** 사용자 MCP 서버를 egress 프록시 없이 실행하지 않을 때의 거부 문구·code (사용자 MCP 서버 실행 격리 보강, 2026-11-08 점검). */
export const MCP_SANDBOX_EGRESS_REQUIRED_MESSAGE = '사용자 MCP 서버는 egress 프록시 없이 실행하지 않습니다 — MCP_SANDBOX_USER_EGRESS 와 egress 프록시 이미지(infra/egress-proxy)·Docker 를 확인하세요';
export const MCP_SANDBOX_EGRESS_REQUIRED_CODE = 'MCP_SANDBOX_EGRESS_REQUIRED';

/** 컨테이너 안 서버별 캐시 볼륨 마운트 지점 — 쓰기 가능하고 재기동해도 남는 유일한 자리(rootfs 는 read-only). 깨진 캐시 정리(runner-cache-repair)도 같은 자리에 붙인다. */
export const SANDBOX_CACHE_DIR = '/home/node/.cache';
const CACHE_DIR = SANDBOX_CACHE_DIR;
/** 컨테이너 안 플러그인 데이터 디렉토리(`${CLAUDE_PLUGIN_DATA}`) — 서버별 캐시 볼륨이라 쓰기 가능하고 재기동해도 남는다. */
const PLUGIN_DATA_DIR = `${CACHE_DIR}/plugin-data`;
/**
 * 서버의 홈이자 작업 디렉토리 — 서버별 캐시 볼륨 안이라 쓰기 가능하고 재기동해도 남는다.
 * 종전 홈(/home/node)은 read-only rootfs 라 홈이나 작업 디렉토리에 자기 폴더를 만드는 서버가 기동하자마자
 * 죽었다(2026-12-08 운영: agentic-qe 가 작업 디렉토리에 `.agentic-qe` 를 만들다 ENOENT).
 */
export const SANDBOX_SERVER_HOME = `${CACHE_DIR}/home`;
/**
 * 서버 홈을 만들고 그 안에서 원래 명령을 exec 한다. `~/.cache` 는 종전과 같은 캐시 볼륨 뿌리를 가리키게 해
 * (XDG_CACHE_HOME 을 안 보는 도구도) 이미 받아 둔 브라우저·패키지를 그대로 쓴다. 준비가 실패해도 서버는 띄운다
 * (종전 작업 디렉토리에서 — 종전과 같은 실패로 드러난다).
 */
export const SANDBOX_HOME_SETUP_SCRIPT =
    'mkdir -p "$HOME" && cd "$HOME" && { [ -e .cache ] || [ -L .cache ] || ln -s .. .cache; }; exec "$@"';

/** 환경에서 SandboxConfig 조립 (No-Hardcoding — env override). */
export function defaultSandboxConfig(): SandboxConfig {
    // 미설정이면 ON(W3) — 끄려면 false 명시. NODE_ENV 가 development·test 일 때만 기본 OFF.
    const enabled = boolEnvDefault(process.env.MCP_SANDBOX_ENABLED, true);
    const dockerPath = enabled ? resolveDocker(process.env.MCP_SANDBOX_DOCKER_PATH || 'docker') : null;
    return {
        enabled,
        dockerPath,
        image: process.env.MCP_SANDBOX_IMAGE || 'openmake-mcp-runtime:latest',
        cacheVolume: process.env.MCP_SANDBOX_CACHE_VOLUME || 'openmake-mcp-cache',
        memory: process.env.MCP_SANDBOX_MEMORY || '512m',
        pidsLimit: Number(process.env.MCP_SANDBOX_PIDS_LIMIT) || 256,
        cpus: process.env.MCP_SANDBOX_CPUS || '1.0',
        user: process.env.MCP_SANDBOX_USER || '1000:1000',
        // E3: read-only rootfs 기본 on — 끄려면 MCP_SANDBOX_READONLY=false 명시.
        readonly: process.env.MCP_SANDBOX_READONLY !== 'false',
        ownerPid: process.pid,
        dockerHost: process.env.DOCKER_HOST || undefined,
        userEgress: process.env.MCP_SANDBOX_USER_EGRESS !== 'false',
    };
}

/**
 * PURE: 유효 네트워크 — none 은 none, 사용자 소유 서버의 full·host·미지정은 userEgress 면 egress(아니면 bridge),
 * 관리자가 bridge 를 허용한 사용자 서버는 bridge.
 * 전역 서버는 bridge(전역 host 는 buildSandboxedCommand 가 먼저 비격리로 돌려보낸다).
 */
export function effectiveNetwork(
    input: Pick<SandboxInput, 'network' | 'ownerScope' | 'bridgeAllowed'>,
    cfg: Pick<SandboxConfig, 'userEgress'>,
): EffectiveSandboxNetwork {
    if (input.network === 'none') return 'none';
    if (input.ownerScope === 'user') return input.bridgeAllowed === true || !cfg.userEgress ? 'bridge' : 'egress';
    return 'bridge';
}

/** 컨테이너 안 프로세스가 따르는 표준 프록시 env — 값은 프록시 컨테이너 이름·포트뿐이라 argv 에 실어도 무해. */
function egressProxyEnvArgs(proxyUrl: string): string[] {
    return ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']
        .flatMap((k) => ['-e', `${k}=${proxyUrl}`])
        // 컨테이너 안 loopback(예: browser-use 가 띄운 Chrome 의 CDP)은 프록시를 거치지 않는다 —
        // NO_PROXY 가 없으면 127.0.0.1 접속까지 egress 프록시로 가서 거절된다(2026-12-27 운영 실측).
        .concat('-e', 'NO_PROXY=localhost,127.0.0.1,::1', '-e', 'no_proxy=localhost,127.0.0.1,::1')
        .concat('-e', 'NODE_USE_ENV_PROXY=1');
}

/** docker 볼륨/식별자 안전화. */
function sanitizeId(id: string): string {
    return id.replace(/[^A-Za-z0-9._-]/g, '_') || 'unknown';
}

/** 컨테이너 내 127.0.0.1/localhost → host.docker.internal (내부 서비스 접속 보정). */
const LOOPBACK_RE = /\b(?:127\.0\.0\.1|localhost)\b/g;
/** loopback 참조 여부 검사용 (non-global — .test() 상태 누적 방지). */
const LOOPBACK_TEST = /(?:127\.0\.0\.1|localhost)/;
export function rewriteLoopback(s: string): string {
    return s.replace(LOOPBACK_RE, 'host.docker.internal');
}

/**
 * E3: 사용자 소유 서버는 loopback 을 치환하지 않는다 — 그 localhost 는 컨테이너 자신이라 호스트에 닿지 않는다
 * (런타임이 host.docker.internal 을 기본 해석하는 플랫폼에서도 fail-closed). 관리자 전역 서버만 종전 치환.
 */
function loopbackRewriter(input: SandboxInput): (s: string) => string {
    return input.ownerScope === 'user' ? (s) => s : rewriteLoopback;
}

/**
 * PURE: 컨테이너에 전달할 env 값 조립 (loopback 치환 적용).
 * buildDockerArgs 가 `-e KEY`(이름만) 를 넣으므로, 실제 값은 이 결과를 docker 프로세스의
 * spawn env 로 넘겨야 컨테이너까지 도달한다. docker CLI 자신이 읽는 키(HOME 등)는 여기 넣지 않는다 —
 * buildDockerArgs 가 값까지 인자로 넣어 컨테이너에만 준다.
 */
export function buildSandboxedEnv(input: SandboxInput): Record<string, string> {
    return Object.fromEntries(Object.entries(containerEnv(input)).filter(([k]) => !isHostCliEnvKey(k)));
}

/** 컨테이너 안에서 서버가 볼 env 값 전체 */
function containerEnv(input: SandboxInput): Record<string, string> {
    const toContainer = containerValue(input);
    return Object.fromEntries(Object.entries(serverEnv(input)).map(([k, v]) => [k, toContainer(String(v))]));
}

/** 값 하나를 컨테이너 안 값으로 — loopback 치환, `${CLAUDE_PLUGIN_DATA}`·(동봉 파일이 있을 때) `${CLAUDE_PLUGIN_ROOT}` 를 컨테이너 경로로 */
function containerValue(input: SandboxInput): (s: string) => string {
    const rewrite = loopbackRewriter(input);
    return (s) => {
        const data = expandPluginDataVar(rewrite(s), PLUGIN_DATA_DIR);
        return input.bundleDir ? expandPluginRootVar(data, MCP_SANDBOX_BUNDLES.CONTAINER_DIR) : data;
    };
}

/**
 * 서버 설정의 env 중 docker CLI 가 읽는 키(DOCKER_HOST·DOCKER_CONTEXT·DOCKER_TLS_VERIFY …)를 뺀 것.
 * 이 env 는 컨테이너에 가기 전에 호스트의 docker 프로세스를 거친다 — 서버 설정이 그 키를 주면
 * docker 가 다른 데몬·컨텍스트로 접속한다. 컨테이너 안의 서버가 쓸 일도 없으므로 버린다.
 * 그 밖의 제어 키(NODE_OPTIONS·LD_*·PATH 등, spawn-env-policy — DOCKER_* 포함)도 함께 버린다.
 */
function serverEnv(input: SandboxInput): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input.env ?? {})) {
        if (!isControlEnvKey(k)) out[k] = v;
    }
    return out;
}

/** PURE: 서버별 캐시 볼륨 이름 — 만들 때(buildDockerArgs)와 지울 때(removeSandboxCacheVolume)가 같은 규칙을 쓴다. */
export function sandboxCacheVolumeName(serverId: string, cacheVolumePrefix: string): string {
    return `${cacheVolumePrefix}-${sanitizeId(serverId)}`;
}

/**
 * PURE: 어느 시작이 띄운 컨테이너인지 적는 라벨 — 붙일 때(buildDockerArgs)와 찾을 때(install-recovery)가 같은 규칙을 쓴다.
 * 여러 사용자가 같은 서버를 쓰면 서버 ID 로는 누구의 컨테이너인지 모른다.
 */
export function sandboxStartLabel(startId: string): string {
    return `openmake.startId=${sanitizeId(startId)}`;
}

/** PURE: docker run 인자 조립 (유닛테스트 대상). */
export function buildDockerArgs(input: SandboxInput, cfg: SandboxConfig): string[] {
    const effective = effectiveNetwork(input, cfg);
    const egress = effective === 'egress' ? cfg.egress : undefined;
    if (effective === 'egress' && !egress) {
        // fail-closed: egress 대상인데 프록시가 보장되지 않았으면 bridge 로 내려가지 않는다.
        throw Object.assign(new Error(MCP_SANDBOX_EGRESS_REQUIRED_MESSAGE), { code: MCP_SANDBOX_EGRESS_REQUIRED_CODE });
    }
    const net = egress ? egress.network : effective;
    // per-server 캐시 볼륨 — 컨테이너 간 캐시(공급망) 상호 오염 차단.
    const cacheVol = sandboxCacheVolumeName(input.serverId, cfg.cacheVolume);
    // 내부 서비스(127.0.0.1/localhost) 를 참조하는 서버에만 host.docker.internal 부여 —
    // 그 외 서버가 호스트 내부 서비스에 도달하는 over-grant 차단.
    // E9: 사용자 소유 서버는 loopback 을 참조해도 host-gateway 를 주지 않는다(관리자 전역 서버만).
    const referencesLoopback = LOOPBACK_TEST.test(
        [input.command, ...input.args.map(String), ...Object.values(input.env ?? {}).map(String)].join(' '),
    );
    const a: string[] = ['run', '--rm', '-i', '--init'];
    a.push('--network', net);
    a.push('--cap-drop', 'ALL', '--security-opt', 'no-new-privileges');
    // --memory-swap = --memory 로 swap 차단(미설정 시 swap 으로 메모리 상한 우회 가능).
    const limits = sandboxResourceLimits(input, cfg);
    a.push('--pids-limit', String(limits.pidsLimit), '--memory', limits.memory, '--memory-swap', limits.memory, '--cpus', cfg.cpus);
    a.push('--user', cfg.user);
    // 고아 식별 라벨 — 소유 프로세스가 죽은 컨테이너를 부팅 스윕이 결정적으로 판정한다
    // (실사례: SIGKILL 이 docker CLI 만 죽이고 stdin EOF 를 무시하는 서버가 컨테이너로 잔존).
    a.push('--label', MCP_SANDBOX_ROLE_LABEL);
    a.push('--label', `${MCP_SANDBOX_PID_LABEL_KEY}=${cfg.ownerPid}`);
    a.push('--label', `openmake.serverId=${sanitizeId(input.serverId)}`);
    if (input.startId) a.push('--label', sandboxStartLabel(input.startId));
    if (input.installing) a.push('--label', MCP_SANDBOX_INSTALLING_LABEL);
    if (cfg.readonly) a.push('--read-only', '--tmpfs', '/tmp:rw,exec', '--tmpfs', '/run:rw');
    a.push('-v', `${cacheVol}:/home/node/.cache`);
    // 동봉 파일 — 읽기 전용 bind. `--mount` 는 원본이 없으면 만들지 않고 실패한다(-v 와 달리)
    if (input.bundleDir) a.push('--mount', `type=bind,source=${input.bundleDir},target=${MCP_SANDBOX_BUNDLES.CONTAINER_DIR},readonly`);
    if (input.ownerScope !== 'user' && referencesLoopback) a.push('--add-host', 'host.docker.internal:host-gateway');
    a.push('-w', '/home/node');
    // 홈은 볼륨 안의 쓰기 가능한 자리, 캐시는 종전 그대로 볼륨 뿌리(SANDBOX_HOME_SETUP_SCRIPT 가 디렉토리를 만든다).
    a.push('-e', `HOME=${SANDBOX_SERVER_HOME}`);
    a.push('-e', `XDG_CACHE_HOME=${CACHE_DIR}`);
    a.push('-e', `NPM_CONFIG_CACHE=${CACHE_DIR}/npm`);
    a.push('-e', `UV_CACHE_DIR=${CACHE_DIR}/uv`);
    // uvx 는 도구 venv 를 UV_CACHE_DIR 이 아니라 ~/.local/share/uv/tools 에 만든다 —
    // readonly rootfs 에서 "Could not create temporary file (os error 30)" 로 전멸
    // (2026-09-01 운영 실측: uvx 서버 2종만 실패, npx 계열은 전부 생존). 캐시 볼륨으로
    // 재지정하면 readonly 호환 + 재spawn 시 도구 venv 재사용(설치 생략) 이득도 있다.
    a.push('-e', `UV_TOOL_DIR=${CACHE_DIR}/uv-tools`);
    // 사용 통계 전송은 끄고 시작한다 — 서버 env 보다 앞에 두어, 서버 설정이 같은 키를 주면 그 값이 이긴다.
    for (const [k, v] of Object.entries(MCP_TELEMETRY_OPT_OUT_ENV)) a.push('-e', `${k}=${v}`);
    // 서버 config.env 만 컨테이너에 주입 (호스트 env 미상속).
    // 🔒 값은 인자에 넣지 않는다 — `-e KEY`(이름만) 형태면 docker 가 호출 프로세스의 env 에서
    //    값을 읽어 컨테이너로 전달하므로, `ps` 로 읽히는 커맨드라인에 비밀이 남지 않는다.
    //    값 자체는 buildSandboxedEnv() 가 돌려주고 호출자가 spawn env 로 넘긴다.
    //    docker CLI 자신이 읽는 키(HOME·XDG_* 등)만 값까지 적는다 — 이름만 주려면 호스트의 docker 프로세스 env 를 덮어야 한다.
    for (const [k, v] of Object.entries(containerEnv(input))) {
        a.push('-e', isHostCliEnvKey(k) ? `${k}=${v}` : k);
    }
    // 프록시 env 는 서버 env 뒤에 — 서버 config 의 *_PROXY 는 제어 키라 이미 빠졌고, 런타임 값만 유효하다.
    if (egress) a.push(...egressProxyEnvArgs(egress.proxyUrl));
    a.push(cfg.image);
    // 서버 홈 준비 후 원래 명령(아래 래핑 포함)을 exec — 프로세스 구조는 종전과 같다(sh 는 exec 로 사라진다).
    a.push('sh', '-c', SANDBOX_HOME_SETUP_SCRIPT, 'sh');
    const toContainer = containerValue(input);
    const command = toContainer(input.command);
    const args = input.args.map((x) => toContainer(String(x)));
    if (usesPluginDataVar(spawnValues(input))) {
        // 데이터 디렉토리를 먼저 만든다 — npx --prefix 는 없는 디렉토리면 ENOENT 로 끝난다.
        a.push('sh', '-c', 'mkdir -p "$1" && shift && exec "$@"', 'sh', PLUGIN_DATA_DIR);
    }
    if (needsPlaywrightBrowser(input)) {
        // 브라우저 MCP 서버 — 스폰 전 Playwright 브라우저 설치와 원래 서버 실행(sandbox-playwright).
        const browsers = playwrightBrowsersFromEnv(input.env);
        a.push(...wrapWithPlaywrightInstall(command, args, browsers.length > 0 ? browsers : undefined));
    } else {
        // 도구 안에서 자기 패키지를 npx 로 다시 부르는 서버는 설치본을 이어 준 뒤 띄운다(sandbox-self-npx).
        a.push(...(wrapWithSelfNpxLink(command, args) ?? [command, ...args]));
    }
    return a;
}

/** 플러그인 변수 검사 대상 — 실행 명령·인자·env 값 */
function spawnValues(input: SandboxInput): string[] {
    return [input.command, ...input.args.map(String), ...Object.values(input.env ?? {}).map(String)];
}

/**
 * 값을 줄 수 없는 플러그인 변수가 남아 있으면 이름을 밝혀 거절한다(글자 그대로 실행하면 원인 없이 죽는다).
 * 데이터 폴더는 격리할 때만, 플러그인 폴더는 격리하고 동봉 파일을 펼쳤을 때만 준다.
 */
function assertPluginVarsResolvable(input: SandboxInput, sandboxed: boolean): void {
    const names = unsupportedPluginVars(spawnValues(input), { data: sandboxed, root: sandboxed && !!input.bundleDir });
    if (names.length > 0) throw new Error(`${PLUGIN_VAR_UNSUPPORTED_CODE}: ${names.join(', ')}`);
}

/**
 * 외부 MCP stdio command 를 docker run 으로 감싼다. 게이트 미충족 시 원본 그대로(no-op).
 * sandboxed=true 이면 인자엔 `-e KEY`(이름만) 가 들어가므로, 호출자는 반환된 `env` 를
 * StdioClientTransport env 로 넘겨야 한다(값이 docker 프로세스를 거쳐 컨테이너에 전달됨).
 */
export function buildSandboxedCommand(input: SandboxInput, cfg: SandboxConfig = defaultSandboxConfig()): SandboxResult {
    // W3 S2·E1: 사용자 소유 서버는 환경과 무관하게 격리 없이 돌리지 않는다 — 샌드박스 꺼짐·docker 부재면 거부,
    // network='host' opt-out 도 무시하고 격리한다. 관리자 전역 서버(global)는 아래 종전 판정.
    const userOwned = input.ownerScope === 'user';
    // 동봉 파일(저장소 코드)은 어떤 서버든 격리 없이 실행하지 않는다 — 호스트 실행 opt-out 도 받지 않는다
    if (input.bundleDir && (!cfg.enabled || !cfg.dockerPath || (input.network === 'host' && !userOwned))) {
        throw Object.assign(new Error(MCP_SANDBOX_REQUIRED_MESSAGE), { code: MCP_SANDBOX_REQUIRED_CODE });
    }
    assertPluginVarsResolvable(input, cfg.enabled && (userOwned || input.network !== 'host'));
    if (userOwned && (!cfg.enabled || !cfg.dockerPath)) {
        throw Object.assign(new Error(MCP_SANDBOX_REQUIRED_MESSAGE), { code: MCP_SANDBOX_REQUIRED_CODE });
    }
    // per-server opt-out — 호스트 설치 바이너리 의존 등으로 컨테이너 미동작인 신뢰 서버는
    // sandbox_network='host' 로 비격리 호스트 실행 (플래그 ON 여부와 무관).
    if (input.network === 'host' && !userOwned) return { command: input.command, args: input.args, sandboxed: false };
    if (!cfg.enabled) return { command: input.command, args: input.args, sandboxed: false };
    if (!cfg.dockerPath) {
        // fail-closed: 샌드박스가 명시적으로 활성(cfg.enabled)인데 docker 가 없으면 비격리로 조용히
        // 실행하지 않고 spawn 을 거부한다. 격리를 요구한 서버를 unsandboxed 로 돌리는 fail-open 은
        // "격리했다"는 오인을 준다. host 네트워크 opt-out(신뢰 서버)은 위에서 이미 통과했고,
        // 비격리가 필요하면 MCP_SANDBOX_ENABLED=false 또는 서버별 sandbox_network='host' 로 명시한다.
        // (throw 는 external-client.connect 의 catch 에서 연결 error 로 처리 — 서버 크래시 아님)
        throw new Error('MCP 샌드박스가 활성화(MCP_SANDBOX_ENABLED)됐으나 docker 바이너리를 찾을 수 없습니다. 비격리 실행을 거부합니다 — Docker 설치/실행을 확인하거나 sandbox_network=host 로 opt-out 하세요.');
    }
    const dockerArgs = buildDockerArgs(input, cfg);
    // DOCKER_HOST 는 docker 프로세스까지만 간다 — 인자에는 `-e KEY` 로 이름을 준 변수만 있으므로 컨테이너에는 들어가지 않는다.
    // 서버 설정의 DOCKER_* 는 buildSandboxedEnv 가 이미 버렸다 — 접속처는 호스트만 정한다.
    const env = { ...buildSandboxedEnv(input), ...(cfg.dockerHost ? { DOCKER_HOST: cfg.dockerHost } : {}) };
    return { command: cfg.dockerPath, args: dockerArgs, sandboxed: true, env, network: effectiveNetwork(input, cfg) };
}
