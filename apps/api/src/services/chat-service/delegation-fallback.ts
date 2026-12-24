/**
 * 확정한 위임을 하지 못한 턴 — 미뤄 둔 사전 작업(주소 읽기·웹 검색)을 하고 일반 경로로 한 번 다시 답한다.
 *
 * 파이프라인이 처음부터 다시 돌므로, 앞 차례에 이미 한 일은 되풀이하지 않는다(TurnPass): 에이전트 선택(모델을 부르고 선택·스킬
 * 알림을 낸다)은 앞 결과를 쓰고, 이미 보낸 시스템 알림과 턴마다 한 번 남기는 기록은 건너뛴다. 사용량은 실제로 부른 모델 호출마다 남는다.
 *
 * @module services/chat-service/delegation-fallback
 */
import { createLogger } from '../../utils/logger';
import { DelegationNotMadeError } from './confirmed-delegation';
import type { AGENTS, AgentSelection } from '../../agents';
import type { ChatMessageRequest, SystemEventCallback } from '../chat-service-types';

const logger = createLogger('DelegationFallback');

export interface AgentResolution {
    agentSelection: AgentSelection;
    agentSystemMessage: string;
    selectedAgent: (typeof AGENTS)[string];
}

/** 한 턴의 파이프라인 차례 — 다시 돌 때 같은 객체를 넘긴다 */
export interface TurnPass {
    /** 앞 차례가 있었다 */
    again: boolean;
    /** 앞 차례가 고른 에이전트 */
    agent?: Promise<AgentResolution>;
    /** 앞 차례에 이미 보낸 것과 같은 알림은 다시 보내지 않는다 */
    once(onSystemEvent: SystemEventCallback | undefined): SystemEventCallback | undefined;
}

export function createTurnPass(): TurnPass {
    const sent = new Set<string>();
    const pass: TurnPass = {
        again: false,
        once: (onSystemEvent) => onSystemEvent && ((event) => {
            const key = JSON.stringify(event);
            if (pass.again && sent.has(key)) return;
            sent.add(key);
            onSystemEvent(event);
        }),
    };
    return pass;
}

export async function answerWithDelegationFallback(
    req: ChatMessageRequest,
    run: (req: ChatMessageRequest, pass: TurnPass) => Promise<string>,
): Promise<string> {
    const { delegation, ...plain } = req; // 첫 차례가 요청의 콜백을 감싸므로 그 전에 떼어 둔다
    const pass = createTurnPass();
    try {
        return await run(req, pass);
    } catch (err) {
        if (!(err instanceof DelegationNotMadeError) || !delegation) throw err;
        logger.warn(`${err.message} — 사전 작업을 하고 일반 경로로 답한다`);
        pass.again = true;
        return run({ ...plain, ...(err.thinkingCut ? { thinkingMode: false } : {}), ...await delegation.prepare() }, pass);
    }
}
