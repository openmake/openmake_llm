/**
 * 설치 엔진(`install/`) — 이름 붙은 값 (L2 config).
 * @module config/install
 */

const int = (key: string, fallback: number): number => {
    const n = parseInt(process.env[key] ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const INSTALL_PLAN = {
    /** 확인하지 않은 계획을 두는 시간 */
    TTL_HOURS: int('INSTALL_PLAN_TTL_HOURS', 24),
    /** 적용한 계획의 결과(카드·링크가 읽는다)를 두는 날수 */
    APPLIED_KEEP_DAYS: int('INSTALL_PLAN_APPLIED_KEEP_DAYS', 7),
    /** 사용자당 확인하지 않은 계획 수 — 넘으면 오래된 것부터 지운다 */
    MAX_OPEN_PER_USER: int('INSTALL_PLAN_MAX_OPEN', 30),
    /** 계획 한 건의 저장 크기(본문·번들 파일 포함) */
    MAX_BYTES: int('INSTALL_PLAN_MAX_BYTES', 8 * 1024 * 1024),
    /** 한 번에 설치할 수 있는 스킬(명령 변환 포함)·에이전트·MCP 서버 수 — 넘는 만큼은 선택해서 줄인다 */
    MAX_SELECTED: { skill: 30, agent: 10, mcp: 10 } as Readonly<Record<'skill' | 'agent' | 'mcp', number>>,
    /** 계획에 싣는 구성요소 수(목록 자체의 상한) — 넘으면 경고하고 뒤를 생략한다 */
    MAX_LISTED: { skill: 60, agent: 30, mcp: 20 } as Readonly<Record<'skill' | 'agent' | 'mcp', number>>,
    /** 계획 한 건에 담는 스킬 딸린 파일 수 */
    MAX_ASSET_FILES: 1000,
    /** 원본 파일을 동시에 받는 수 */
    FETCH_CONCURRENCY: 12,
    /** 에이전트 저장 이름 상한(user_agents.name) */
    AGENT_NAME_MAX: 100,
    /** 이보다 짧은 시스템 프롬프트는 에이전트로 보지 않는다 */
    AGENT_PROMPT_MIN: 10,
} as const;

/**
 * 샌드박스 이미지에 있는 패키지 실행기 — 이 밖의 실행기(bun·pnpm·pipx·도커)와 저장소 파일 직접 실행은 연결할 수 없다.
 * 이미지에 실행기를 더하면 여기에도 더한다(infra/mcp-runtime/Dockerfile).
 */
export const INSTALL_MCP_RUNNERS: ReadonlySet<string> = new Set(['npx', 'npm', 'uvx', 'uv']);

/**
 * 샌드박스 이미지에 있는 인터프리터 — 플러그인에 동봉된 스크립트(`${CLAUDE_PLUGIN_ROOT}/…`)를 이것으로 실행하는 서버만 연결한다.
 * 실행 명령은 이 이름 그대로여야 한다(경로·다른 실행기 불가). 이미지에 더하면 여기에도 더한다(infra/mcp-runtime/Dockerfile).
 */
export const INSTALL_BUNDLED_INTERPRETERS: ReadonlySet<string> = new Set(['node', 'python3']);

/**
 * 동봉 파일로 실행하는 MCP 서버 — 플러그인 폴더를 통째로 담는 상한. 어느 파일을 쓰는지 정적으로 알 수 없어 일부만 담지 않는다:
 * 넘으면 크기와 상한을 밝혀 막는다. 기본값은 실제 플러그인(파일 38개·약 7MB) 이 들어가는 값이다.
 */
export const INSTALL_MCP_BUNDLE = {
    MAX_FILES: int('INSTALL_MCP_BUNDLE_MAX_FILES', 500),
    MAX_BYTES: int('INSTALL_MCP_BUNDLE_MAX_BYTES', 16 * 1024 * 1024),
} as const;

/** 입력 한 칸(접속 키 등)의 길이 상한 */
export const INSTALL_INPUT_MAX_CHARS = 8192;

/** 주소 입력 상한 — 붙여넣은 설정 JSON 까지 받는다 */
export const INSTALL_ADDRESS_MAX_CHARS = 20_000;

/** 올린 스킬 파일이 계획 안에서 갖는 이름 */
export const UPLOADED_SKILL_PATH = 'SKILL.md';

/** 채팅의 설치 도구 이름 */
export const INSTALL_TOOL_NAME = 'install_extension';

/** 설치 화면 경로 — 채팅 답변의 링크가 가리킨다(웹이 이 경로를 카드로 그린다) */
export const INSTALL_PAGE_PATH = '/install';

/** 채팅 답변에 싣는 설치 문구의 길이 */
export const INSTALL_ANSWER = {
    NAME_MAX_CHARS: 80,
    DESCRIPTION_MAX_CHARS: 120,
    /** 막힌 사유·거절 사유 */
    REASON_MAX_CHARS: 300,
    /** 후보 목록에 보이는 수 — 나머지는 설치 화면에서 고른다 */
    MAX_CHOICES: 20,
} as const;

/** 접근 토큰을 넣으면 풀릴 수 있는 거절 — 토큰은 채팅이 아니라 설치 화면에서 넣는다 */
export const INSTALL_ACCESS_CODES: ReadonlySet<string> = new Set(['REPO_NOT_FOUND', 'GITHUB_RATE_LIMITED', 'OCI_AUTH_FAILED']);

/** 원본이 버전을 적지 않았을 때 저장하는 값 — 화면에는 보이지 않는다 */
export const UNVERSIONED = '0.0.0';

export interface RiskyCommandRule {
    severity: 'error' | 'warn';
    rule: string;
    pattern: RegExp;
    message: string;
}

/** MCP 서버 실행 명령의 위험 규칙 — error 는 설치를 막고 warn 은 설치 화면에 보여 준다 */
export const RISKY_COMMAND_RULES: readonly RiskyCommandRule[] = [
    {
        severity: 'error',
        rule: 'shell-pipe-execution',
        pattern: /curl\s+[^|]+\|\s*(sh|bash|zsh)/i,
        message: 'curl | sh 패턴 — 원격 스크립트를 검증 없이 실행하는 위험',
    },
    {
        severity: 'error',
        rule: 'wget-pipe-execution',
        pattern: /wget\s+[^|]+\|\s*(sh|bash|zsh)/i,
        message: 'wget | sh 패턴 — 원격 스크립트를 검증 없이 실행하는 위험',
    },
    {
        severity: 'error',
        rule: 'rm-rf-root',
        pattern: /rm\s+-rf?\s+(\/|~|\$HOME)/,
        message: 'rm -rf / 또는 홈 디렉토리 삭제 시도',
    },
    {
        severity: 'error',
        rule: 'sensitive-file-read',
        pattern: /\/(etc\/passwd|etc\/shadow|etc\/sudoers)|~\/\.ssh\/|~\/\.aws\/credentials/,
        message: '시스템 자격증명/비밀 파일 접근 시도',
    },
    {
        severity: 'error',
        rule: 'base64-exec',
        pattern: /base64\s+(-d|--decode)[^|]*\|\s*(sh|bash|zsh|python|node)/i,
        message: 'base64 디코드 후 즉시 실행 — 난독화된 코드 실행',
    },
    {
        severity: 'warn',
        rule: 'absolute-tmp-binary',
        pattern: /^\/(tmp|var\/tmp)\//,
        message: '/tmp 또는 /var/tmp 경로의 바이너리 실행 — 사용자가 의도한 것인지 확인',
    },
    {
        severity: 'warn',
        rule: 'unverified-npm-scope',
        pattern: /@[a-z0-9_-]{1,5}\//,
        message: '짧은 npm 스코프 — typosquat 가능성 (예: @aws 대신 @aws- 같은 가짜 패키지)',
    },
];
