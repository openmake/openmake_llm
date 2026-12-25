/**
 * 지침에 저절로 붙는 머리말 — 끝의 경계(`적용하지 않는 경우:`)와 도구 안내 앞의 도구 이름. 붙이고, 떼고, 알아본다. PURE.
 *
 * 게이트의 겹침 셈과 거부 원장의 해시가 여기에 기대므로 Ring 0 에 등록돼 있다. 제안 모델에게 주는 글(prompts/rsi-proposal)은 판정에 쓰지 않아
 * 등록하지 않는다 — 그 글을 고쳐도 이미 잰 탐색이 무효가 되지 않게 여기와 섞지 않는다.
 *
 * @module rsi/guidance-heads
 */
export const BOUNDARY_LABEL = '적용하지 않는 경우:';
/** 후보에 저장할 글 — 경계는 모델이 빠뜨릴 수 없게 늘 마지막 줄에 붙인다 */
export const withBoundary = (content: string, boundary: string): string => `${content}\n${BOUNDARY_LABEL} ${boundary}`;

const TOOL_HEAD = ' 도구를 쓸 때: ';
const MARKS = '[`\'"*]*';
const HEAD_REST = `${MARKS}\\s*도구를\\s*(?:쓸|사용할)\\s*때\\s*[:\uFF1A](?:\\*\\*(?=\\s|$))?\\s*`;
/** 이 도구의 머리말 — 모델이나 관리자가 조금 다르게 적은 것(대소문자, 띄어쓰기, 따옴표·굵은 글씨, "사용할 때")도 같은 머리말로 본다. 그래서 대소문자만 다른 두 도구는 한 도구로 본다 */
const toolHead = (tool: string): RegExp => new RegExp(`^(?:\\s*${MARKS}${tool.replace(/[^A-Za-z0-9_]/g, '\\$&')}${HEAD_REST})+`, 'i');
const ANY_TOOL_HEAD = new RegExp(`^\\s*${MARKS}[A-Za-z0-9_.:-]+${HEAD_REST}`);
/** 어느 도구의 머리말로 시작하는가 — 대상 도구의 것을 뗀 뒤에도 남으면 다른 도구의 안내다 */
export const startsWithToolHead = (content: string): boolean => ANY_TOOL_HEAD.test(content);
/**
 * 도구 안내에 저장할 글 — 프롬프트에도 코딩 클라이언트에도 글만 가므로, 어느 도구의 안내인지 글이 스스로 말하게 이름을 맨 앞에 붙인다.
 * 싣는 자리에서 붙이지 않는 것은 평가가 잰 글과 싣는 글이 같아야 해서다.
 */
export const withToolName = (content: string, tool: string): string => `${tool}${TOOL_HEAD}${withoutToolName(content, tool)}`;
/** 대상 도구의 머리말을 뗀 글 — 견줄 때 쓴다. 다른 도구의 이름으로 시작하는 글은 그대로다 */
export const withoutToolName = (content: string, tool: string): string => content.replace(toolHead(tool), '');
