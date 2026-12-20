/**
 * 연결된 MCP 서버 목록 — 사용자별 시스템 프롬프트 조각의 이름 붙은 값 (L2 config).
 *
 * 목록은 메타 도구(서버 이름으로 도구를 조회·호출하는 두 도구)가 이 턴에 실릴 때만, custom instructions 바로 뒤에 싣는다.
 * 같은 사용자·같은 상태면 글자 하나 다르지 않아야 한다(prefix cache) — 줄 순서는 설치 순이다.
 *
 * @module config/mcp-connected-servers
 */

/** 0 을 허용하는 개수 — 비었거나 정수가 아니면 기본값 */
const count = (key: string, fallback: number): number => {
    const raw = process.env[key];
    if (raw === undefined || raw.trim() === '') return fallback;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : fallback;
};

export const MCP_CONNECTED_SERVERS = {
    /** 싣는 서버 수 상한 — 넘으면 가장 최근에 설치한 것부터 남긴다. 0 이면 목록을 싣지 않는다(끄는 법) */
    MAX_SERVERS: count('MCP_CONNECTED_SERVERS_MAX', 30),
    /** 목록 줄 전체의 글자 상한 — 넘으면 오래 전에 설치한 줄부터 뺀다 */
    MAX_CHARS: count('MCP_CONNECTED_SERVERS_MAX_CHARS', 3000),
    /** 한 줄 소개의 글자 상한 */
    INTRO_MAX_CHARS: 100,
    /** 서버 이름의 글자 상한 */
    NAME_MAX_CHARS: 64,
    /** 소개가 없을 때 대신 보이는 도구 이름 수 — 연결 때 저장한 것의 앞에서부터 */
    FALLBACK_TOOL_NAMES: 3,
} as const;

/** 연결 때 저장하는 서버 소개 — 서버가 보낸 문자열이라 길이·개수 상한으로 자른다 */
export const MCP_SERVER_INTRODUCTION = {
    /** 제목·설명·instructions 첫 줄 하나의 저장 상한(자) */
    TEXT_MAX_CHARS: 300,
    /** 저장하는 도구 이름 수 */
    TOOL_NAMES: 3,
    /** 도구 이름 하나의 저장 상한(자) */
    TOOL_NAME_MAX_CHARS: 64,
} as const;

/** 서버가 쓴 글을 한 줄 데이터로 만드는 규칙 — 지시문으로 읽히거나 목록 경계를 흉내 내지 못하게 한다 */
export const MCP_SERVER_TEXT = {
    /** 공백으로 바꾸는 글자 — 제어 문자·줄 구분·보이지 않는 방향 제어·BOM */
    INVISIBLE_RE: /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g,
    /** 목록 경계(태그)를 흉내 낼 수 있는 꺾쇠 — 공백으로 바꾼다 */
    ANGLE_RE: /[<>]/g,
    /** 줄 앞의 마크다운 표지(제목·인용·목록) — 목록 기호는 뒤에 공백이 올 때만(`**굵게**` 는 그대로 둔다) */
    LEADING_MARKS_RE: /^(?:[#>\s]|[-*+](?=\s))+/,
    /** 이어진 공백 */
    SPACES_RE: /\s+/g,
    /** 줄 나눔 — instructions 의 첫 줄을 고를 때 */
    LINE_BREAK_RE: /\r?\n/,
    /** 이름과 제목을 견줄 때 지우는 글자(공백·밑줄·줄표·점) — 제목이 이름을 다시 적은 것뿐이면 소개로 쓰지 않는다 */
    NAME_FOLD_RE: /[\s_.-]+/g,
    /** 자를 때 끝에 붙이는 표지 */
    ELLIPSIS: '…',
} as const;
