/**
 * 플러그인 경로 변수 — Claude Code 플러그인의 MCP 서버 정의가 쓰는 `${CLAUDE_…}` 자리표시자 (순수 함수).
 *
 * Claude Code 는 이 변수를 실제 경로로 바꿔 실행한다. 이 환경은 서버를 컨테이너에서 띄우므로:
 *   - `${CLAUDE_PLUGIN_DATA}`  — 플러그인 데이터 디렉토리. 서버별 캐시 볼륨 아래 경로로 바꾼다(샌드박스).
 *   - `${CLAUDE_PLUGIN_ROOT}`  — 플러그인 폴더. 설치 때 고정 커밋에서 받아 둔 동봉 파일이 있는 서버만 컨테이너에 읽기 전용으로
 *                               붙인 경로로 바꾼다(샌드박스). 동봉 파일이 없는 서버에는 줄 수 없다.
 *   - `${CLAUDE_PROJECT_DIR}`  — 사용자 프로젝트 경로. 컨테이너에 없어 바꿀 수 없다.
 *
 * 바꾸지 못한 채 실행하면 글자 그대로 넘어가 서버가 원인 없이 죽는다(2026-11-30 chrome-devtools-mcp
 * `lstat '/home/node/${CLAUDE_PLUGIN_DATA}'`) — 실행 전에 이름을 밝혀 거절하고, 설치 때 미리 알린다. Base(설치 판정)와 MCP 런타임이 함께 쓴다.
 *
 * @module runtime-ports/plugin-path-vars
 */
import { posix } from 'path';
import { INSTALL_BUNDLED_INTERPRETERS } from '../config/install';

const PLUGIN_DATA_VAR = '${CLAUDE_PLUGIN_DATA}';
/** 플러그인 폴더 — 동봉 파일이 있는 서버만 값을 준다 */
export const PLUGIN_ROOT_VAR = '${CLAUDE_PLUGIN_ROOT}';
/** 이 환경에서 값을 줄 수 없는 변수 */
const PROJECT_DIR_VAR = '${CLAUDE_PROJECT_DIR}';

/** 실행 거절 오류 문구의 접두 — connect-error 분류표가 이 값으로 코드를 정한다 */
export const PLUGIN_VAR_UNSUPPORTED_CODE = 'PLUGIN_VAR_UNSUPPORTED';

export function usesPluginDataVar(values: readonly string[]): boolean {
    return values.some((v) => v.includes(PLUGIN_DATA_VAR));
}

export function usesPluginRootVar(values: readonly string[]): boolean {
    return values.some((v) => v.includes(PLUGIN_ROOT_VAR));
}

/** 우리가 값을 채우는 변수가 들어 있는가 — 사용자 입력 칸으로 보지 않는다 */
export function usesExpandablePluginVar(values: readonly string[]): boolean {
    return usesPluginDataVar(values) || usesPluginRootVar(values);
}

export function expandPluginDataVar(value: string, dataDir: string): string {
    return value.split(PLUGIN_DATA_VAR).join(dataDir);
}

export function expandPluginRootVar(value: string, rootDir: string): string {
    return value.split(PLUGIN_ROOT_VAR).join(rootDir);
}

/** 값 전체가 우리가 채워 주는 변수인가 — 사용자 입력을 요구하지 않는다 */
export function isExpandablePluginVar(value: string): boolean {
    return value === PLUGIN_DATA_VAR || value === PLUGIN_ROOT_VAR;
}

/** 지금 값을 줄 수 있는 변수 — DATA 는 샌드박스에서, ROOT 는 샌드박스 + 동봉 파일이 있을 때 */
export interface PluginVarSupport {
    data?: boolean;
    root?: boolean;
}

/** 값을 줄 수 없는 플러그인 변수 목록(중복 제거). 기본은 DATA 만 줄 수 있다(격리해 실행하고 동봉 파일이 없는 서버). */
export function unsupportedPluginVars(values: readonly string[], support: PluginVarSupport = {}): string[] {
    const { data = true, root = false } = support;
    const names = [PROJECT_DIR_VAR, ...(root ? [] : [PLUGIN_ROOT_VAR]), ...(data ? [] : [PLUGIN_DATA_VAR])];
    return names.filter((name) => values.some((v) => v.includes(name)));
}

/**
 * PURE: 플러그인 폴더 안의 스크립트를 이미지에 있는 인터프리터로 실행하는 서버인가 — 그 스크립트의 플러그인 폴더 기준 상대 경로.
 * 실행 명령이 인터프리터 이름 그대로이고 첫 인자가 `${CLAUDE_PLUGIN_ROOT}/<상대 경로>` 일 때만이다(앞에 옵션이 오면 아니다).
 * 경로는 정규화한 값이고, 폴더 밖(`..`)·절대 경로·빈 경로는 `escapes` 로 알린다.
 */
export function bundledScriptOf(command: string | null | undefined, args: readonly string[]): { script: string } | { escapes: string } | null {
    if (!command || !INSTALL_BUNDLED_INTERPRETERS.has(command.trim())) return null;
    const first = args[0] ?? '';
    if (!first.startsWith(`${PLUGIN_ROOT_VAR}/`)) return null;
    const rel = first.slice(PLUGIN_ROOT_VAR.length + 1);
    const script = posix.normalize(rel);
    if (!rel || rel.includes('\0') || rel.includes('\\') || posix.isAbsolute(rel) || script === '.' || script === '..' || script.startsWith('../') || script.includes(PLUGIN_ROOT_VAR)) {
        return { escapes: rel };
    }
    return { script };
}
