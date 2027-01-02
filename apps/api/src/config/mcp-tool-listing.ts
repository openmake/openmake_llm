/**
 * MCP 도구 목록(mcp_list_tools)의 이름 붙은 값 — 목록 글이 도구 결과 상한 안에 온전히 들어가게 한다 (L2 config, 2027-01-02).
 *
 * 도구 결과는 MAX_TOOL_RESULT_CHARS 에서 뒤가 잘린다. 목록을 전체 스키마로만 돌려주면 도구가 많은 서버는 앞의 몇 개만 남는다 —
 * desktop-commander 는 뒤쪽의 `start_process` 와 필수 인자 `timeout_ms` 가 보이지 않아, 모델이 없는 도구를 부르거나 필수 인자를 빠뜨렸다.
 *
 * @module config/mcp-tool-listing
 */
import { MAX_TOOL_RESULT_CHARS } from './runtime-limits-tools';

/** 줄인 목록의 단계 — 앞에서부터 상한에 들어가는 첫 단계를 쓴다. 마지막 단계(이름만)는 코드가 더한다 */
export interface ToolLineTier {
    /** 인자 표기 — all 은 선택 인자까지, required 는 필수 인자만(선택 인자가 있으면 `…`) */
    args: 'all' | 'required';
    /** 한 줄 설명의 글자 상한 — 0 이면 싣지 않는다 */
    descriptionChars: number;
}

export const MCP_TOOL_LISTING = {
    /** 목록 글 전체의 글자 상한 — 도구 결과 상한과 같다(넘으면 호출부가 뒤를 자른다) */
    MAX_CHARS: MAX_TOOL_RESULT_CHARS,
    /** 도구·인자 이름 하나의 글자 상한 — 서버가 보낸 문자열이다 */
    NAME_MAX_CHARS: 128,
    /** 필수 인자 안내 하나의 글자 상한 — 실패 결과 끝에 붙는 글이라 짧게 둔다 */
    HINT_MAX_CHARS: 1000,
    /** 찾는 말과 도구 이름을 낱말로 나누는 자리 */
    WORD_BREAK_RE: /[\s,_/.:;()"'-]+/,
    /** 끝 글자를 조사로 보고 떼어 볼 한글 낱말 — 세 글자부터(두 글자 낱말은 그대로 둔다) */
    HANGUL_TAIL_RE: /^[가-힣]{3,}$/,
    TIERS: [
        { args: 'all', descriptionChars: 120 },
        { args: 'required', descriptionChars: 80 },
        { args: 'required', descriptionChars: 40 },
        { args: 'required', descriptionChars: 0 },
    ] as readonly ToolLineTier[],
    /** 막는 글자 안내를 붙일지 보며 목록 하나에서 훑는 양 — 스키마 자리 수와, 속성 이름·참조의 글자 수(JSON 이 이보다 길면 훑지 않는다). 넘으면 모르는 것으로 본다 */
    SCHEMA_SCAN_MAX_SPOTS: 20_000,
    SCHEMA_SCAN_MAX_CHARS: 400_000,
    /** 필수 인자 안내를 붙이는 실패 분류(tool-error-classifier) — 인자 오류와, 까닭을 밝히지 않은 실패 */
    ARG_HINT_CATEGORIES: ['invalid_args', 'execution'] as readonly string[],
} as const;
