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

/** 눈에는 같아 보이는 글자를 한 모양으로 — 전각·호환 글자(NFKC)를 고르고 폭 없는 글자를 뗀다. 알아볼 때만 쓰고 저장하는 글은 바꾸지 않는다 */
export const flatText = (text: string): string => text.normalize('NFKC').replace(/\p{Cf}/gu, '');

const TOOL_HEAD = ' 도구를 쓸 때: ';
const MARKS = '[`\'"*_~\\[\\](){}<>]*';
/** 머리말 앞의 제목·목록·인용 표시 */
const LEAD = '\\s*(?:(?:#{1,6}|[-*+>]|\\d+[.)])\\s+)*';
const HEAD_REST = `${MARKS}\\s*도구를\\s*(?:쓸|사용할)\\s*때\\s*[:\uFF1A](?:\\*\\*(?=\\s|$))?\\s*`;
/** 이 도구의 머리말 — 모델이나 관리자가 조금 다르게 적은 것(대소문자, 띄어쓰기, 따옴표·굵은 글씨, "사용할 때")도 같은 머리말로 본다. 그래서 대소문자만 다른 두 도구는 한 도구로 본다 */
const toolHead = (tool: string): RegExp => new RegExp(`^(?:${LEAD}${MARKS}${tool.replace(/[^A-Za-z0-9_]/g, '\\$&')}${HEAD_REST})+`, 'i');
const ANY_TOOL_HEAD = new RegExp(`^${LEAD}${MARKS}[A-Za-z0-9_.:-]+${HEAD_REST}`);
/** 어느 도구의 머리말로 시작하는가 — 대상 도구의 것을 뗀 뒤에도 남으면 다른 도구의 안내다 */
export const startsWithToolHead = (content: string): boolean => ANY_TOOL_HEAD.test(flatText(content));
/**
 * 도구 안내에 저장할 글 — 프롬프트에도 코딩 클라이언트에도 글만 가므로, 어느 도구의 안내인지 글이 스스로 말하게 이름을 맨 앞에 붙인다.
 * 싣는 자리에서 붙이지 않는 것은 평가가 잰 글과 싣는 글이 같아야 해서다.
 */
export const withToolName = (content: string, tool: string): string => `${tool}${TOOL_HEAD}${withoutToolName(content, tool)}`;
/** 대상 도구의 머리말을 뗀 글. 다른 도구의 이름으로 시작하는 글은 그대로다 */
export function withoutToolName(content: string, tool: string): string {
    const own = toolHead(tool);
    // 전각이나 폭 없는 글자로 적은 머리말은 고른 글에서만 보인다. 그때는 나머지도 고른 글(NFKC)로 돌려준다 — 저장할 글(withToolName)의 전각 글자도 반각이 된다
    return !own.test(content) && own.test(flatText(content)) ? flatText(content).replace(own, '') : content.replace(own, '');
}
