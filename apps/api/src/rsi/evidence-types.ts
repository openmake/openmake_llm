/**
 * RSI 증거 이벤트의 모양 — 서버가 모으는 신호와 클라이언트가 올리는 신호가 같은 어휘를 쓴다(마이그레이션 242 의 CHECK 와 같은 목록).
 *
 * @module rsi/evidence-types
 */
export const EVIDENCE_SURFACES = ['agent_task', 'chat', 'code_agent'] as const;
export const EVIDENCE_SIGNAL_TYPES = ['task_outcome', 'tool_error', 'approval_denied', 'user_feedback', 'turn_interrupted', 'reasoning_only'] as const;
export const EVIDENCE_OUTCOMES = ['success', 'failure', 'cancelled', 'denied', 'timeout', 'unknown'] as const;
export const EVIDENCE_SCOPE_TYPES = ['agent', 'task_type', 'repo', 'model'] as const;

export type EvidenceSurface = (typeof EVIDENCE_SURFACES)[number];
export type EvidenceSignalType = (typeof EVIDENCE_SIGNAL_TYPES)[number];
export type EvidenceOutcome = (typeof EVIDENCE_OUTCOMES)[number];
export type EvidenceScopeType = (typeof EVIDENCE_SCOPE_TYPES)[number];

export interface EvidenceEvent {
    surface: EvidenceSurface;
    signalType: EvidenceSignalType;
    outcome: EvidenceOutcome;
    /** 이 신호가 적용되는 범위 — 전역은 없다 */
    scope: { type: EvidenceScopeType; id: string };
    /** 신호가 난 때 — 없으면 기록하는 때 */
    ts?: Date;
    /** 신호를 낸 일(채팅 턴·반응을 누른 답의 턴)이 시작한 때 — 없으면 ts. 저장하지 않는다. 사용자가 고지를 본 뒤에 시작한 일만 모으는 데 쓴다. 에이전트 작업은 읽을 때 만든 때로 이미 가른다 */
    startedAt?: Date;
    userId?: string | null;
    agentId?: string | null;
    modelId?: string | null;
    /** 원본이 있는 곳(작업 id·요청 id·메시지 id) — 본문을 옮기지 않고 가리키기만 한다 */
    taskRef?: string | null;
    /** 정규화한 값만 — 대화·작업·오류의 원문을 넣지 않는다 */
    payload?: Record<string, unknown>;
    source?: 'server' | 'client';
    /** 같은 신호를 두 번 넣지 않을 열쇠 — 없으면 매번 새 행 */
    dedupeKey?: string;
}

/** 저장 직전의 행 — 마스킹과 지문 계산이 끝난 값 */
export interface EvidenceRow {
    ts: string;
    /** 표에는 없는 값 — 넣을지 가리는 데만 쓴다 */
    started_at: string;
    user_id: string | null;
    surface: EvidenceSurface;
    source: 'server' | 'client';
    signal_type: EvidenceSignalType;
    outcome: EvidenceOutcome;
    scope_type: EvidenceScopeType;
    scope_id: string;
    agent_id: string | null;
    model_id: string | null;
    task_ref: string | null;
    masked_payload: Record<string, unknown>;
    hash: string;
    dedupe_key: string | null;
}
