/**
 * 도구 결과를 모델에게 전하는 방법 — 결과가 읽을 자료인가, 따를 지침인가.
 *
 * @module tools/tool-results
 */
import { INSTRUCTION_MAX_CHARS, MAX_TOOL_RESULT_CHARS } from '../config/runtime-limits';
import { getBuiltInTools } from './builtin-tools';

/** 결과가 모델이 따를 지침인 도구인가 — 내장 도구의 선언만 본다 */
export function returnsInstructions(name: string): boolean {
    return getBuiltInTools().find((d) => d.tool.name === name)?.returnsInstructions === true;
}

/** 부를 때마다 다른 페이지를 읽는 도구인가 — 내장 도구의 선언만 본다 */
export function readsPages(name: string): boolean {
    return getBuiltInTools().find((d) => d.tool.name === name)?.readsPages === true;
}

/** 결과를 모델에게 전하는 글자 상한 */
export function toolResultMaxChars(name: string): number {
    return returnsInstructions(name) ? INSTRUCTION_MAX_CHARS : MAX_TOOL_RESULT_CHARS;
}
