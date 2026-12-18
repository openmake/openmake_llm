/**
 * 도구 인자 차단 문구 — 보안 실행기(tool-contract/tool-execution-guard)가 인자를 막을 때 모델에게 돌려주는 글(2026-12-19).
 *
 * 운영 05:12: 머리 한 줄(`차단된 도구 인자: command … [shell]`)만 받은 모델이 어떤 글자가 금지인지·빼면 통과하는지·
 * 다시 불러도 같은지 몰라 포기했다. 그래서 머리(종전 그대로) 다음 줄에 "무엇이 막혔고 어떻게 바꾸면 되는지" 를 붙인다.
 *
 * - 모델에게 가는 도구 결과 문구다(화면 로케일 문자열이 아니다 — 사용자 화면은 첫 줄만 쓴다: tool-error-classifier `toolErrorMessage`).
 * - 값은 싣지 않는다(키 이름·규칙 이름만). 막는 글자·낱말 목록은 규칙 정의가 넘긴다 — 패턴과 같은 목록이다.
 * - 머리의 시작 글(`TOOL_ARG_BLOCK_HEADS`)은 오류 분류기가 정책 거절(permission)로 읽는 표지이기도 하다.
 *
 * @module prompts/tool-arg-block-notices
 */

/** 차단 머리의 시작 글 — 인자 규칙 위반·작업 폴더 밖 경로 */
export const TOOL_ARG_BLOCK_HEADS = {
    arg: '차단된 도구 인자',
    path: '차단된 경로 인자',
} as const;

/** 위험 인자 차단 머리(종전 문구 그대로) */
export function blockedArgHead(key: string, toolName: string, ruleLabel: string): string {
    return `${TOOL_ARG_BLOCK_HEADS.arg}: ${key} (도구: ${toolName}) — 위험한 패턴 감지 [${ruleLabel}]`;
}

/** 작업 폴더 밖 경로 차단 머리(종전 문구 그대로) */
export function blockedPathHead(key: string): string {
    return `${TOOL_ARG_BLOCK_HEADS.path}: ${key}`;
}

const POLICY = '보안 정책으로 막은 인자입니다(도구 오류가 아닙니다).';
const SAME_ARG_AGAIN = '같은 인자로 다시 부르면 또 막힙니다.';
const SAME_PATH_AGAIN = '같은 경로로 다시 부르면 또 막힙니다.';

/** 규칙별 안내 — 머리 다음 줄. 각 규칙이 실제로 보는 것만 적는다. */
export const TOOL_ARG_BLOCK_GUIDANCE = {
    /** shell — command·cmd 키의 셸 제어 글자 */
    shell: (chars: readonly string[]): string =>
        `${POLICY} 이 인자에는 다음 글자를 쓸 수 없습니다: ${chars.join(' ')} — 이 글자 없이 한 줄 명령 하나로 다시 호출하세요`
        + `(여러 명령을 잇거나 파이프·명령 치환·괄호를 쓰지 않습니다). ${SAME_ARG_AGAIN}`,
    /** SQL — sql·query 키의 DDL·권한 낱말 */
    sql: (keywords: readonly string[]): string =>
        `${POLICY} 이 인자에는 ${keywords.join('·')} 낱말(대소문자 무관)을 쓸 수 없습니다. `
        + `이 낱말 없이 다시 호출하세요(검색어라면 같은 뜻의 다른 말로). ${SAME_ARG_AGAIN}`,
    /** URL scheme — url·href·uri·link·endpoint 키가 막힌 scheme 으로 시작 */
    urlScheme: (schemes: readonly string[]): string =>
        `${POLICY} ${schemes.map((s) => `${s}:`).join('·')} 로 시작하는 주소는 쓸 수 없습니다. `
        + `https 같은 다른 주소로 다시 호출하세요. ${SAME_ARG_AGAIN}`,
    /** sensitive-path — 경로 키가 비밀 정보 파일을 가리킴 */
    sensitivePath: (examples: readonly string[]): string =>
        `${POLICY} 비밀 정보 파일(${examples.join(', ')})을 가리키는 경로는 도구로 다룰 수 없습니다. `
        + `이 파일이 아닌 경로로 다시 호출하세요. ${SAME_PATH_AGAIN}`,
    /** depth — 중첩 인자 검사 상한 초과 */
    depth: (maxDepth: number): string =>
        `${POLICY} 객체·배열이 최상위를 포함해 ${maxDepth}단계보다 깊게 겹쳐 있어 검사할 수 없습니다. `
        + `중첩을 ${maxDepth}단계 이하로 줄여 다시 호출하세요. ${SAME_ARG_AGAIN}`,
    /** sandbox-path — 경로 키가 이 사용자의 작업 폴더 밖을 가리킴 */
    sandboxPath: (): string =>
        `${POLICY} 이 사용자의 작업 폴더 밖을 가리키는 경로는 쓸 수 없습니다. `
        + `작업 폴더 안의 경로(상대 경로는 작업 폴더 기준)로 다시 호출하세요. ${SAME_PATH_AGAIN}`,
} as const;
