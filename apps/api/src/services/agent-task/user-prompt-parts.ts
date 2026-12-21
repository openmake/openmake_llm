/**
 * 사용자별 고정 system 조각(통합 훅 — 채팅과 같은 `userSystemPromptPart`)을 새 작업의 system 에 끼운다 — AgentTaskService 에서 분리(시험·파일 크기).
 *
 * 조각은 조립을 마친 이 작업의 도구 이름으로 모은다 — 부를 수 없는 것을 알려 주지 않게 통합이 스스로 거른다(채팅과 같은 계약).
 * 자리는 공통 정적 앞부분(작업 프롬프트·병렬 안내·산출물 안내) 바로 뒤, 목표에 따라 바뀌는 부분 앞이다(skill-block `buildAgentTaskSystemParts`) —
 * 작업 사이에 공유하는 앞부분은 그대로이고, 같은 사용자의 작업끼리는 조각까지 같다. 대화 중간에 system 을 끼우지 않는다(첫 메시지만 고친다).
 * 재개·분기는 체크포인트 system 을 그대로 쓴다 — 처음 실행 때 끼운 조각이 이미 들어 있다(policy-hidden-tools-note 와 같은 기준).
 *
 * @module services/agent-task/user-prompt-parts
 */
import type { ChatMessage } from '../../llm/types';
import { collectUserSystemPromptParts, type UserPromptPartInput } from '../chat-service/turn-integrations';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AgentTaskService');

/**
 * 새 대화이고 첫 메시지가 문자열 system 일 때만 조각을 모아 `staticHead` 바로 뒤에 끼운다(앞부분이 그 글이 아니면 끝에 붙인다).
 * 조각이 없거나 모으기가 실패하면 그대로 둔다(작업은 계속). 끼웠으면 true.
 */
export async function insertUserSystemPromptParts(
    conversation: ChatMessage[],
    p: { resume: boolean; staticHead: string; userId: string; toolNames: readonly string[] },
    collect: (input: UserPromptPartInput) => Promise<string[]> = collectUserSystemPromptParts,
): Promise<boolean> {
    const first = conversation[0];
    if (p.resume || first?.role !== 'system' || typeof first.content !== 'string') return false;
    let parts: string[];
    try {
        parts = await collect({ userId: p.userId, toolNames: p.toolNames });
    } catch (e) {
        logger.warn(`[AgentTask] 사용자별 system 조각 모으기 실패 — 없이 진행: ${e instanceof Error ? e.message : String(e)}`);
        return false;
    }
    if (parts.length === 0) return false;
    const block = parts.map((part) => `\n\n${part}`).join('');
    const content = first.content;
    first.content = p.staticHead && content.startsWith(p.staticHead)
        ? p.staticHead + block + content.slice(p.staticHead.length)
        : content + block;
    return true;
}
