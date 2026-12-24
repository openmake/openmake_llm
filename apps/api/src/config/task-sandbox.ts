/**
 * Task 샌드박스 설정 (Manus화 Phase 1 / C1) — No-Hardcoding L1/L2 외부화.
 *
 * 영속 task 샌드박스(services/task-sandbox)가 참조하는 모든 상수. 전부 env 오버라이드.
 * ⚠️ TASK_SANDBOX_ENABLED 기본 OFF — 운영 활성화는 사용자 직접(요청경로 미연결 상태로 머지).
 *
 * @module config/task-sandbox
 */
import { boolEnvDefault } from './secure-defaults';

/** 컨테이너 네트워크 정책. C1 은 none 출발, restricted(allowlist) fast-follow. full 미허용. */
export type TaskSandboxNetwork = 'none' | 'restricted';

/**
 * 도구 호출 승인 정책 (HITL 게이트). 판정 규칙은 config/tool-policy `policyRequiresApproval` 과 approval-gate `requiresApproval`.
 * - all: 제어 등급(계획·종료 등)을 뺀 모든 도구 호출에 사용자 승인 필요 (가장 안전, 기본값).
 * - high-risk: 고위험 도구(셸·파이썬·브라우저·파일 삭제) + 외부 MCP 서버 도구 + 자격증명·지시 파일 쓰기만 승인.
 * - none: 승인 없이 자동 실행 (빠름, 위험↑). 외부 MCP 서버 도구·자격증명·지시 파일 쓰기는 거절(approval-floor).
 * 화면 설명(웹 composer.approvalMode.*Hint)은 __tests__/web/approval-mode-hints.test.ts 가 판정과 대조한다.
 */
export type TaskSandboxApprovalPolicy = 'all' | 'high-risk' | 'none';

const APPROVAL_POLICIES: readonly TaskSandboxApprovalPolicy[] = ['all', 'high-risk', 'none'];
/** 스키마 검증이 없는 입력(WS)의 승인 정책 — 모르는 값이면 undefined(서버 기본값) */
export const parseTaskApprovalPolicy = (value: unknown): TaskSandboxApprovalPolicy | undefined => APPROVAL_POLICIES.find((p) => p === value);

/** 입력 첨부 파일이 기록되는 workspace 하위 디렉토리 (에이전트 안내 프롬프트와 공유되는 경로 계약). */
export const TASK_UPLOAD_DIR = 'uploads';

function intEnv(raw: string | undefined, def: number): number {
    const n = parseInt(raw ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : def;
}

export interface TaskSandboxConfig {
    /** 마스터 게이트 (기본 OFF). */
    enabled: boolean;
    /** docker 바이너리 경로(또는 'docker'). */
    dockerPath: string;
    /** task 런타임 이미지 (infra/task-runtime). */
    image: string;
    /** 호스트 workspace 루트 — task별 하위 디렉토리 생성. */
    workspaceRoot: string;
    /** 동시 활성 컨테이너 상한. */
    maxConcurrent: number;
    /** 네트워크 정책. */
    network: TaskSandboxNetwork;
    /** restricted 시 egress 허용 도메인(쉼표구분). */
    networkAllowlist: string[];
    /** 컨테이너 메모리 상한(docker --memory 표기). */
    memory: string;
    /** 공유 브라우저 데몬 컨테이너의 메모리 상한 — TASK_SANDBOX_BROWSER_MEMORY, 비우면 memory 와 같다. */
    browserMemory: string;
    /** CPU 상한(docker --cpus). */
    cpus: string;
    /** pids 상한. */
    pidsLimit: number;
    /** 컨테이너 유저(uid:gid). */
    user: string;
    /** 단일 명령(exec) timeout(ms). */
    execTimeoutMs: number;
    /** exec stdout/stderr 캡처 상한 — 디코드된 글자 수(UTF-16 단위). 한글이면 실제 바이트는 최대 3배. */
    outputCap: number;
    /** workspace 디스크 쿼터(byte) — 초과 시 정리/거절. */
    workspaceQuota: number;
    /** 도구 호출 승인 정책 (기본 all — 전부 승인). */
    approvalPolicy: TaskSandboxApprovalPolicy;
    /** 로컬 브리지 실행 시 true — 코드 실행(bash/python_execute)을 디바이스가 자체 확인하므로
     *  서버측 승인을 skip 해 이중 프롬프트를 없앤다(executor-select 에서 주입). */
    deviceGatesShell?: boolean;
    /** 내부 전용 실행(config/internal-only-policy) — 이 실행에만 붙는 값. 외부 모델·외부 도구를 쓰지 않는다. */
    internalOnly?: boolean;
    /** 승인 대기 timeout(ms) — 초과 시 자동 거절(작업 일시정지 해제). */
    approvalTimeoutMs: number;
    /** 완료 task workspace 보존 TTL(ms) — 초과한 workspace 디렉토리는 정리 스윕이 삭제. */
    workspaceTtlMs: number;
    /**
     * 브라우저 도구 활성 여부(기본 true). 메인 샌드박스는 항상 TASK_SANDBOX_NETWORK(기본 none)이고,
     * browser 만 작업마다 하나인 별도 컨테이너(browserNetwork)에서 실행 — bash/python 은 인터넷 미접근.
     */
    browserEnabled: boolean;
    /**
     * 로그인 유지(기본 false). ON 이면 공유 브라우저가 내려갔다 다시 열려도 storageState(쿠키·localStorage)를 되살린다.
     * 상태는 작업 폴더 밖 비공개 폴더에 둔다(services/task-sandbox/browser-login-state) — 작업 공간과 수명이 같다.
     */
    browserPersist: boolean;
    /** 공유 브라우저 컨테이너의 네트워크(기본 bridge — 브라우저는 인터넷 필요). egress 프록시 ON 시 무시. */
    browserNetwork: string;
    /**
     * 브라우저 egress 프록시(네트워크 레벨 도메인 allowlist) 활성 여부(운영 기본 ON(W3), dev/test 기본 OFF).
     * ON 시 브라우저 컨테이너는 internal 망(인터넷 차단)에만 연결되고 프록시 통해서만 allowlist 도메인에 도달.
     * 외부 출시 전 권장. bash/python 은 network=none 이라 무관.
     */
    egressProxyEnabled: boolean;
    /** egress 프록시 허용 도메인(쉼표/배열). 비면 egressPublicWhenEmpty 에 따라 public 모드 또는 전부 거부. */
    egressAllowlist: string[];
    /** 허용 목록이 비었을 때 public 모드(도메인 제한 없음, 사설망·메타데이터·포트만 차단)로 둘지(기본 true). false 면 전부 거부. */
    egressPublicWhenEmpty: boolean;
    /** egress 프록시 이미지(infra/egress-proxy). */
    egressProxyImage: string;
    /** internal Docker 네트워크 이름(브라우저 컨테이너 인터넷 차단망). */
    egressNetwork: string;
    /** egress 프록시 컨테이너 이름. */
    egressProxyContainer: string;
    /** egress 프록시 포트. */
    egressProxyPort: number;
    /** egress 프록시 컨테이너의 메모리(스왑도 같은 값으로 막는다)·프로세스 수 상한 — 작업이 연결을 쏟아부어도 호스트로 번지지 않게. */
    egressProxyMemory: string;
    egressProxyPidsLimit: number;
    /** egress 프록시가 연결을 허용하는 목적지 포트. 허용 도메인이라도 이 밖의 포트는 거절한다. */
    egressAllowedPorts: number[];
    /** 새로 띄운 egress 프록시가 listen 할 때까지 기다리는 상한(ms). 넘기면 보장 실패(fail-closed). */
    egressReadyTimeoutMs: number;
    /**
     * egress internal 망을 gateway isolated 로 만든다(브리지에 주소를 주지 않아 컨테이너→호스트 경로가 없다, Docker 28+).
     * 미지원 데몬은 경고 뒤 종전 internal 망. 기본 true — 끄려면 TASK_SANDBOX_EGRESS_GATEWAY_ISOLATED=false.
     */
    egressGatewayIsolated: boolean;
    /**
     * 코드 작업 diff 캡처(openmake_code v1) 활성 여부(기본 true — 샌드박스 ON 일 때만 유효).
     * ON: 실행 시작 시 workspace 를 git baseline 으로 스냅샷하고, 완료 시 에이전트 변경분을
     * `git diff` 로 캡처해 step_type='diff' 스텝으로 영속화한다(빈 diff 는 미기록). fail-open.
     */
    codeDiffEnabled: boolean;
    /**
     * 샌드박스 활성 시 샌드박스 도구와 함께 LLM 에 노출할 비-샌드박스(내장 MCP) 도구 화이트리스트(이름).
     * 전체 MCP 카탈로그(~150 도구)는 vLLM 문법 컴파일 폭주를 유발하므로 제외하되,
     * 샌드박스로 대체 불가한 소수 고가치 도구(예: web_search)만 선별 노출.
     * 비면 샌드박스 도구만 노출(순수 Manus). 기본 web_search. (이미지·음성·영상 생성은 2026-09-12 부터 채팅 오케스트레이터 전용 — 작업 도구 없음)
     * ⚠️ 이 도구들은 격리 컨테이너가 아닌 호스트(API 프로세스)에서 실행된다 — HITL 승인
     * 게이트는 task 도구와 동일하게 적용되지만(AgentTaskService 디스패치), 그래도
     * FS/셸 변경이 없는 조회류(web_search 등)만 등록할 것. 위험 도구 금지.
     */
    extraTools: string[];
    /**
     * workspace 파일 쓰기를 호스트가 아니라 컨테이너 안에서(`docker exec`) 한다.
     * macOS 의 Colima(virtiofs)는 컨테이너가 방금 본 파일을 호스트가 덮어쓰면 약 1초 동안 예전 크기로 읽는다 —
     * 컨테이너 안에서 쓰면 컨테이너도 호스트도 곧바로 정확히 읽는다. 기본: 전용 Colima 를 쓰는 호스트에서만 켠다.
     */
    writeViaContainer?: boolean;
}

/** PURE: writeViaContainer 기본값 — TASK_SANDBOX_WRITE_VIA_CONTAINER 가 있으면 그 값, 없으면 docker 접속처가 Colima 인지. */
export function resolveWriteViaContainer(env: Record<string, string | undefined>): boolean {
    const v = env.TASK_SANDBOX_WRITE_VIA_CONTAINER;
    if (v === 'true') return true;
    if (v === 'false') return false;
    const colimaHome = env.COLIMA_HOME?.replace(/\/$/, '');
    if (colimaHome && env.DOCKER_HOST === `unix://${colimaHome}/openmake/docker.sock`) return true;
    return /^unix:\/\/.*\/\.colima\//.test(env.DOCKER_HOST ?? '');
}

export function getTaskSandboxConfig(): TaskSandboxConfig {
    const net = process.env.TASK_SANDBOX_NETWORK === 'restricted' ? 'restricted' : 'none';
    const policyRaw = process.env.TASK_SANDBOX_APPROVAL_POLICY;
    const approvalPolicy: TaskSandboxApprovalPolicy =
        policyRaw === 'none' || policyRaw === 'high-risk' ? policyRaw : 'all';
    const memory = process.env.TASK_SANDBOX_MEMORY || '1g';
    return {
        enabled: process.env.TASK_SANDBOX_ENABLED === 'true',
        dockerPath: process.env.TASK_SANDBOX_DOCKER_PATH || 'docker',
        image: process.env.TASK_SANDBOX_IMAGE || 'openmake-task-runtime:latest',
        workspaceRoot: process.env.TASK_SANDBOX_ROOT || '/tmp/openmake-task-workspaces',
        maxConcurrent: intEnv(process.env.TASK_SANDBOX_MAX_CONCURRENT, 8),
        network: net,
        networkAllowlist: (process.env.TASK_SANDBOX_NETWORK_ALLOWLIST || '')
            .split(',').map((s) => s.trim()).filter(Boolean),
        memory,
        browserMemory: process.env.TASK_SANDBOX_BROWSER_MEMORY?.trim() || memory,
        cpus: process.env.TASK_SANDBOX_CPUS || '1.0',
        pidsLimit: intEnv(process.env.TASK_SANDBOX_PIDS_LIMIT, 512),
        user: process.env.TASK_SANDBOX_USER || '1000:1000',
        execTimeoutMs: intEnv(process.env.TASK_SANDBOX_EXEC_TIMEOUT_MS, 120_000),
        outputCap: intEnv(process.env.TASK_SANDBOX_OUTPUT_CAP, 256 * 1024),
        workspaceQuota: intEnv(process.env.TASK_SANDBOX_WORKSPACE_QUOTA, 512 * 1024 * 1024),
        approvalPolicy,
        approvalTimeoutMs: intEnv(process.env.TASK_SANDBOX_APPROVAL_TIMEOUT_MS, 30 * 60_000),
        workspaceTtlMs: intEnv(process.env.TASK_SANDBOX_WORKSPACE_TTL_MS, 24 * 60 * 60_000),
        browserEnabled: process.env.TASK_SANDBOX_BROWSER_ENABLED !== 'false',
        browserPersist: process.env.TASK_SANDBOX_BROWSER_PERSIST === 'true',
        browserNetwork: process.env.TASK_SANDBOX_BROWSER_NETWORK || 'bridge',
        egressProxyEnabled: boolEnvDefault(process.env.TASK_SANDBOX_EGRESS_PROXY_ENABLED, true),
        egressAllowlist: (process.env.TASK_SANDBOX_EGRESS_ALLOWLIST || '')
            .split(',').map((s) => s.trim()).filter(Boolean),
        egressPublicWhenEmpty: process.env.TASK_SANDBOX_EGRESS_PUBLIC_WHEN_EMPTY !== 'false',
        egressProxyImage: process.env.TASK_SANDBOX_EGRESS_PROXY_IMAGE || 'openmake-egress-proxy:latest',
        egressNetwork: process.env.TASK_SANDBOX_EGRESS_NETWORK || 'omk-egress-internal',
        egressProxyContainer: process.env.TASK_SANDBOX_EGRESS_PROXY_CONTAINER || 'omk-egress-proxy',
        egressProxyPort: intEnv(process.env.TASK_SANDBOX_EGRESS_PROXY_PORT, 8888),
        egressProxyMemory: process.env.TASK_SANDBOX_EGRESS_PROXY_MEMORY || '256m',
        egressProxyPidsLimit: intEnv(process.env.TASK_SANDBOX_EGRESS_PROXY_PIDS_LIMIT, 128),
        egressAllowedPorts: (process.env.TASK_SANDBOX_EGRESS_ALLOWED_PORTS || '80,443')
            .split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0 && n <= 65535),
        egressReadyTimeoutMs: intEnv(process.env.TASK_SANDBOX_EGRESS_READY_TIMEOUT_MS, 10_000),
        egressGatewayIsolated: process.env.TASK_SANDBOX_EGRESS_GATEWAY_ISOLATED !== 'false',
        codeDiffEnabled: process.env.TASK_SANDBOX_CODE_DIFF_ENABLED !== 'false',
        writeViaContainer: resolveWriteViaContainer(process.env),
        extraTools: (process.env.TASK_SANDBOX_EXTRA_TOOLS ?? 'web_search')
            .split(',').map((s) => s.trim()).filter(Boolean),
    };
}

/**
 * 샌드박스를 쓰기로 한 작업이 샌드박스를 받지 못했을 때의 처리 — notify: 알리고 진행(기본), fail: 작업을 실패로 끝냄, silent: 종전처럼 조용히 진행.
 *
 * 위험도별 정책(고위험 작업만 fail)은 두지 않는다 — 2026-11-25 보류 결정(하네스 v1.1 로드맵 P1 "위험도별 샌드박스 fail 정책").
 *   - 실측: 운영 기록 전체에서 sandbox_unavailable·sandbox_wait 스텝 0건, 최근 60일 작업 229건 전부 샌드박스 확보. 운영은 이미 fail.
 *   - "실행이 필요한 작업"은 생성 시점에 목표 문장으로만 가를 수 있다(첨부는 샌드박스가 없으면 fileContext 로 들어간다) —
 *     regex 분류기를 새로 둬야 하는데, 표본 0건으로는 오분류율을 잴 수 없고 오분류는 곧 조용한 notify(가짜 완료)다.
 *   - 보안 축의 위험은 이미 없다 — notify 에서도 셸 도구가 노출되지 않아 호스트 우회 실행 경로가 없다(tool-assembly).
 * 다시 검토할 조건: notify 를 쓰는 설치에서 sandbox_unavailable 가 실제로 쌓일 때. 그 스텝의 목표 문장으로 분류기를 재고 opt-in 값으로 넣는다.
 */
export type SandboxUnavailablePolicy = 'notify' | 'fail' | 'silent';

function nonNegIntEnv(raw: string | undefined, def: number): number {
    const n = parseInt(raw ?? '', 10);
    return Number.isFinite(n) && n >= 0 ? n : def;
}

/**
 * 샌드박스 생성 실패 처리(services/agent-task/sandbox-unavailable). 호출 때마다 env 를 읽는다.
 * 동시 상한(TASK_SANDBOX_MAX_CONCURRENT)에 걸린 것은 일시적이라 capacityWaitMs 동안 capacityWaitIntervalMs 간격으로 다시 시도한다
 * (0 이면 기다리지 않는다). 그래도 못 만들면 policy 대로 한다. silent 는 대기까지 끈다(종전 동작 전체).
 */
export function getSandboxUnavailableConfig(env: Record<string, string | undefined> = process.env): {
    policy: SandboxUnavailablePolicy; capacityWaitMs: number; capacityWaitIntervalMs: number;
} {
    const raw = env.TASK_SANDBOX_UNAVAILABLE_POLICY;
    return {
        policy: raw === 'fail' || raw === 'silent' ? raw : 'notify',
        capacityWaitMs: nonNegIntEnv(env.TASK_SANDBOX_CAPACITY_WAIT_MS, 60_000),
        capacityWaitIntervalMs: intEnv(env.TASK_SANDBOX_CAPACITY_WAIT_INTERVAL_MS, 3_000),
    };
}

/** 승인 미리보기 diff(F18 PR-2, 138) 크기 캡. 기본 켜짐(APPROVAL_PREVIEW_ENABLED=false 로 끔). */
export const APPROVAL_PREVIEW = {
    ENABLED: process.env.APPROVAL_PREVIEW_ENABLED !== 'false',
    /** 파일 내용 상한(chars) — 넘으면 미리보기 생략 */
    FILE_MAX_CHARS: parseInt(process.env.APPROVAL_PREVIEW_FILE_MAX_CHARS || '65536', 10),
    /** diff 상한(chars) — 넘으면 절단 표시 */
    DIFF_MAX_CHARS: parseInt(process.env.APPROVAL_PREVIEW_DIFF_MAX_CHARS || '32768', 10),
} as const;

/** 공유 브라우저의 화면과 넘겨받은 사용자의 입력 상한. 데몬·수명 설정은 config/agent-task-browser-web. */
export const BROWSER_SESSION = {
    /** 화면 크기 — 클릭 좌표 검증과 스크린샷의 기준 */
    VIEWPORT: { width: 1280, height: 800 },
    /** 스크린샷 JPEG 품질 */
    JPEG_QUALITY: 60,
    /** 한 번에 보낼 수 있는 글자 수 */
    TEXT_MAX: 2000,
    /** 한 번에 스크롤할 수 있는 거리(px) */
    SCROLL_MAX: 5000,
} as const;

/**
 * 브라우저 도구 목적지 검사 — goto 주소가 사설망·루프백·메타데이터로 해석되면 실행하지 않는다
 * (services/task-sandbox/browser-url-guard, 호스트 쪽 SSRF 가드와 같은 기준·같은 허용 예외).
 * TASK_SANDBOX_BROWSER_URL_GUARD=false 로 끈다.
 */
export const BROWSER_URL_GUARD_ENABLED = process.env.TASK_SANDBOX_BROWSER_URL_GUARD !== 'false';

/**
 * 브라우저 컨테이너에 넘기는 목적지 검사 설정(`-e` 값 목록) — 공유 브라우저 데몬(infra/task-runtime/browser-daemon.mjs)이
 * 컨테이너 안에서 리다이렉트·하위 요청까지 같은 기준으로 막는다. 실행 전 검사와 같은 스위치·같은 허용 예외를 쓴다.
 * egress 프록시를 켠 배포에서는 러너가 이 값을 쓰지 않는다(프록시가 검사한다).
 */
export function browserDestGuardEnv(env: NodeJS.ProcessEnv = process.env): string[] {
    if (env.TASK_SANDBOX_BROWSER_URL_GUARD === 'false') return ['BROWSER_DEST_GUARD=off'];
    const allowed = (env.SSRF_ALLOWED_HOSTS ?? '').trim();
    return allowed ? [`BROWSER_GUARD_ALLOWED_HOSTS=${allowed}`] : [];
}

/**
 * 작업 컨테이너(영속 샌드박스)에 넘기는 git 설정(`-e` 값 목록) — 컨테이너 안의 모든 git(에이전트의 bash·스크립트)이
 * 저장소 소유자 검사(safe.directory)를 건너뛴다. bind mount 의 소유자는 컨테이너 사용자와 다르게 보일 수 있고,
 * Colima(virtiofs)에서는 같은 폴더가 1000 이었다가 0 으로 바뀌어 보여 커밋이 되던 저장소가 `dubious ownership` 으로
 * 거절된다(2026-12-02 실측). 컨테이너에는 작업 하나·사용자 하나뿐이라 지킬 다른 사용자가 없고, 하위 폴더의 복제본·
 * worktree 도 같아 경로를 가리지 않는다(`*`). 루트가 읽기 전용이라 설정 파일 대신 환경변수(명령줄 범위 설정 — git 은
 * safe.directory 를 이 범위에서도 읽는다)로 준다. 서버가 정하는 값이라 사용자 env 의 GIT_CONFIG_* 차단
 * (security/spawn-env-policy — MCP 카탈로그 입력)과는 별개다.
 */
export const TASK_SANDBOX_GIT_ENV: readonly string[] = [
    'GIT_CONFIG_COUNT=1',
    'GIT_CONFIG_KEY_0=safe.directory',
    'GIT_CONFIG_VALUE_0=*',
];
