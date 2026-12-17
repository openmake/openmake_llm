/**
 * 승인 정책 "건너뜀"(none)으로 외부 MCP 서버 도구를 숨긴 실행에서 그 이유를 system 끝에 한 번 붙인다 —
 * AgentTaskService 에서 분리(시험·파일 크기). 숨길지 말지는 tool-assembly 가 정하고 여기는 붙이기만 한다.
 *
 * @module services/agent-task/policy-hidden-tools-note
 */
import type { ChatMessage } from '../../llm/types';
import { getPolicyHiddenMcpToolsNote } from '../../prompts/agent-task-prompt';

/**
 * 숨긴 서버 도구가 있고 새 대화이며 첫 메시지가 문자열 system 일 때만 그 끝에 안내를 붙인다(conversation[0] 만 고친다, I/O 없음).
 * 재개·분기는 체크포인트 system 을 그대로 쓴다 — 처음 실행 때 붙인 안내가 이미 들어 있어 두 번 붙지 않게.
 * 체크포인트에서 온 system 은 형식을 믿을 수 없어 문자열이 아니면 건드리지 않는다. 붙였으면 true.
 */
export function appendPolicyHiddenToolsNote(
    conversation: ChatMessage[],
    p: { resume: boolean; serverToolsHidden: boolean },
): boolean {
    const first = conversation[0];
    if (p.resume || !p.serverToolsHidden || first?.role !== 'system' || typeof first.content !== 'string') return false;
    const note = getPolicyHiddenMcpToolsNote();
    if (first.content.includes(note)) return false;
    first.content += note;
    return true;
}
