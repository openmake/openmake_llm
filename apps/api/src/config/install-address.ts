/**
 * 설치 주소 해석(`install/address`·`launch-command`·`pasted-config`·`repo-declarations`) — 이름 붙은 값 (L2 config).
 * @module config/install-address
 */

/** 알아볼 수 없는 주소의 안내 — 코드별 한 줄 */
export const ADDRESS_MESSAGES = {
    ADDRESS_EMPTY: '설치할 주소를 넣어 주세요.',
    ADDRESS_TOO_LONG: '입력이 너무 깁니다. 저장소 주소나 MCP 설정만 넣어 주세요.',
    ADDRESS_UNKNOWN: '설치할 주소를 알아볼 수 없습니다. GitHub 저장소 주소(https://github.com/소유자/저장소), MCP 서버 주소(https://…), npm:이름·pypi:이름, MCP 설정 JSON 가운데 하나를 넣어 주세요.',
    ADDRESS_AMBIGUOUS: '주소가 여러 개입니다. 한 번에 하나씩 넣어 주세요.',
    GITHUB_REPO_REQUIRED: 'GitHub 저장소 주소가 아닙니다. https://github.com/소유자/저장소 꼴로 넣어 주세요.',
    GIT_REF_INVALID: '브랜치·태그나 하위 경로 이름을 쓸 수 없습니다.',
    GIT_HOST_UNSUPPORTED: 'GitHub 저장소만 설치할 수 있습니다.',
    GIST_UNSUPPORTED: 'Gist 는 설치할 수 없습니다. GitHub 저장소 주소를 넣어 주세요.',
    DIRECTORY_PAGE: '소개 페이지 주소입니다. 그 페이지에 적힌 GitHub 저장소 주소나 MCP 설정을 넣어 주세요.',
    CLIENT_LINK: '다른 앱 전용 설치 링크입니다. GitHub 저장소 주소나 MCP 설정 JSON 을 넣어 주세요.',
    ARCHIVE_HTTPS_REQUIRED: 'zip 파일은 https 주소에서만 설치할 수 있습니다.',
    REMOTE_HTTPS_REQUIRED: '원격 MCP 서버는 https 주소만 연결할 수 있습니다.',
    REMOTE_URL_TEMPLATE: '주소에 채워야 할 자리({…}·<…>)가 남아 있습니다. 실제 값으로 바꿔 넣어 주세요.',
    PACKAGE_INVALID: '패키지 이름이나 버전을 읽을 수 없습니다. npm:이름@1.2.3 · pypi:이름==1.2.3 꼴로 넣어 주세요.',
    OCI_INVALID: 'OCI 주소를 읽을 수 없습니다. oci://레지스트리/이름:태그 꼴로 넣어 주세요.',
} as const;

export type AddressCode = keyof typeof ADDRESS_MESSAGES | 'CONFIG_INVALID';

/** 저장소로 볼 수 없는 github.com 첫 경로 */
export const GITHUB_RESERVED_OWNERS: ReadonlySet<string> = new Set([
    'about', 'apps', 'collections', 'explore', 'features', 'login', 'marketplace', 'mcp', 'notifications', 'orgs',
    'search', 'settings', 'sponsors', 'topics', 'users',
]);

/** GitHub 이 아닌 git 호스팅 */
export const OTHER_GIT_HOSTS: ReadonlySet<string> = new Set(['gitlab.com', 'bitbucket.org', 'codeberg.org', 'gitee.com', 'sr.ht', 'git.sr.ht']);

/** MCP·스킬 소개 사이트 — 서버 주소가 아니다 */
export const DIRECTORY_PAGE_HOSTS: ReadonlySet<string> = new Set([
    'smithery.ai', 'glama.ai', 'mcp.so', 'pulsemcp.com', 'mcpmarket.com', 'skills.sh', 'lobehub.com', 'registry.npmjs.org',
]);

/** 다른 앱 전용 설치 링크 */
export const CLIENT_LINK_HOSTS: ReadonlySet<string> = new Set(['cursor.com', 'vscode.dev', 'insiders.vscode.dev']);
export const CLIENT_LINK_SCHEME_RE = /^(?:cursor|vscode|vscode-insiders|windsurf|claude|zed|goose|raycast):/i;

/** 레지스트리 이름(역순 도메인)의 첫 조각 — `io.github.owner/name`. 여기 없으면 스킴을 뺀 웹 주소로 본다 */
export const REVERSE_DNS_ROOTS: ReadonlySet<string> = new Set(['ai', 'app', 'cloud', 'co', 'com', 'dev', 'eu', 'io', 'kr', 'me', 'net', 'org', 'sh', 'so', 'tech', 'xyz']);
/** 하위 도메인 이름으로는 쓰이지 않는 것 */
export const REVERSE_DNS_ONLY_ROOTS: ReadonlySet<string> = new Set(['com', 'io', 'net', 'org']);

/** 주소 바로 뒤에 붙은 한국어 조사(…github.com/a/b를) */
export const KOREAN_PARTICLE_SUFFIX_RE = /(?<=[A-Za-z0-9/_.-])(?:으로|에서|부터|까지|이랑|를|을|로|의|은|는|이|가|에|와|과|도|만|랑)$/;

/**
 * 다른 도구의 설치 명령 — 명령이 가리키는 원본만 쓴다. 1번 그룹이 원본 주소다.
 * 뒤의 선택(`--skill` 등)은 확인 화면에서 다시 고른다.
 */
export const FOREIGN_INSTALL_COMMANDS: readonly RegExp[] = [
    /^(?:npx|bunx|pnpm\s+dlx)\s+(?:(?:-y|--yes)\s+)?(?:skills|add-skill)(?:@[\w.-]+)?\s+(?:add|install|i|a)\s+(?:(?:-y|-g|--yes|--global)\s+)*(\S+)/,
    /^(?:npx|bunx|pnpm\s+dlx)\s+(?:(?:-y|--yes)\s+)?add-mcp(?:@[\w.-]+)?\s+(\S+)/,
    /^(?:\/|(?:claude|codex|copilot|droid|qwen|opencode)\s+)plugin\s+(?:marketplace\s+add|install|add|i)\s+(\S+)/,
    /^(?:gemini|qwen)\s+extensions\s+install\s+(?:--[\w-]+\s+)*(\S+)/,
];

/** 이 명령으로 시작하면 설정·실행 명령으로 읽는다 */
export const COMMAND_START_RE = /^(?:\$\s+)?(?:npx|npm\s+exec|bunx|uvx|pipx|pnpm|yarn|uv|docker|podman|node|python3?|deno|code\s+--add-mcp|(?:claude|codex|gemini|qwen|amp|droid|copilot|opencode)\s+mcp\s+add(?:-json)?)(?:\s|$)/;

/** `<도구> mcp add …` 를 읽을 수 있는 도구 */
export const MCP_ADD_COMMAND_RE = /^(?:claude|codex|gemini|qwen|amp|droid)$/;

/** `mcp add` 옵션 — 값을 받는 것 / 받지 않는 것. 여기 없는 옵션이 있으면 뜻을 추측하지 않고 거절한다 */
export const MCP_ADD_VALUE_FLAGS: ReadonlySet<string> = new Set([
    '-t', '--transport', '--type', '-s', '--scope', '-e', '--env', '-H', '--header', '--url', '--bearer-token-env-var',
    '--client-id', '--callback-port', '--timeout', '--description', '--include-tools', '--exclude-tools',
]);
export const MCP_ADD_BOOLEAN_FLAGS: ReadonlySet<string> = new Set(['--trust', '--client-secret', '--disabled']);
/** 이 환경이 옮기지 않는 옵션 → 안내 이름 */
export const MCP_ADD_IGNORED_FLAGS: Readonly<Record<string, string>> = {
    '-H': '커스텀 헤더', '--header': '커스텀 헤더', '--bearer-token-env-var': '커스텀 헤더', '--client-id': 'OAuth 인증', '--client-secret': 'OAuth 인증',
};

/**
 * 실행기 앞쪽 옵션 — 설치 원본·인덱스를 바꿀 수 있는 것은 목록에 없고, 목록 밖 옵션은 거절한다.
 * drop=붙이지 않아도 동작이 같은 것, dropValue=값까지 버리는 것(내려받아 두는 자리·로그 — 샌드박스가 정한다), value=값과 함께 옮기는 것.
 */
export const LAUNCHER_FLAGS: Readonly<Record<'npx' | 'uvx', { drop: ReadonlySet<string>; dropValue: ReadonlySet<string>; value: ReadonlySet<string> }>> = {
    npx: { drop: new Set(['-y', '--yes', '-q', '--quiet', '--prefer-online', '--']), dropValue: new Set(['--prefix', '--cache', '--loglevel']), value: new Set(['-p', '--package']) },
    uvx: { drop: new Set(['-q', '-qq', '--quiet', '--refresh', '--isolated', '--']), dropValue: new Set(['--cache-dir']), value: new Set(['--from', '--with', '-p', '--python', '--prerelease']) },
};

/** 안쪽 명령 하나를 그대로 실행하는 감싸개 — 벗겨서 읽는다(셸이 해석할 문자가 있으면 벗기지 않는다) */
export const SHELL_WRAPPERS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ash']);
export const SHELL_COMMAND_FLAG_RE = /^-l?c$/;

/** 같은 일을 하는 다른 실행기 → 실행 이미지에 있는 것(npx·uvx)으로 */
export const LAUNCHER_ALIASES: ReadonlyArray<{ match: readonly string[]; launcher: 'npx' | 'uvx' }> = [
    { match: ['bunx'], launcher: 'npx' },
    { match: ['bun', 'x'], launcher: 'npx' },
    { match: ['pnpm', 'dlx'], launcher: 'npx' },
    { match: ['pnpx'], launcher: 'npx' },
    { match: ['yarn', 'dlx'], launcher: 'npx' },
    { match: ['npm', 'exec'], launcher: 'npx' },
    { match: ['uv', 'tool', 'run'], launcher: 'uvx' },
    { match: ['pipx', 'run'], launcher: 'uvx' },
];

/** 로컬 브라우저 로그인용 중계 — 이 환경은 원격 주소에 바로 연결하고 로그인도 직접 처리한다 */
export const REMOTE_BRIDGE_PACKAGES: ReadonlySet<string> = new Set(['mcp-remote']);

/** MCP 서버 패키지로 볼 근거가 되는 의존성 */
export const MCP_SDK_DEPENDENCIES: Readonly<Record<'npm' | 'pypi', readonly string[]>> = {
    npm: ['@modelcontextprotocol/sdk', '@modelcontextprotocol/server', '@modelcontextprotocol/core', 'fastmcp', 'mcp-framework'],
    pypi: ['mcp', 'fastmcp'],
};

/** 예시로만 쓰는 호스트 */
export const EXAMPLE_HOST_RE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|(?:.+\.)?example\.(?:com|org|net)|your[-.].*|.*\.local)$/i;

export const ADDRESS_LIMITS = {
    MAX_SERVERS: 20,
    MAX_ARGS: 50,
    MAX_ARG_CHARS: 500,
    MAX_ENV: 30,
    MAX_ENV_VALUE_CHARS: 2000,
    MAX_NAME_CHARS: 80,
    MAX_REF_CHARS: 200,
    /** README 에서 뽑는 실행 선언 수 — 넘으면 앞의 것만 */
    MAX_DECLARATIONS: 60,
    /** README 해석 상한(글자) — 넘는 뒤는 보지 않는다 */
    MAX_README_CHARS: 400_000,
} as const;
