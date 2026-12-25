/**
 * 에이전트 작업의 본 루프에 승격된 지침을 싣는다 — 턴을 시작할 때마다 부른다.
 *
 *   · 첫 턴(새 작업·재개·후속 세그먼트)에 지침을 고른다. 체크포인트에서 온 옛 구획은 지금 것으로 바꾼다.
 *   · 그 뒤로는 더하지 않는다. kill-switch 가 켜졌거나 강등·만료된 것만 다음 턴부터 뺀다.
 *   · 주입이 꺼져 있고 옛 구획도 없으면 대화를 건드리지 않는다.
 *
 * @module services/agent-task/rsi-guidance
 */
import { getConfig } from '../../config/env';
import type { ChatMessage } from '../../llm/types';
import { withGuidanceBlock } from '../../prompts/rsi-guidance';
import { agentTaskType } from '../../rsi/agent-task-evidence';
import { selectGuidance, type GuidanceItem } from '../../rsi/guidance';
import { GUIDANCE_STEP_TYPE, guidanceNote, MODEL_STEP_TYPE, modelNote } from '../../rsi/guidance-note';

export { MODEL_STEP_TYPE };

export function createTaskGuidance(p: {
    conversation: readonly ChatMessage[];
    userId: string;
    /** 작업 행 — 증거와 같은 작업 유형을 쓴다 */
    task: (Parameters<typeof agentTaskType>[0] & { model?: string | null }) | null | undefined;
    modelId: () => string;
    /**
     * 기록을 남긴다. 저장을 기다린 뒤에 모델을 부른다 — 증거는 작업이 끝난 때까지의 단계만 읽어, 모델이 곧바로 실패한 작업에서 저장이 늦으면
     * 지침이 실린 실패가 지침 없는 실패로 세어진다(나쁜 지침이 내려가지 않는다).
     */
    onNote: (stepType: string, note: string) => void | Promise<void>;
}): () => Promise<void> {
    let applied: readonly GuidanceItem[] | null = null;
    /** 증거에 남을 모델 — 사용자가 골랐으면 작업 행에 있으니 바뀔 때만 적는다 */
    let recorded = p.task?.model ? p.modelId() : null;
    return async () => {
        if (getConfig().rsi.enabled && p.modelId() !== recorded) {
            recorded = p.modelId();
            await p.onNote(MODEL_STEP_TYPE, modelNote(recorded));
        }
        const first = p.conversation[0];
        if (first?.role !== 'system' || typeof first.content !== 'string' || applied?.length === 0) return;
        let dropped: readonly string[] = [];
        const current = await selectGuidance({ userId: p.userId, surface: 'agent_task', agentId: null, taskType: agentTaskType(p.task), modelId: p.modelId() }, (ids) => { dropped = ids; });
        const next: readonly GuidanceItem[] = applied ? applied.filter((a) => current.some((c) => c.id === a.id)) : current;
        if (next.length !== applied?.length) first.content = withGuidanceBlock(first.content, next.map((item) => item.text));
        if (!applied && next.length > 0) await p.onNote(GUIDANCE_STEP_TYPE, guidanceNote(next.map((item) => item.id), dropped));
        applied = next;
    };
}
