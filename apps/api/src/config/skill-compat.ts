/**
 * 외부 생태계(Claude Code / Gemini CLI / Qwen Code) 자산을 openmake_llm 환경에
 * 맞추는 **설치 시 적응(adaptation)** 설정.
 *
 * 배경: 공개된 스킬·플러그인은 Claude Code 기준으로 작성돼 있어 도구 이름
 * (Read/Write/Bash/WebFetch...), 인자 자리표시자(`$ARGUMENTS`), 파일 참조(`@file`),
 * 구성요소(commands/agents/hooks)가 이 환경과 다르다. ingest 는 원문을 그대로
 * 저장하므로 모델이 없는 도구를 호출하려 하거나 자리표시자를 그대로 출력한다.
 *
 * 이 파일은 **결정적 매핑 테이블만** 보유한다 (LLM 재작성 없음 — 판단 경계 A형 금지).
 * 실제 변환은 agents/git-ingest/skill-compat.ts (순수 함수).
 *
 * @module config/skill-compat
 */

/** 기능 게이트 — off 면 ingest 가 원문을 그대로 저장한다 (구 동작). */
export const SKILL_COMPAT = {
    enabled: process.env.SKILL_COMPAT_ADAPT_ENABLED !== 'false',
    /** 호환 안내 노트 최대 길이 (본문 앞 prepend) */
    noteMaxChars: parseInt(process.env.SKILL_COMPAT_NOTE_MAX_CHARS || '1200', 10),
    /**
     * 적응 규칙 버전 — 설치 레코드(manifest_meta.compatibility.adapterVersion)에 남긴다. 규칙이 바뀌면 올린다
     * (2: 지원 수준·필수 도구 차단·인자 제한 검토·mcp__ 별칭, P09 2026-09-23)
     * (3: Claude Code·Desktop 설치·설정 안내 감지, 2026-09-21 조사 ⑤ — 2026-11-25)
     */
    adapterVersion: '3',
} as const;

/**
 * Claude Code 의 MCP 도구 표기 `mcp__<server>__<tool>` — 이 환경은 `<server>::<tool>` (P09, 2026-09-21 조사 ①).
 * 서버 이름에 `_` 가 들어갈 수 있어 **첫** `__` 뒤를 서버, 마지막 `__` 뒤를 도구로 읽는다.
 */
export const MCP_TOOL_ALIAS_PATTERN = /\bmcp__([A-Za-z0-9_-]+?)__([A-Za-z0-9_-]+)\b/g;

/**
 * 플러그인 폴더 안의 에이전트별 설정 폴더(`.claude-plugin`·`.codex-plugin`·`.zcode-plugin` …) — 그 안의 MCP 정의는 그 폴더가 아니라
 * 그것을 담은 플러그인 폴더의 것이다(같은 플러그인을 다른 에이전트용으로 적은 것). 다른 플러그인으로 권하지 않는다.
 */
export const PLUGIN_AGENT_CONFIG_DIR_RE = /^\.[a-z0-9][a-z0-9-]*-plugin$/i;

/**
 * Claude Code·Claude Desktop **설치·설정 지시** 표기 (2026-09-21 조사 ⑤ — 11개 스킬).
 *
 * 이미 설치된 스킬 본문에 남은 "`.mcp.json` 에 추가하세요"·"`/plugin install …`" 같은 문장을
 * 모델이 사용자에게 그대로 전하던 오안내를 막는 안내 노트의 감지 기준이다.
 * ⚠️ "Claude Code" 단순 언급은 넣지 않는다 — 언급 32개 중 설치·설정 지시는 11개뿐이라
 * 이름만으로 잡으면 문맥 언급까지 안내가 붙는다.
 */
export const CLAUDE_INSTALL_GUIDE_PATTERNS: readonly RegExp[] = [
    /claude_desktop_config\.json/i,
    /(^|[\s`'"(])\.mcp\.json\b/,
    /\bclaude\s+(mcp|plugin)\s+(add|install|marketplace)\b/i,
    /(^|[\s`'"(])\/plugin\s+(install|marketplace)\b/i,
    /\bClaude Code plugin\b/i,
    /Claude (Code|Desktop)[^\n]{0,40}(자동 등록|에 등록|install)/i,
];

/**
 * Claude Code 도구 이름 → openmake_llm 등가 도구.
 *
 * 값이 null 이면 이 환경에 대응 도구가 없음(안내에 "대응 없음"으로 표기).
 * 채팅 도구(web_*, extract_webpage...)와 에이전트 작업 샌드박스 도구(bash,
 * file_ops...)가 섞여 있다 — 스킬은 두 경로 모두에서 주입될 수 있다.
 */
export const CLAUDE_TOOL_ALIASES: Readonly<Record<string, string | null>> = {
    // 파일 I/O — 에이전트 작업 샌드박스
    Read: 'file_ops',
    Write: 'file_ops',
    Edit: 'str_replace_editor',
    MultiEdit: 'str_replace_editor',
    NotebookEdit: null,
    NotebookRead: null,
    // 셸 / 검색
    Bash: 'bash',
    BashOutput: 'bash',
    KillShell: 'bash',
    KillBash: 'bash',
    Glob: 'bash',
    Grep: 'grep_code',
    LS: 'bash',
    // 웹
    WebFetch: 'web_scrape',
    WebSearch: 'web_search',
    // 오케스트레이션
    Task: 'delegate',
    Agent: 'delegate',
    TodoWrite: 'plan_update',
    ExitPlanMode: 'plan_create',
    EnterPlanMode: 'plan_create',
    AskUserQuestion: 'ask_human',
    // MCP 메타
    ListMcpResourcesTool: 'mcp_list_tools',
    ReadMcpResourceTool: 'mcp_call',
    // 대응 없음
    SlashCommand: null,
    Artifact: null,
    Skill: 'load_skill',
    Monitor: null,
} as const;

/**
 * SKILL.md frontmatter 중 이 프로젝트 스키마가 인식하지 않는 상용 키.
 * (스키마는 Zod strip 이라 조용히 버려진다 — 무엇이 버려졌는지 기록·안내하기 위한 목록)
 *
 * 값 = 사용자 안내에 쓸 짧은 라벨. 목록에 없는 미지 키도 보존은 되지만 안내엔
 * 이름만 나열된다.
 */
export const KNOWN_FOREIGN_FRONTMATTER_KEYS: Readonly<Record<string, string>> = {
    'allowed-tools': '허용 도구 목록',
    allowed_tools: '허용 도구 목록',
    tools: '허용 도구 목록',
    model: '모델 지정',
    'argument-hint': '인자 힌트',
    'disable-model-invocation': '모델 자동 호출 금지',
    'user-invocable': '사용자 호출 전용',
    license: '라이선스',
    tags: '태그',
    author: '작성자',
    homepage: '홈페이지',
    context: '컨텍스트 모드',
    hooks: '훅',
} as const;

/** 모델이 스킬을 스스로 부를 수 있는가 — disabled 면 사람이 `/이름` 으로 부를 때만 쓴다 */
export type ModelInvocation = 'enabled' | 'disabled';

/** 머리말의 `disable-model-invocation` — 참(글자 'true' 포함)일 때만 막는다. 설치·동봉 스킬·저장된 옛 행이 같은 규칙으로 읽는다 */
export function modelInvocationOf(frontmatter: Readonly<Record<string, unknown>>): ModelInvocation {
    const value = frontmatter['disable-model-invocation'];
    return value === true || value === 'true' ? 'disabled' : 'enabled';
}

/** 저장된 `manifest_meta` 가 모델 호출을 막는가 — 새 자리와 옛 자리를 함께 본다. */
export function isModelInvocationDisabled(meta: Record<string, unknown> | null | undefined): boolean {
    if (!meta) return false;
    if (meta.modelInvocation === 'disabled') return true;
    const compat = meta.compat as { upstreamFrontmatter?: Record<string, unknown> } | null | undefined;
    return modelInvocationOf(compat?.upstreamFrontmatter ?? {}) === 'disabled';
}

/** frontmatter 에서 허용 도구 목록을 담는 키 (순서대로 첫 번째 매치 사용). */
export const ALLOWED_TOOLS_KEYS: readonly string[] = ['allowed-tools', 'allowed_tools', 'tools'];

/**
 * 확장 번들(plugin.json) 구성요소 중 이 환경이 설치하지 않는 것.
 * key = tree 디렉토리/파일명 또는 매니페스트 키, value = 안내 라벨.
 *
 * ⚠️ Phase 2(2026-08-24)에서 `commands`·`agents` 는 등가물로 **설치**되므로 이 목록에서
 * 빠졌다 (commands → 스킬, agents → Custom Agent). 여기 남은 것만 여전히 미지원이다.
 */
export const UNSUPPORTED_EXTENSION_COMPONENTS: Readonly<Record<string, string>> = {
    hooks: '훅(hooks)',
    lspServers: 'LSP 서버',
    outputStyles: '출력 스타일',
    settings: '설정 오버라이드',
    contextFileName: '컨텍스트 파일 지정',
    excludeTools: '도구 제외 목록',
    statusLine: '상태 표시줄',
} as const;

/**
 * Phase 3 — 본문 재작성 **제안** (LLM 1회, C형 후단 판정). 자동 적용은 없다:
 * 사용자가 승인 화면에서 diff 를 확인하고 명시적으로 적용해야 반영된다.
 */
export const SKILL_REWRITE = {
    enabled: process.env.SKILL_REWRITE_ENABLED !== 'false',
    /** 이보다 긴 본문은 재작성하지 않는다 (출력이 입력만큼 길어야 해 비용·소실 위험이 커짐) */
    maxBodyChars: parseInt(process.env.SKILL_REWRITE_MAX_BODY_CHARS || '24000', 10),
    /** 제안 길이 / 원문 길이 하한 — 미만이면 "요약해버린" 것으로 보고 제안을 버린다 */
    minLengthRatio: Number(process.env.SKILL_REWRITE_MIN_LENGTH_RATIO || '0.7'),
} as const;

/**
 * 스킬과 함께 저장하는 번들 파일 상한.
 * 근거(2026-12-01, 공개 저장소 4곳의 스킬·명령 400개): 파일이 있는 301개의 p95 30개·최대 97개, 합계 최대 1.3MB.
 */
export const SKILL_ASSET_LIMITS = {
    /** 스킬 1개당 번들 파일 최대 개수 */
    maxAssetsPerSkill: parseInt(process.env.EXTENSION_INGEST_MAX_SKILL_ASSETS || '100', 10),
    /** 번들 파일 1개 최대 바이트 */
    maxAssetBytes: parseInt(process.env.EXTENSION_INGEST_MAX_SKILL_ASSET_BYTES || String(256 * 1024), 10),
    /** 스킬 1개당 번들 파일 합계 최대 바이트 */
    maxAssetTotalBytes: parseInt(process.env.EXTENSION_INGEST_MAX_SKILL_ASSET_TOTAL_BYTES || String(2 * 1024 * 1024), 10),
} as const;

/** 스킬에 딸린 파일을 고르는 규칙 */
export const SKILL_ASSET_RULES = {
    /** 스킬 폴더에서 먼저 담는 폴더 — 앞에 적은 것부터 */
    folders: ['scripts', 'references', 'assets'],
    /** 본문이 가리키면 같은 폴더의 파일도 담는다 */
    scriptExtensions: new Set(['py', 'sh', 'bash', 'zsh', 'js', 'mjs', 'cjs', 'ts', 'rb', 'pl', 'php', 'lua', 'r', 'ps1']) as ReadonlySet<string>,
    /** 이 이름의 폴더에 있으면 확장자가 없는 파일도 스크립트다 — 다른 폴더의 LICENSE·Makefile 은 아니다 */
    scriptFolders: new Set(['scripts', 'bin']) as ReadonlySet<string>,
    /** 텍스트로 저장할 수 없는 확장자. 여기 없는 파일은 받은 내용으로 판정한다(확장자 없는 스크립트도 담는다) */
    binaryExtensions: new Set([
        'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'icns', 'tif', 'tiff', 'avif', 'heic', 'psd', 'ai', 'sketch', 'fig',
        'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'epub',
        'zip', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'tar', 'jar', 'war', 'whl', 'egg', 'dmg', 'iso', 'skill',
        'woff', 'woff2', 'ttf', 'otf', 'eot',
        'mp3', 'mp4', 'm4a', 'wav', 'ogg', 'flac', 'mov', 'avi', 'mkv', 'webm',
        'exe', 'dll', 'so', 'dylib', 'bin', 'o', 'a', 'class', 'pyc', 'pyo', 'wasm', 'node',
        'db', 'sqlite', 'sqlite3', 'parquet', 'arrow', 'npy', 'npz', 'pkl', 'pt', 'onnx', 'safetensors', 'gguf',
    ]) as ReadonlySet<string>,
    /** 사람이 쓴 파일이 아니다 — 알리지 않고 뺀다 */
    ignoredNames: new Set([
        '.DS_Store', 'Thumbs.db', 'desktop.ini', '.gitkeep', '.gitignore', '.gitattributes', '.git', 'node_modules',
        '__pycache__', '.venv', 'venv', '.pytest_cache', '.mypy_cache', '.ruff_cache',
    ]) as ReadonlySet<string>,
    /** 본문에서 경로로 읽는 글의 최대 길이 — 더 긴 것은 번들 파일이 아니다. `../` 가 길게 이어진 글은 경로로 정리하는 시간이 길이의 제곱으로 는다 */
    maxReferenceChars: 2048,
    /** 담지 않은 파일을 알릴 때 이름을 적는 수 */
    noticeNames: 3,
    /** 본문 앞의 안내에 이름을 적는 수 */
    indexNames: 40,
} as const;

/** Custom Agent 로 옮길 때 이 환경이 적용하지 않는 agents/*.md 프론트매터 필드 */
export const UNSUPPORTED_AGENT_FIELDS: Readonly<Record<string, string>> = {
    model: '모델 지정',
    tools: '도구 제한',
    color: '표시 색상',
    effort: '추론 강도',
    initialPrompt: '초기 프롬프트',
};

/**
 * 원격 MCP 서버 항목에서 이 환경이 지원하지 않는 필드.
 * (streamable-http 는 URL 만 사용 — 헤더/OAuth 주입 경로가 없다)
 */
export const UNSUPPORTED_MCP_FIELDS: Readonly<Record<string, string>> = {
    oauth: 'OAuth 인증',
    headers: '커스텀 헤더',
    cwd: '작업 디렉토리 지정',
} as const;
