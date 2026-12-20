/**
 * 설치 원본 판정(`install/repository`·`serverless-source`·`package-registry`·`remote-probe`) — 이름 붙은 값 (L2 config).
 * @module config/install-source
 */

const int = (key: string, fallback: number): number => {
    const n = parseInt(process.env[key] ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** 패키지 조회 주소 — 두 곳 고정. 식별자는 이름 규칙을 통과한 값만 들어온다 */
export const PACKAGE_ENDPOINTS: Readonly<Record<'npm' | 'pypi', (identifier: string, version: string | null) => string>> = {
    npm: (id, version) => `https://registry.npmjs.org/${id.replace('/', '%2f')}/${version ?? 'latest'}`,
    pypi: (id, version) => `https://pypi.org/pypi/${id}${version ? `/${version}` : ''}/json`,
};

/** 패키지 설명(README)이 실린 주소 */
export const PACKAGE_README_ENDPOINTS: Readonly<Record<'npm' | 'pypi', (identifier: string) => string>> = {
    npm: (id) => `https://registry.npmjs.org/${id.replace('/', '%2f')}`,
    pypi: (id) => `https://pypi.org/pypi/${id}/json`,
};

export const PACKAGE_LOOKUP = {
    TIMEOUT_MS: int('INSTALL_PACKAGE_LOOKUP_TIMEOUT_MS', 10_000),
    MAX_BYTES: 4 * 1024 * 1024,
    /** npm 은 설명을 전체 버전 목록과 함께 준다 */
    README_MAX_BYTES: 16 * 1024 * 1024,
    README_MAX_CHARS: 400_000,
    /** 계획 하나가 같은 패키지를 여러 번 묻는다 — 잠깐 다시 쓴다 */
    CACHE_TTL_MS: 5 * 60_000,
    CACHE_MAX: 500,
    /** 저장소 하나의 선언에서 조회하는 패키지 수 — 남의 서버를 모아 적은 목록을 전부 조회하지 않는다 */
    MAX_PER_SOURCE: 12,
} as const;

/** MCP 서버 패키지로 볼 이름·키워드 */
export const MCP_PACKAGE_WORD_RE = /(?:^|[-_./@\s])(?:mcp|mcp-server|modelcontextprotocol|model-context-protocol)(?:[-_./\s]|$)/i;

/** 공식 MCP 레지스트리의 서버 한 건 */
export const MCP_REGISTRY_SERVER_URL = (name: string): string =>
    `${(process.env.INSTALL_MCP_REGISTRY_URL || 'https://registry.modelcontextprotocol.io').replace(/\/+$/, '')}/v0.1/servers/${encodeURIComponent(name)}/versions/latest`;

export const MCP_REGISTRY_LOOKUP = { TIMEOUT_MS: int('INSTALL_MCP_REGISTRY_TIMEOUT_MS', 10_000), MAX_BYTES: 512 * 1024 } as const;

/** 원격 주소가 MCP 서버인지 확인하는 요청 한 번 */
export const REMOTE_PROBE = {
    TIMEOUT_MS: int('INSTALL_REMOTE_PROBE_TIMEOUT_MS', 10_000),
    MAX_BYTES: 64 * 1024,
    PROTOCOL_VERSION: '2025-06-18',
    /** 스트림(SSE) 응답에서 서버 소개(serverInfo)를 기다리는 시간 — 응답 뒤에도 스트림을 열어 두는 서버가 있다 */
    STREAM_READ_MS: int('INSTALL_REMOTE_PROBE_STREAM_READ_MS', 3_000),
    /** 서버가 밝힌 이름·판을 받아 두는 길이 — 이름은 다시 80자로 줄인다 */
    INFO_MAX_CHARS: 200,
} as const;

/** 저장소가 스스로 적은 실행 방법을 읽는 문서 */
export const REPO_DOCS = {
    README_NAMES: ['README.md', 'readme.md', 'Readme.md', 'README.markdown'] as readonly string[],
    PACKAGE_JSON: 'package.json',
    PYPROJECT: 'pyproject.toml',
    MAX_BYTES: 1024 * 1024,
} as const;

/** `/tree/<브랜치>/…` 에서 브랜치로 시험해 보는 조각 수(이름에 `/` 가 있는 브랜치) */
export const TREE_REF_MAX_SEGMENTS = 4;

/** 매니페스트 없는 저장소에서 구성요소 자리로 보지 않는 디렉터리 — 의존성·시험·예시 */
export const IGNORED_SOURCE_DIR_RE = /(^|\/)(node_modules|vendor|tests?|__tests__|fixtures|examples?|templates?)\//i;

/** 스킬을 담는 숨김 폴더를 고르는 순서 — 같은 스킬을 여러 폴더에 사본으로 두는 저장소가 많다 */
export const HIDDEN_SKILL_DIRS: readonly string[] = ['.agents/skills', '.claude/skills', '.codex/skills', '.opencode/skills', '.cursor/skills', '.github/skills', '.gemini/skills'];

/** 예시로 적어 둔 환경변수 값 — 실제 값으로 쓰지 않고 입력 칸으로 바꾼다 */
export const EXAMPLE_ENV_VALUE_RE = new RegExp([
    '^$', '^todo$', '^\\$\\{?[a-z_]', '%[a-z_]{3,}%', '\\{\\{', '<[^<>@\\d\\s][^<>@]*>', '\\*{3,}', 'x{3,}', '\\.{3}', '…',
    '\\byour\\b', 'your[-_]', '\\b(?:example|placeholder)\\b', 'change[-_]?me', '\\b(?:insert|replace)[-_ ]', '[-_ ]here\\b',
].join('|'), 'i');
/** 실행 인자·주소에 예시로 적어 둔 값 — 패키지 이름에 흔한 낱말은 보지 않는다 */
export const EXAMPLE_ARG_RE = /<[^<>@\d\s][^<>@]*>|\byour[-_][\w-]*|\{\{[^{}]*\}\}|\.{3}|…|\*{3,}|x{4,}/gi;
/** 비밀 값을 담는 환경변수 이름 */
export const SECRET_ENV_KEY_RE = /(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|PAT|CREDENTIALS?|AUTH|BEARER|PRIVATE_KEY|ACCESS_KEY)(?:$|_)/i;
