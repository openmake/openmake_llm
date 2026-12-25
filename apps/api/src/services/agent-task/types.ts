/**
 * Agent Task 공용 타입/에러 — AgentTaskService 에서 분리 (파일 크기 가드).
 * @module services/agent-task/types
 */
import { AGENT_TASK_PARKED_REASON, AGENT_TASK_DEVICE_WAIT_REASON, AGENT_TASK_BROWSER_TAKEOVER_REASON, AGENT_TASK_PARK_REASONS } from '../../config/agent-task-park-reasons';
import type { ChatMessage } from '../../llm/types';
import type { AttachedFileInput } from '../chat-service/attach-context';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import type { AgentTaskUnattendedOrigin } from '../../config/role-model-fallback';

/** 스텝의 거절 표지(step-denial) — 서비스 루프가 진행 알림에 싣는다(AgentTaskService 의 파일 크기 가드로 여기서 다시 내보낸다). */
export type { AgentTaskStepDenial } from './step-denial';

export type AgentTaskUserRole = 'admin' | 'user' | 'guest';

/** 작업 실행의 추론 수준 — 'off' 는 종전 동작(턴 호출 think:false). */
export type AgentTaskThinkingLevel = 'off' | 'low' | 'medium' | 'high';
export const AGENT_TASK_THINKING_LEVELS: readonly AgentTaskThinkingLevel[] = ['off', 'low', 'medium', 'high'];

/** 루프 종료 사유를 명확히 구분하기 위한 내부 에러 */
export class AgentTaskAbort extends Error {
    constructor(public readonly kind: 'aborted' | 'timeout' | 'token_limit') {
        super(kind);
        this.name = 'AgentTaskAbort';
    }
}

/** 끊긴 시도까지 더한 누적이 마무리 턴의 토큰 기준에 닿았다 — 같은 물음을 되풀이하지 않고 그 턴을 마무리 턴으로 다시 시작하라는 뜻(turn-gate.afterLostTokens). */
export class TurnFinalizeNeeded extends Error {
    constructor() {
        super('finalize_needed');
        this.name = 'TurnFinalizeNeeded';
    }
}

/** 질문형 승인(ask_human·mcp_elicit)이 만료돼 작업을 주차(paused)로 내려놓는다(F16.7).
 *  던지는 쪽(turn-executor)이 체크포인트와 주차 표식을 남기고, AgentTaskService 는 실행만 끝낸다(슬롯 반납). */
export class AgentTaskParked extends Error {
    /** reason: 주차 표식과 같은 값 — 생략하면 질문 응답 대기(hitl_parked) */
    constructor(reason: string = AGENT_TASK_PARKED_REASON) {
        super(reason);
        this.name = 'AgentTaskParked';
    }
}

/** 실행 기록(실행 중 표식·외부 도구 영수증)을 저장하지 못했다 — fail-closed 모드(RECORD_FAIL_CLOSED)에서만 던진다.
 *  turn-executor 가 받아 그 호출을 실행하지 않고 안내를 도구 결과로 남긴다. message 는 모델에 보일 안내다. */
export class AgentTaskRecordError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'AgentTaskRecordError';
    }
}

/** 주차 표식 — agent_task_events.reason. 마지막 이벤트가 이 사유인 paused 작업이 주차 중이다. */
export { AGENT_TASK_PARKED_REASON, AGENT_TASK_DEVICE_WAIT_REASON, AGENT_TASK_BROWSER_TAKEOVER_REASON, AGENT_TASK_PARK_REASONS };

/** runaway 가드 — 한도 초과 시 종류별 AgentTaskAbort throw (AgentTaskService 에서 분리 — 파일 크기 가드).
 *  pausedMs(승인 대기 누적)는 활성 시간이 아니므로 타임아웃 예산에서 제외(4-1).
 *  budgetTokens 는 cache-usage.budgetTokens 의 값이다 — 낮게 센 누적과 실제 누적의 상한이 함께 들어 있다. */
export function assertWithinLimits(
    signal: AbortSignal, startedAt: number, pausedMs: number, budgetTokens: number,
    totalTimeoutMs: number = AGENT_TASK_LIMITS.TOTAL_TIMEOUT_MS,
): void {
    if (signal.aborted) throw new AgentTaskAbort('aborted');
    if (Date.now() - startedAt - pausedMs > totalTimeoutMs) {
        throw new AgentTaskAbort('timeout');
    }
    if (budgetTokens > AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS) {
        throw new AgentTaskAbort('token_limit');
    }
}

/** 작업 입력 첨부 파일 — 생성 라우트가 doc-extractor 로 추출·저장한 형태. */
export interface AgentTaskInputFile extends AttachedFileInput {
    /** 바이너리 문서(PDF/docx 등)에서 추출된 텍스트임 — workspace 기록 시 .txt 확장자 부여 */
    extracted?: boolean;
    /** multipart 업로드 원본의 디스크 저장 상대 경로(upload-store ROOT 기준) —
     *  base64(data) 대신 사용. 실행 시 샌드박스 uploads/ 로 스트리밍 복사. */
    storedPath?: string;
    /** 사용자가 붙인 파일이 아니라 작업을 맡긴 대화에 연결된 자료(chat-service/delegate-turn-context) — 파일로 쓰지 않고 목표에 붙인다.
     *  content 가 비었으면 넘긴 글은 없고 전역 메모리에 쓰지 않는 작업이라는 표시만이다. source 는 어느 자료였는지 — 다시 돌 때 지금 읽을 수 있는 것과 견준다.
     *  서버만 붙인다: 생성 라우트는 요청의 파일에서 정해진 필드만 옮긴다. */
    turnContext?: { sessionId: string; source: string };
}

/** PURE: 작업을 맡긴 대화의 자료 표시 — 있으면 이 작업은 전역 메모리에 쓰지 않는다(글이 비었어도) */
export function turnContextOf(files: readonly AgentTaskInputFile[] | undefined): AgentTaskInputFile | undefined {
    return files?.find((f) => !!f?.turnContext);
}

/** 종료 상태(completed·failed·cancelled)를 쓸 때의 요약 — onTerminal 이 받는다. */
export interface AgentTaskTerminalInfo {
    status?: string;
    error?: string | null;
    result?: string | null;
    /** 그때까지 누적된 모델 토큰 — 0 이면 모델 응답을 한 번도 받지 못했다. */
    totalTokens?: number;
}

export interface AgentTaskRunInput {
    taskId: string;
    goal: string;
    userId: string;
    userRole: AgentTaskUserRole;
    maxTurns: number;
    /** 사람이 지켜보지 않는 실행(예약·트리거) — 배정 외부 모델을 못 쓰면 묻지 않고 로컬로 전환한다(config/role-model-fallback).
     *  작업 행(agent_tasks.unattended_origin, 233)에도 남아 재개 때는 행 값을 쓴다 — 이 입력이 없으면 행 값.
     *  예약이면 승인 레지스트리의 무인 표시도 켠다(config/agent-task-approval) — 이 입력으로만 판단한다: 처음 실행은 예약 실행기·트리거가,
     *  다시 도는 실행(부팅 복구·주차 재개·후속 세그먼트)은 행 값을 싣는다. 사람이 다시 실행하는 /execute·/resume 은 싣지 않는다. */
    unattendedOrigin?: AgentTaskUnattendedOrigin;
    /** 이 실행에서 사용할 스킬 범위(skill_id 목록). 지정 시 활성 스킬 바인딩을 이 집합으로 제한.
     *  미지정/빈 배열이면 사용자 전체 활성 스킬 사용(기존 동작). */
    allowedSkills?: string[];
    /** 입력 첨부 파일(추출 텍스트+원본 base64) — 샌드박스 ON 이면 workspace(uploads/)에 기록,
     *  OFF 면 goal 메시지에 fileContext 로 주입(신규 시작에 한함). */
    files?: AgentTaskInputFile[];
    /** 입력 첨부 이미지(dataURL) — goal 메시지 vision 채널로 주입(신규 시작에 한함),
     *  샌드박스 ON 이면 uploads/ 에 원본 바이트로도 기록. */
    images?: string[];
    /** 승인 3모드(Manual/Auto/Skip) — 이 실행에 한해 전역 승인 정책을 override(비영속).
     *  all=전부 승인, high-risk=고위험만, none=전부 자동. 미지정 시 전역 TASK_SANDBOX_APPROVAL_POLICY. */
    approvalPolicy?: 'all' | 'high-risk' | 'none';
    /** 추론 수준(184) — 주 에이전트 턴 호출의 thinking. 미지정은 'off'(종전 동작). 서브에이전트·judge 는 대상이 아니다. */
    thinkingLevel?: AgentTaskThinkingLevel;
    /** 이 실행의 총 타임아웃(ms) override — 미지정 시 전역 TOTAL_TIMEOUT_MS. 예약(무인) task 는
     *  무거운 생성 워크플로우를 위해 더 긴 SCHEDULE_TOTAL_TIMEOUT_MS 를 넘긴다. */
    totalTimeoutMs?: number;
    /** Cowork D1a: 실행 백엔드 — 'local' 이면 로컬 브리지(RemoteExecutor)로 도구를 위임.
     *  LOCAL_EXECUTOR_ENABLED + 디바이스 연결 필요, 승인 정책은 'all' 강제. 미지정=sandbox. */
    executor?: 'sandbox' | 'local';
    /** 로컬 실행 대상 브리지 디바이스(101, 다중 디바이스) — 미지정은 최근 접속 폴백. */
    deviceId?: string;
    /** 로컬 실행 대상 폴더(102, 폴더 선택) — 연결 루트 기준 상대경로. 미지정=루트. */
    folderRel?: string;
    /** 종료 상태를 쓴 직후 불린다 — 예약 실행이 결과를 예약에 반영한다(schedule-outcome). false 로 풀리면 종료 푸시를 생략한다. */
    onTerminal?: (t: AgentTaskTerminalInfo) => Promise<boolean>;
    /** 모델 장애 때 모델 대기 주차 대신 실패한다 — 무인 표시(예약)와 함께일 때만(model-wait). 그 실패를 받아 다시 실행할 쪽
     *  (예약 결과 반영의 모델 미도달 재실행, schedule-outcome)이 붙는 예약 실행기의 처음 실행만 싣는다 — 처음 실행의 종전 동작을
     *  바꾸지 않으려고 결과 반영을 끈 설정에서도 싣는다. 다시 도는 실행(부팅 복구·주차 재개·후속 세그먼트)은 결과 반영이 없어
     *  싣지 않는다 — 주차해 모델을 기다린다. 메모리 표시가 아니라 실행마다의 입력이라 주차했다 재개한 실행으로 이어지지 않는다. */
    failOnModelOutage?: boolean;
    /** resume(이어하기): 기존 end-of-turn checkpoint 에서 복원 */
    resume?: {
        conversation: ChatMessage[];
        fromTurn: number;
        fromStep: number;
        /** 체크포인트와 함께 저장된 계획(agent_tasks.plan) — 런타임에 복원(124). */
        plan?: unknown;
    };
}

/** 체인 예산 — 루트 작업의 long_running 열(188). cancelled 는 체인 취소 표식. */
export interface LongRunningBudget {
    maxDurationMs: number;
    maxTotalTokens: number;
    maxSegments: number;
    /** 루트 생성 시각(epoch ms) — 표시용. 예산 판정은 chainUsedMs(주차 제외 누적)로 한다. */
    startedAt: number;
    cancelled?: boolean;
}

/** 이어가기 사유 — turn-gate 의 FinalTurnReason 에 'time'(세그먼트 시간 상한 임박, 체인 전용)을 더한 집합. */
export type ContinuationReason = 'turns' | 'tokens' | 'context' | 'time';

/** 후속 작업의 continuation 열(188) — 앞 세그먼트가 넘긴 것. 누적 사용량은 이 행까지의 합이다. */
export interface ContinuationInfo {
    fromTaskId: string;
    /** 루트가 0, 첫 후속이 1 … */
    segmentIndex: number;
    reason: ContinuationReason;
    /** 인계 요약 전문(HANDOFF_SUMMARY_MARKER 로 시작) — 후속 작업의 첫 사용자 메시지. */
    summary: string;
    chainUsedMs: number;
    chainUsedTokens: number;
    /** 로컬 실행 worktree 요청에 쓸 키 — 앞 세그먼트의 키를 물려받는다(없으면 자기 id). 체인이 worktree 하나를 잇는다. */
    worktreeKey?: string;
}
