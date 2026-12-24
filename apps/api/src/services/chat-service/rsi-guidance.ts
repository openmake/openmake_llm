/**
 * 채팅 한 턴의 RSI 조각 — 증거의 범위로 쓸 에이전트와, 프롬프트에 실을 승격된 지침. 주입이 꺼져 있거나 맞는 지침이 없으면 지침은 없다.
 *
 * @module services/chat-service/rsi-guidance
 */
import { guidanceBlock } from '../../prompts/rsi-guidance';
import { CHAT_TASK_TYPE } from '../../rsi/chat-evidence';
import { selectGuidance } from '../../rsi/guidance';
import type { StreamFromExternalContext } from './external-provider-types';

/** @param p.agentId 이 턴에 프롬프트가 실린 산업 에이전트 — 사용자 에이전트가 맡은 턴이면 undefined 다. 실리지 않은 에이전트의 증거와 지침을 섞지 않는다 */
export async function rsiTurnContext(p: { userId?: string; agentId: string | undefined; modelId: string }): Promise<Pick<StreamFromExternalContext, 'agentId' | 'guidance'>> {
    let dropped: readonly string[] = [];
    const items = await selectGuidance({ userId: p.userId ?? '', surface: 'chat', agentId: p.agentId ?? null, taskType: CHAT_TASK_TYPE, modelId: p.modelId }, (ids) => { dropped = ids; });
    return { agentId: p.agentId, ...(items.length > 0 ? { guidance: { block: guidanceBlock(items.map((i) => i.text)), ids: items.map((i) => i.id), ...(dropped.length > 0 ? { dropped } : {}) } } : {}) };
}
