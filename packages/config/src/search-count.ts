/**
 * 답 하나가 한 웹 검색 횟수를 세는 규칙(시안 D12 "검색 1회") — 서버 저장값(conversation_messages.search_count)과
 * 생성 중 알약(WS search_count), 다시 연 답의 알약이 모두 이 규칙 하나를 쓴다.
 *
 *  - 사전 검색: 서버가 답을 만들기 전에 검색을 실제로 돌렸으면(tools/web-search/build-search-context) 1회
 *  - 도구 검색: 모델이 부른 도구 가운데 이름(`서버::` 접두를 뗀 끝 이름)이 SEARCH_TOOL_NAMES 에 있으면 부를 때마다 1회
 *
 * 페이지 읽기 도구(web_scrape 등)와 출처 수는 "N곳 읽음" 쪽이라 여기서 세지 않는다.
 */

/** 검색 한 번으로 세는 내장 도구 — apps/api tools/web-search/tools.ts 의 이름과 같다 */
export const SEARCH_TOOL_NAMES = ["web_search", "fact_check", "research_topic"] as const;

/** 서버가 붙이는 `서버::도구` 접두의 구분자 */
export const TOOL_NAME_SEPARATOR = "::";

/** `서버::도구` 의 끝 이름 */
export function bareToolName(toolName: string): string {
  return toolName.split(TOOL_NAME_SEPARATOR).pop() ?? toolName;
}

export function isSearchToolName(toolName: string): boolean {
  return (SEARCH_TOOL_NAMES as readonly string[]).includes(bareToolName(toolName));
}
