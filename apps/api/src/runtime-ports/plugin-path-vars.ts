/**
 * 플러그인 경로 변수 — Claude Code 플러그인의 MCP 서버 정의가 쓰는 `${CLAUDE_…}` 자리표시자 (순수 함수).
 *
 * Claude Code 는 이 변수를 실제 경로로 바꿔 실행한다. 이 환경은 서버를 컨테이너에서 띄우므로:
 *   - `${CLAUDE_PLUGIN_DATA}`  — 플러그인 데이터 디렉토리. 서버별 캐시 볼륨 아래 경로로 바꾼다(샌드박스).
 *   - `${CLAUDE_PLUGIN_ROOT}`·`${CLAUDE_PROJECT_DIR}` — 번들 파일·사용자 프로젝트 경로. 컨테이너에 없어 바꿀 수 없다.
 *
 * 바꾸지 못한 채 실행하면 글자 그대로 넘어가 서버가 원인 없이 죽는다(2026-11-30 chrome-devtools-mcp
 * `lstat '/home/node/${CLAUDE_PLUGIN_DATA}'`) — 실행 전에 이름을 밝혀 거절하고, 설치 때 미리 알린다. Base(설치 판정)와 MCP 런타임이 함께 쓴다.
 *
 * @module runtime-ports/plugin-path-vars
 */
const PLUGIN_DATA_VAR = '${CLAUDE_PLUGIN_DATA}';
/** 이 환경에서 값을 줄 수 없는 변수 */
const UNSUPPORTED_PLUGIN_VARS: readonly string[] = ['${CLAUDE_PLUGIN_ROOT}', '${CLAUDE_PROJECT_DIR}'];

/** 실행 거절 오류 문구의 접두 — connect-error 분류표가 이 값으로 코드를 정한다 */
export const PLUGIN_VAR_UNSUPPORTED_CODE = 'PLUGIN_VAR_UNSUPPORTED';

export function usesPluginDataVar(values: readonly string[]): boolean {
    return values.some((v) => v.includes(PLUGIN_DATA_VAR));
}

export function expandPluginDataVar(value: string, dataDir: string): string {
    return value.split(PLUGIN_DATA_VAR).join(dataDir);
}

/** 값 전체가 우리가 채워 주는 변수인가 — 사용자 입력을 요구하지 않는다 */
export function isExpandablePluginVar(value: string): boolean {
    return value === PLUGIN_DATA_VAR;
}

/** 값을 줄 수 없는 플러그인 변수 목록(중복 제거). dataSupported=false 면 DATA 도 포함한다(격리 없이 실행하는 서버). */
export function unsupportedPluginVars(values: readonly string[], dataSupported = true): string[] {
    const names = dataSupported ? UNSUPPORTED_PLUGIN_VARS : [...UNSUPPORTED_PLUGIN_VARS, PLUGIN_DATA_VAR];
    return names.filter((name) => values.some((v) => v.includes(name)));
}
