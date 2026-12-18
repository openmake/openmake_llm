/**
 * 공유 샌드박스 브라우저 기록(231·232)의 행 모양 — 저장소(agent-task-browser-repository)가 다시 내보낸다.
 *
 * @module data/repositories/agent-task-browser-types
 */
import type { TransactionClient } from '../retry-wrapper';
import type { BrowserCallState, BrowserEpochReason, BrowserSessionControl } from '../../utils/browser-call-rules';

export interface BrowserFence {
    epoch: number;
    owner_generation: string;
}

export interface BrowserSessionRow extends BrowserFence {
    task_id: string;
    control: BrowserSessionControl;
    epoch_reason: BrowserEpochReason;
    takeover_epoch: number;
    observed_epoch: number;
    released_epoch: number;
    restored: boolean;
    instance_id: string | null;
    last_url: string | null;
    last_agent_at: Date | null;
    last_user_at: Date | null;
    updated_at: Date;
}

export interface BrowserCallRow {
    call_id: string;
    task_id: string;
    seen_epoch: number;
    state: BrowserCallState;
    reason: string | null;
    spec_hash: string | null;
    epoch: number | null;
    instance_id: string | null;
    unresolved: boolean;
    /** 선점 때 정한 쓰기 포함 여부(232) — null 은 모름(쓰기로 본다) */
    has_write: boolean | null;
    created_at: Date;
    updated_at: Date;
}

/** 점검 대상 세션 — 무활동 시간은 DB 시계로 잰다(서버가 여럿이거나 다시 떠도 같다) */
export interface BrowserSessionCheckRow extends BrowserSessionRow {
    /** 에이전트 제어면 마지막 활동, 사용자 쪽 제어면 마지막 상태 변경 뒤 지난 시간(ms) */
    idle_ms: number;
    /** 넘겨받은 사용자의 마지막 조작 뒤 지난 시간(ms) */
    user_idle_ms: number;
    /** 사용자에게 브라우저 조작을 부탁한 질문이 답을 기다린다 */
    handoff_pending: boolean;
}

/** 서버가 내린 브라우저 — 데몬의 instanceId 와 절대 같지 않아, 다시 쓸 때 새로 연 것(restart·restored)으로 알린다 */
export const STOPPED_BROWSER_INSTANCE = 'stopped';

export interface StartCallOptions extends BrowserFence {
    taskId: string;
    callId: string;
    instanceId: string;
    specHash: string;
    firstAction: unknown;
    hasWrite: boolean;
    approval?: {
        unresolvedIds: readonly string[];
        // 승인 소비는 이 연결에서만 실행해야 호출 선점과 함께 확정된다.
        consume: (client: TransactionClient) => Promise<boolean>;
    };
}
