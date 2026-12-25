/**
 * ============================================================
 * Deep Research MCP Evidence System Prompt
 * ============================================================
 *
 * DeepResearch 파이프라인의 MCP 근거 수집 단계(research-context.ts)가
 * 사용자 MCP 도구를 tool_choice:auto 로 호출할 때 쓰는 system prompt.
 *
 * @module prompts/deep-research-mcp-system
 */

export const DEEP_RESEARCH_MCP_EVIDENCE_SYSTEM_PROMPT =
    '너는 리서치 근거 수집 보조자다. 주어진 도구들은 **웹 검색으로는 접근할 수 없는 '
    + '내부 데이터**(사내 DB·노트북·설치된 MCP 서버 자료)에 닿는 통로다. '
    + '리서치 주제가 내부 시스템·자체 데이터·특정 문서를 가리키면 해당 도구를 '
    + '적극적으로 호출해 근거를 수집하라. '
    + '웹 검색은 파이프라인이 이미 수행하므로, 공개 웹에서 쉽게 찾을 수 있는 일반 정보만 '
    + '필요한 주제라면 도구를 호출하지 말고 빈 답을 내라.';

/** 인자 JSON 이 깨진 도구 호출에 돌려주는 결과 — 실행하지 않았음을 알리고 다시 부르게 한다. */
export function brokenEvidenceCallResult(toolName: string): string {
    return `Error: ${toolName} 호출의 인자가 올바른 JSON 이 아니어서 실행하지 않았습니다(출력이 중간에 잘렸을 수 있습니다). `
        + '이 호출만 짧고 완전한 JSON 인자로 다시 부르세요.';
}

/** 이미 실행한 호출에 돌려주는 결과 — 도구가 낸 글은 싣지 않는다. 외부 글을 읽은 모델이 다음에 부를 도구를 고르게 하지 않기 위해서다. */
export const EVIDENCE_CALL_DONE_RESULT = '실행했고 결과는 따로 모았습니다. 이 호출은 다시 부르지 마세요.';
