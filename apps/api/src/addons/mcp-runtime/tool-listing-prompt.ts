/**
 * MCP 도구 목록·인자 안내의 문구 — 프롬프트 파일(인라인 금지). 모델에게 돌아가는 도구 결과 문구다(화면 로케일 문자열이 아니다).
 *
 * @module addons/mcp-runtime/tool-listing-prompt
 */
const callHint = (server: string): string => `mcp_call 로 호출 시 server="${server}", tool=아래 이름, args=그 도구 입력`;

/** 셸 규칙의 keyRe 가 보는 이름 — 밑줄로 나눈 한 부분이 이 낱말이다(시험이 규칙과 맞춘다) */
const SHELL_ARGS = '이름이 `command`·`cmd` 이거나 `shell_command` 처럼 밑줄로 이어 쓴 인자';

export const TOOL_LISTING_PROMPT = {
    /** 전체 스키마를 그대로 실을 수 있을 때(종전 문구) */
    full: (server: string): string => `'${server}' 서버 도구 — ${callHint(server)}:`,
    /** 한 줄씩 줄여 실을 때 */
    compact: (server: string, total: number): string =>
        `'${server}' 서버 도구 ${total}개(줄인 목록) — ${callHint(server)}. 괄호 안은 인자이고 ? 는 선택, … 는 적지 않은 선택 인자가 있다는 뜻입니다. `
        + `한 도구의 전체 설명·입력 스키마는 mcp_list_tools 에 server="${server}", tool="<이름>" 으로 조회하세요.`,
    /** 찾는 말로 좁혔을 때 */
    matched: (query: string, count: number, total: number): string => `'${query}' 에 맞는 도구 ${count}개(전체 ${total}개):`,
    /** 이름만으로도 상한을 넘을 때 끝줄 */
    omitted: (count: number, server: string): string =>
        `외 ${count}개는 싣지 못했습니다 — mcp_list_tools 에 server="${server}", query="<찾는 기능의 낱말>" 을 넣어 좁혀 조회하세요.`,
    /** 찾는 말에 맞는 도구가 없을 때 — 전체 목록 앞에 붙인다 */
    noMatch: (query: string): string => `'${query}' 에 맞는 도구가 없어 전체 목록을 돌려줍니다.`,
    /** 셸 규칙에 걸리는 인자를 가진 도구가 있을 때 목록 앞에 붙인다 — 막히기 전에 알린다. 서버가 정한 이름은 받지 않는다 */
    shellArgs: (chars: readonly string[]): string => `${SHELL_ARGS}에는 ${chars.join(' ')} 를 쓸 수 없습니다. 한 번에 명령 하나만 보내세요.`,
    /** 스키마만으로는 그런 인자가 있는지 모를 때 */
    shellArgsMaybe: (chars: readonly string[]): string => `${SHELL_ARGS}가 있다면 ${chars.join(' ')} 를 쓸 수 없습니다. 한 번에 명령 하나만 보내세요.`,
    /** 필수 인자가 빠진 채 실패한 호출의 결과 끝에 붙인다 */
    missingArgs: (missing: readonly string[], signature: string): string =>
        `필수 인자가 빠졌습니다: ${missing.join(', ')}. 이 도구의 입력은 ${signature} 입니다. 빠진 인자를 채워 다시 호출하세요.`,
} as const;
