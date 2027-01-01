/**
 * ============================================================
 * Event Bus — 프로세스 내 단일 EventEmitter
 * ============================================================
 *
 * 백그라운드 서비스(AgentTaskService 등)가 ws/HTTP 계층을 **참조하지 않고**
 * fire-and-forget 으로 진행상황을 발행 → ws 계층이 구독해 해당 user 에게 relay.
 * emit 은 리스너가 없어도 무해하므로 발행자는 누가 듣는지 신경 쓰지 않는다.
 *
 * ⚠️ in-process 전용 — PM2 **fork(단일 인스턴스)** 에서만 동작한다. cluster 모드에서는
 * worker 간 이벤트가 전달되지 않으므로(작업이 worker A, 사용자 소켓이 worker B) Redis
 * pub/sub 등으로 교체해야 한다. (현재 운영은 fork 단일 인스턴스 — project 운영 토폴로지)
 *
 * @module utils/event-bus
 */
import { EventEmitter } from 'events';
import type { AgentTaskIsolation, AgentTaskStepDenial } from '@openmake/shared-types';

export const AGENT_TASK_PROGRESS = 'agent_task_progress';

/** 진행 이벤트에 붙는 승인·계획 변경 사유(HITL 2단계 D7) — 새 WS 이벤트 타입 대신 선택 필드로 싣는다.
 *  'isolation' 은 종료 뒤 worktree 정리 결과 알림(200) — 받은 쪽은 격리 표시만 갱신한다. */
export const AGENT_TASK_PROGRESS_REASONS = ['assigned', 'escalated', 'revoked', 'plan_edited', 'isolation'] as const;
export type AgentTaskProgressReason = (typeof AGENT_TASK_PROGRESS_REASONS)[number];

/** 에이전트 작업 진행 이벤트 — 상태 전체를 실어 프론트가 GET 없이 카드 갱신 가능 */
export interface AgentTaskProgressEvent {
    /** 작업 소유자 userId — sendToUser 가 이 user 에게만 relay */
    userId: string;
    taskId: string;
    status: string;
    progress: number;
    currentTurn: number;
    /**
     * 방금 기록된 스텝 요약(4-5) — 채팅 인라인 카드가 "현재 단계"를 실시간 표시. 선택적.
     * denial: 실행하지 않은 호출의 거절 표지(스텝의 denial 칸과 같은 값) — 거절 스텝에만 실린다.
     */
    step?: { stepType: string; toolName?: string; preview?: string; denial?: AgentTaskStepDenial };
    /** 승인·계획 변경 알림일 때 대상 승인 id(계획 편집은 없음) — 클라이언트가 승인함을 재조회하는 신호 */
    approvalId?: string;
    reason?: AgentTaskProgressReason;
    /** 멈춘 작업이 기다리는 것 — 'device_wait' 면 채팅 카드가 "승인 대기" 대신 기기 연결 대기로 보인다 */
    waitReason?: string;
    /** 로컬 실행의 worktree 격리 상태(200) — 시작 때 한 번, 종료 정리 뒤(reason 'isolation') 한 번 */
    isolation?: AgentTaskIsolation;
}

/** 사용자 인증 철회(보안 점검 A3 보조 방어) — 데이터 계층이 발행, ws 계층(ws-user-eviction)이 그 사용자의 열린 채팅 소켓을 닫는다 */
export const USER_AUTH_REVOKED = 'user_auth_revoked';
export const USER_AUTH_REVOKED_REASONS = ['account_disabled', 'account_deleted', 'role_changed', 'password_changed', 'credentials_revoked'] as const;
export type UserAuthRevokedEvent = { userId: string; reason: (typeof USER_AUTH_REVOKED_REASONS)[number] };

/**
 * 진행 중이던 채팅·생성까지 유예 없이 멈출 사유인가 — 계정을 더 쓸 수 없거나(비활성화·삭제) 연결된 쪽이 주인이 아닌(자격증명 폐기)
 * 경우다. 역할·비밀번호 변경은 같은 사람이 계속 쓰므로 소켓만 닫고 이어받을 시간을 둔다.
 */
export function stopsLiveWork(reason: UserAuthRevokedEvent['reason']): boolean {
    return reason === 'account_disabled' || reason === 'account_deleted' || reason === 'credentials_revoked';
}

/** API 키의 변경 — 그 키로 붙어 있는 연결을 끝내거나(삭제·비활성화·순환·스코프 제거) 만료 시각을 바꾼다(null = 무기한) */
export const API_KEY_CHANGED = 'api_key_changed';
export type ApiKeyChangedEvent = { apiKeyId: string; connections: 'end' | 'keep'; expiresAtMs: number | null };

const bus = new EventEmitter();
bus.setMaxListeners(50);

export function getEventBus(): EventEmitter {
    return bus;
}

/** 진행상황 발행 (fire-and-forget). 리스너 없으면 무해. */
export function emitAgentTaskProgress(ev: AgentTaskProgressEvent): void {
    bus.emit(AGENT_TASK_PROGRESS, ev);
}

/** 인증 철회 발행 (fire-and-forget). 리스너 없으면 무해. */
export function emitUserAuthRevoked(ev: UserAuthRevokedEvent): void {
    bus.emit(USER_AUTH_REVOKED, ev);
}

/** API 키 변경 발행 (fire-and-forget). 리스너 없으면 무해. */
export function emitApiKeyChanged(ev: ApiKeyChangedEvent): void {
    bus.emit(API_KEY_CHANGED, ev);
}
