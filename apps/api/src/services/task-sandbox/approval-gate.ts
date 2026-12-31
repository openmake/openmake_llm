/**
 * ============================================================
 * Task Tool Approval Gate — HITL 승인 게이트 (Manus화 Phase 1 / C1)
 * ============================================================
 *
 * 자율 에이전트가 영속 샌드박스 도구(셸/파일/네트워크)를 실행하기 전, 정책에 따라
 * 사용자 승인을 요구한다. 정책 'all'(기본)은 모든 도구 호출을 승인 대기시킨다.
 *
 * `AgentTaskService.ts:296` 이 예고한 "write 도구 추가 시 gate 필요"를 충족한다.
 * resume(이어하기)는 continuation 일 뿐 승인 게이트가 아니었으므로 신규 구축.
 *
 * 구조: in-loop 대기 — task 는 in-memory 장수 백그라운드 프로세스이므로, 도구 실행 직전
 * Promise 로 승인을 await 한다(timeout/abort 시 자동 거절). 승인은 REST 가 resolve.
 *
 * @module services/task-sandbox/approval-gate
 */
import type { TaskSandboxApprovalPolicy } from '../../config/task-sandbox';
import { isSensitivePath } from './sensitive-paths';
import { redactApprovalArgs, redactApprovalPreview } from './approval-redact';
import { approvalFloorReason, floorDeniedUnderPolicy, writeTargetPath } from './approval-floor';
import { createLogger } from '../../utils/logger';
import { getPool } from '../../data/models/unified-database';
import { classifyToolRisk, policyRequiresApproval, isThirdPartyTool, requiredToolsAllBlocked, HITL_ALWAYS_WAIT_TOOLS, HITL_PARK_ALWAYS_TOOLS, type ToolRiskClass } from '../../config/tool-policy';
import { AgentTaskApprovalRepository, ApprovalOutcomeUnknownError, hashApprovalArgs, type ApprovalRow } from '../../data/repositories/agent-task-approval-repository';
import { getConfig } from '../../config/env';
import { AGENT_TASK_LIMITS, APPROVAL_RECENT_WINDOW_MS } from '../../config/runtime-limits';
import { UNATTENDED_APPROVAL_OUTCOME, resolveUnattendedOutcome } from '../../config/agent-task-approval';
import { auditSecurityEvent } from '../../security/security-audit';
import { hashToolArgs } from '../../utils/args-hash';
import type { ApprovalSlotPort } from '../agent-task/approval-slot-port';
import type { ApprovalServer, ServerRefusal } from '../../tool-contract/canonical-tool-name';

const logger = createLogger('TaskApprovalGate');

/** 사람 없이 내린 승인 거절 감사(S10, fire-and-forget) — 인자 값은 넣지 않는다(해시만). 대기 없는 채팅 서브에이전트 거절도 쓴다. */
export function auditAutoRejected(
    input: { taskId: string; userId: string; toolName: string; args: Record<string, unknown> },
    reason: 'policy_floor' | 'unattended', deniedFloor: string | null,
): void {
    void auditSecurityEvent({
        action: 'security.approval_auto_rejected',
        userId: input.userId,
        resourceType: 'agent_task',
        resourceId: input.taskId,
        details: { toolName: input.toolName, reason, floor: deniedFloor ?? undefined, argsHash: hashToolArgs(input.args) },
    }).catch(() => undefined);
}

/** 디바이스(로컬 브리지)가 실행 직전 자체 확인하는 코드 실행 도구 — 서버 승인 중복이라 skip 대상. */
const DEVICE_GATED_SHELL = new Set(['bash', 'python_execute']);

/** PURE: 도구 호출이 승인을 요구하는지 정책에 따라 판정 — 규칙은 config/tool-policy 의 위험 등급표
 *  (종전 이름 목록 HIGH_RISK_TOOLS/NO_APPROVAL_TOOLS 를 등급 × 정책으로 대체, 판정 결과는 동일).
 *  opts.deviceGatesShell=true(로컬 브리지 실행)면 exec 계열(bash/python_execute)은 디바이스가
 *  실행 직전 사용자 확인을 강제하므로 서버측 승인을 skip 한다(이중 프롬프트 제거). 파일/기타
 *  도구는 디바이스가 다이얼로그를 띄우지 않으므로 정책대로 서버 승인을 유지한다.
 *  자격증명 파일 쓰기(isSensitiveWrite)는 high-risk 에서도 승인 — 종전엔 `.env`·키 파일 덮어쓰기가
 *  서버 승인도 디바이스 확인도 없이 통과했다(로컬 브리지의 write kind 는 confirmExec 대상이 아니다).
 *  바닥 호출(approval-floor — 지시 파일 쓰기 포함)도 high-risk 에서 승인한다: 자동승인에서도 묻는 호출이 정책에서 빠지면 안 된다.
 *  사용자 메모리 쓰기(memory_write)는 정책 none 에서도 승인한다 — 사람이 문장을 보지 않은 채 메모리에 남는 길을 두지 않는다.
 *  정책 none 에서 나머지 바닥(credential_write·third_party_tool·instruction_write)도 true 를 돌려 게이트로 올린다 —
 *  ApprovalRegistry.request 가 묻지 않고 policy_floor 로 거절한다(2026-10-22 S1). 채팅 서브에이전트(skipApprovalGate)는 대기만 건너뛰고 같은 판정으로 거절한다(#1469).
 *  opts.taintedContext=true(외부 내용이 들어온 채팅 문맥, W3 S3)면 정책 none 이 아닌 한 읽기·제어 등급이 아닌 호출은 모두 묻는다
 *  (제어 등급 — ask_human·plan_* 등 — 은 부작용이 없고 정책 all 도 묻지 않는다).
 *  opts.siteGoverned=true(로컬 브라우저 — 서버가 사이트 정책으로 액션을 훑은 호출)면 high-risk 에서 browser 를 등급(network)으로
 *  묻지 않는다: 허용 목록 밖 쓰기·누르기는 위의 site_write 바닥이 이미 잡았고, 남은 것은 읽기와 허용 목록 안 쓰기다
 *  (설계 "읽기는 자유"). 종전엔 읽기까지 매번 물어 작업당 7~10회 승인이 났다. 정책 all 은 종전대로 전부 묻는다. */
export function requiresApproval(
    policy: TaskSandboxApprovalPolicy,
    toolName: string,
    args: Record<string, unknown>,
    opts: { deviceGatesShell?: boolean; siteGoverned?: boolean; taintedContext?: boolean } = {},
): boolean {
    if (opts.deviceGatesShell && DEVICE_GATED_SHELL.has(toolName)) return false;
    const floor = approvalFloorReason(toolName, args);
    if (policy === 'none' && floor !== null) return true;
    if (floor === 'memory_write' || floor === 'site_write' || floor === 'site_upload') return true;
    if (opts.taintedContext && policy !== 'none') {
        const risk = classifyToolRisk(toolName, args);
        if (risk !== 'read' && risk !== 'control') return true;
    }
    if (opts.siteGoverned && toolName === 'browser' && policy === 'high-risk') return false;
    return policyRequiresApproval(policy, classifyToolRisk(toolName, args),
        isSensitiveWrite(toolName, args) || floor !== null, isThirdPartyTool(toolName, args));
}

/** PURE: 이 호출이 자격증명 파일을 바꾸려 하는가. args 미지({})면 false(보수 판정 — 강등 계산과 동일 계약). */
export function isSensitiveWrite(toolName: string, args: Record<string, unknown>): boolean {
    const target = writeTargetPath(toolName, args);
    return target !== null && isSensitivePath(target);
}

type ApprovalDecision = 'approved' | 'rejected';
/** 거절 사유 — 'timeout'(무응답 만료) 은 사용자 부재 신호로, 명시 거절('user')과 달리
 *  HITL 무응답 강등(연속 N회 시 승인 필요 도구 제거 → 산출물 유도)의 카운트 대상이다.
 *  'parked'(F16.7): 질문형 승인이 만료됐지만 AGENT_TASK_HITL_PARK_ON_TIMEOUT 이라(model_switch 는 플래그 무관 — HITL_PARK_ALWAYS_TOOLS)
 *  저장소에 pending 으로 남긴 경우 — 호출부는 작업을 주차(AgentTaskParked)하고, 답이 오면 재개된 작업이 같은 호출에서 결정을 이어받는다.
 *  'unattended': 무인 작업(예약 실행)이라 기다리지 않고 설정된 결론으로 끝낸 경우 — 사용자의 거절이 아니다.
 *  'policy_floor': 정책 none 에서 바닥 호출(승인할 사람이 없으므로 거절).
 *  'server_unread'·'server_ambiguous': 어느 서버로 갈지 고를 수 없어 묻지 않았다(ServerRefusal) — 거절이 아니라 오류다.
 *  'unsaved': 요청이 저장됐는지 몰라 묻지 않고 끝냈다 — 역시 오류다. 'server_changed': 같은 호출을 다른 서버로 물어 닫혔다. 둘 다 무응답으로 세지 않는다. */
export type ApprovalRejectReason = 'timeout' | 'user' | 'abort' | 'parked' | 'unattended' | 'policy_floor' | 'unsaved' | 'server_changed' | ServerRefusal['reason'];

/** 승인 요청의 해소 결과 — 결정 + (ask_human 자유텍스트 응답 시) 사용자 답변 본문. */
export interface ApprovalResult {
    decision: ApprovalDecision;
    /** rejected 인 경우에만 채워짐 — 무응답 만료/명시 거절/실행 중단 구분. */
    reason?: ApprovalRejectReason;
    /** answer() 로 해소되면 ask_human 질문에 대한 사용자 자유텍스트 답변, 사유를 적은 거절이면 그 사유. */
    text?: string;
    /** 승인 대기에 소요된 시간(ms) — pause-aware 타임아웃(4-1)이 총 예산에서 제외하는 데 사용. */
    waitedMs: number;
    /** 아직 소비 표시하지 않은 저장된 답 — 호출부가 결과 스텝을 저장한 뒤 부른다(그 전에 끊기면 재개가 같은 답을 다시 쓴다). */
    consume?: () => Promise<void>;
}

/** 내부 결정 — 결정자(REST actorId)는 agent_task_approvals.decided_by 로만 가고 호출자 결과에는 싣지 않는다. stored 는 이미 저장된 답(wakeAnswered). */
type ApprovalDecisionInput = Omit<ApprovalResult, 'waitedMs' | 'consume'> & { decidedBy?: string; stored?: boolean };

/**
 * PURE: HITL 무응답 강등 — 승인을 요구할 도구(+승인 정책과 무관하게 항상 사람을 기다리는
 * ask_human)를 도구 세트에서 제거한다. 사용자 부재 시 남은 턴을 승인 불요 경로로 강제해
 * "대기→만료 반복으로 예산만 소진하고 산출물 0" 대신 확보한 정보로 마무리하게 한다.
 * ⚠️ args 미지 상태의 보수 판정({}) — high-risk 정책의 file_ops(delete 만 승인 대상)처럼
 * 인자 의존 도구는 남는다(해당 호출은 여전히 게이트에서 거절되고, 강등 nudge 가 우회를 지시).
 * 결과를 쓰려면 다른 도구가 필요한 도구(add-on 선언)는 그 도구가 모두 여기서 빠지면 함께 뺀다 — 쓸 수 없는 결과만 받는 막다른 길.
 */
export function stripApprovalGatedTools<T extends { function: { name: string } }>(
    tools: T[],
    policy: TaskSandboxApprovalPolicy,
    opts: { deviceGatesShell?: boolean } = {},
): T[] {
    const gated = (name: string): boolean => HITL_ALWAYS_WAIT_TOOLS.has(name) || requiresApproval(policy, name, {}, opts);
    return tools.filter((t) => !gated(t.function.name) && !requiredToolsAllBlocked(t.function.name, gated));
}

export interface PendingApproval {
    approvalId: string;
    taskId: string;
    userId: string;
    toolName: string;
    /** 승인함에 보이는 사본 — 비밀 값은 가려져 있다(approval-redact). 실행은 호출부가 가진 원래 인자로 한다. */
    args: Record<string, unknown>;
    createdAt: number;
    /** 위험 등급(config/tool-policy) — 승인함이 "왜 승인이 필요한지"를 보여 주는 근거(125). */
    riskClass: ToolRiskClass;
    /** 자격증명 파일을 바꾸는 호출(high-risk 상향 사유). */
    sensitive: boolean;
    /** 실행 전 미리보기(unified diff, 138) — 파일 도구 외 undefined */
    preview?: string;
    /** 현재 담당자(138) — 없으면 소유자(userId). 이관·에스컬레이션으로 바뀐다 */
    assigneeUserId?: string;
    /** 대상 서버(259) — 외부 서버 호출이면 이름을 도구 이름 옆에 보인다. 정하지 못했으면 id 가 없다 */
    serverName?: string; serverId?: string;
}

interface Waiter {
    pending: PendingApproval;
    resolve: (r: ApprovalDecisionInput & { waitedMs: number }) => void;
    timer: NodeJS.Timeout;
    /** 자동승인에서도 묻는 바닥 호출(approval-floor) — 요청 시점의 원래 인자로 판정해 둔다. */
    floor: boolean;
    /** 자리가 없어 결정을 저장하는 중 — 그동안 온 두 번째 결정·중단·타이머는 무시한다(waiter 는 남아 철회는 consumed). */
    saving?: boolean;
}

/** 영속 저장소 계약(124) — 테스트는 생략(메모리만), 운영은 AgentTaskApprovalRepository. */
export type ApprovalStore = Pick<AgentTaskApprovalRepository,
    'insertPending' | 'markDecided' | 'listPending' | 'getPending' | 'takeoverForCall' | 'expirePendingForTask'>
    & Partial<Pick<AgentTaskApprovalRepository, 'getById' | 'revokeUnconsumed' |'listRecentDecisions' | 'recordEvent' | 'reassign' | 'extendPending' | 'voidUnconsumedForTask' | 'markConsumed' | 'consumeDecidedForCall'>>;

/** 기본 슬롯 포트 — 동시성 큐. 첫 사용 때 불러온다(테스트·채팅 경로가 큐 모듈을 끌어오지 않게). */
function defaultSlotPort(): ApprovalSlotPort {
    return (require('../agent-task/approval-slot-port') as typeof import('../agent-task/approval-slot-port')).queueApprovalSlotPort;
}

function rowToPending(r: ApprovalRow): PendingApproval {
    const args = r.args ?? {};
    return {
        approvalId: r.approval_id, taskId: r.task_id, userId: r.user_id, toolName: r.tool_name, args,
        createdAt: new Date(r.created_at).getTime(),
        riskClass: (r.risk_class as ToolRiskClass | null) ?? classifyToolRisk(r.tool_name, args),
        sensitive: isSensitiveWrite(r.tool_name, args),
        ...(r.preview ? { preview: r.preview } : {}),
        ...(r.assignee_user_id ? { assigneeUserId: r.assignee_user_id } : {}),
        ...(r.server_name ? { serverName: r.server_name } : {}),
        ...(r.server_id ? { serverId: r.server_id } : {}),
    };
}

/**
 * 대기 승인 레지스트리 (싱글톤). task 백그라운드 프로세스가 request() 로 대기하고
 * REST(approve/reject)가 resolve 한다. 메모리 waiter 가 실행 중 대기의 SoT 이고, 저장소(124)는
 * 그 그림자다 — 프로세스가 내려가도 승인함에 pending 이 남고, 그때 내린 결정은 재개된 작업이
 * 같은 호출을 다시 요청할 때 이어받는다. 저장소 오류는 전부 삼킨다(fail-open).
 */
export class ApprovalRegistry {
    private waiters = new Map<string, Waiter>();
    private seq = 0;
    /** task 자동승인(4-2) — 사용자가 "나머지 모두 승인"을 누른 task 집합. 종료 시 해제. */
    private autoApproveTasks = new Set<string>();
    /** 무인 작업(예약 실행) — 승인할 사람이 없어 승인 요청을 기다리지 않고 설정된 결론으로 끝낸다. 메모리뿐이다 — 다시 도는 실행(부팅 복구·주차 재개·후속 세그먼트)은 실행 서비스가 행의 무인 출처로 다시 켠다. */
    private unattendedTasks = new Set<string>();
    /** 진행 중인 closeTask 정리 — 같은 작업의 이어받기는 이게 끝난 뒤에만 한다(취소 직후 재실행이 취소 전 승인을 소비하지 않게). */
    private closing = new Map<string, Promise<void>>();

    /** slots — 승인 대기 중 실행 슬롯 양보·되찾기(기본은 동시성 큐). 테스트는 가짜를 넣는다. */
    constructor(private readonly store?: ApprovalStore, private readonly slots?: ApprovalSlotPort) {}

    private get slotPort(): ApprovalSlotPort { return this.slots ?? defaultSlotPort(); }

    private async persist<T>(fn: (s: ApprovalStore) => Promise<T>, failed?: (e: unknown) => void): Promise<T | undefined> {
        if (!this.store) return undefined;
        try { return await fn(this.store); } catch (e) {
            failed?.(e);
            logger.warn(`승인 영속 실패(무시): ${e instanceof Error ? e.message : e}`);
            return undefined;
        }
    }

    /** 대기 중인 승인 요청 — 메모리 waiter + 저장소의 살아 있는 pending(프로세스가 내려간 작업분). */
    async list(userId: string): Promise<PendingApproval[]> {
        // 담당자(138)가 있으면 그 사람의 승인함에, 없으면 소유자의 승인함에 — 저장소 listPending 과 같은 규칙
        const live = [...this.waiters.values()].map((w) => w.pending).filter((p) => (p.assigneeUserId ?? p.userId) === userId);
        const rows = (await this.persist((s) => s.listPending(userId))) ?? [];
        const seen = new Set(live.map((p) => p.approvalId));
        return [...live, ...rows.filter((r) => !seen.has(r.approval_id)).map(rowToPending)];
    }

    async get(approvalId: string): Promise<PendingApproval | undefined> {
        const live = this.waiters.get(approvalId)?.pending;
        if (live) return live;
        const row = await this.persist((s) => s.getPending(approvalId));
        return row ? rowToPending(row) : undefined;
    }

    /** 이미 결정된 것까지 포함한 승인 한 건 — 철회의 주체 확인용(get 은 대기 중만 돌려준다). */
    async find(approvalId: string): Promise<PendingApproval | undefined> {
        const live = this.waiters.get(approvalId)?.pending;
        if (live) return live;
        const row = await this.persist(async (s) => s.getById?.(approvalId));
        return row ? rowToPending(row) : undefined;
    }

    /**
     * task 자동승인 설정(4-2) — 이후 이 task 의 승인 요청은 즉시 approved 로 해소된다.
     * ⚠️ ask_human·mcp_elicit(HITL_ALWAYS_WAIT_TOOLS)은 제외(질문의 목적 자체가 사람 응답). 바닥 호출(approval-floor —
     * 자격증명 파일 쓰기·외부 MCP 도구)도 제외 — 전체 허용에서도 계속 묻는다. 현재 대기 중인 동일 task 의
     * 승인들도 즉시 해소한다. task 종료 시 clearAutoApprove 로 해제(잔존 방지).
     */
    setAutoApprove(taskId: string, enabled: boolean): void {
        if (!enabled) { this.autoApproveTasks.delete(taskId); return; }
        this.autoApproveTasks.add(taskId);
        // 살아 있는 waiter 는 아래서 즉시 해소되고, 저장소의 pending 도 승인으로 닫는다(승인함 잔존 방지).
        void this.persist(async (s) => {
            for (const r of await s.listPending([...this.waiters.values()].find((w) => w.pending.taskId === taskId)?.pending.userId ?? '')) {
                if (r.task_id === taskId && !HITL_ALWAYS_WAIT_TOOLS.has(r.tool_name) && approvalFloorReason(r.tool_name, r.args ?? {}) === null) await s.markDecided(r.approval_id, 'approved');
            }
        });
        for (const w of [...this.waiters.values()]) {
            if (w.pending.taskId === taskId && !HITL_ALWAYS_WAIT_TOOLS.has(w.pending.toolName) && !w.floor) {
                w.resolve({ decision: 'approved', waitedMs: Date.now() - w.pending.createdAt });
            }
        }
        logger.info(`[${taskId}] 자동승인 활성 — 이후 도구 호출은 승인 없이 진행 (ask_human·mcp_elicit·바닥 호출 제외)`);
    }

    /**
     * 주차된 작업(승인을 기다리다 실행 자리를 반납해 살아 있는 대기자가 없다)의 저장된 승인 대기를 자동승인으로 닫는다.
     * 계속 물어야 하는 호출(질문·바닥 호출)이 남으면 재개해도 그 자리에서 다시 멈추므로 false — 모두 닫았을 때만 true(부르는 쪽이 재개한다).
     */
    async approveParked(taskId: string, userId: string): Promise<boolean> {
        if ([...this.waiters.values()].some((w) => w.pending.taskId === taskId)) return false; // 살아 있는 대기는 setAutoApprove 가 해소한다
        return (await this.persist(async (s) => {
            const rows = (await s.listPending(userId)).filter((r) => r.task_id === taskId);
            const kept = rows.filter((r) => HITL_ALWAYS_WAIT_TOOLS.has(r.tool_name) || approvalFloorReason(r.tool_name, r.args ?? {}) !== null);
            for (const r of rows) if (!kept.includes(r)) await s.markDecided(r.approval_id, 'approved', undefined, userId);
            return rows.length > 0 && kept.length === 0;
        })) ?? false;
    }

    isAutoApprove(taskId: string): boolean { return this.autoApproveTasks.has(taskId); }

    /** 무인 작업 표시 — 실행 서비스가 예약 출처 실행의 시작 때 켠다(config/agent-task-approval marksUnattendedApproval). 작업 종료(closeTask) 때 풀린다. */
    setUnattended(taskId: string, enabled: boolean): void {
        if (enabled) this.unattendedTasks.add(taskId); else this.unattendedTasks.delete(taskId);
    }

    /** 무인 작업(예약 실행)인가 — 승인 게이트·모델 자동 전환이 보고, 모델 대기(model-wait)는 실행 입력 failOnModelOutage 와 함께 본다 */
    isUnattended(taskId: string): boolean { return this.unattendedTasks.has(taskId); }

    /** 이 호출이 자동승인으로 대기 없이 통과하는가 — 바닥 검사가 전체 허용보다 먼저다. 선실행·서브 도구 선별도 이 판정을 쓴다. */
    autoApproves(taskId: string, toolName: string, args: Record<string, unknown>): boolean {
        return this.autoApproveTasks.has(taskId) && !HITL_ALWAYS_WAIT_TOOLS.has(toolName) && approvalFloorReason(toolName, args) === null;
    }

    /**
     * 만료 시 주차할 수 있는가(F16.7) — 질문형 도구 + 플래그 ON(늘 주차하는 질문은 플래그 무관) + 대기 연장을 영속할 저장소
     * (없으면 재개할 근거가 없다).
     */
    private canPark(toolName: string): boolean {
        return HITL_ALWAYS_WAIT_TOOLS.has(toolName) && !!this.store?.extendPending
            && (HITL_PARK_ALWAYS_TOOLS.has(toolName) || getConfig().agentTaskHitlParkOnTimeout);
    }

    /** 유예 후 주차 시각(ms) — 호출부가 재개 지점이 있다고 알린(parkable) 대기만. 0 이면 유예 없음(종전 만료 경로). */
    private parkGraceMs(parkable: boolean | undefined, timeoutMs: number): number {
        const grace = AGENT_TASK_LIMITS.HITL_PARK_GRACE_MS;
        return parkable && grace > 0 && this.store?.extendPending ? Math.min(grace, timeoutMs) : 0;
    }

    clearAutoApprove(taskId: string): void { this.autoApproveTasks.delete(taskId); }

    /**
     * 승인을 요청하고 결정(approved/rejected)을 await. timeout/abort 시 'rejected'.
     * onPending 콜백으로 호출부가 알림(web-push/WS)·상태('paused')를 발행한다.
     * 자동승인 task(HITL_ALWAYS_WAIT_TOOLS·바닥 호출 제외)는 대기 없이 즉시 approved.
     */
    async request(
        /** server — 이 호출의 대상 서버(259). 저장된 결정은 서버까지 같을 때만 이어받는다. */
        input: { taskId: string; userId: string; toolName: string; args: Record<string, unknown>; preview?: string; server?: ApprovalServer | null },
        /** parkable — 부모 작업의 턴 실행 경로처럼 주차 후 같은 호출로 재개할 수 있는 대기(유예 후 주차 대상). */
        /** policy — 이 호출을 승인 대상으로 올린 정책. 요청 이벤트에 남겨 "왜 물었는지"를 나중에 되짚는다(정책은 env·작업별로 달라진다). */
        /** parkDeferred — parked 를 받아도 곧바로 주차하지 못하는 대기(mcp_elicit: 도구 호출이 끝난 뒤 주차). 슬롯을 양보하지 않는다. */
        opts: { timeoutMs: number; signal?: AbortSignal; onPending?: (p: PendingApproval) => void; parkable?: boolean; parkDeferred?: boolean; policy?: TaskSandboxApprovalPolicy },
    ): Promise<ApprovalResult> {
        if (this.autoApproves(input.taskId, input.toolName, input.args)) {
            return { decision: 'approved', waitedMs: 0 };
        }
        const deniedFloor = opts.policy === 'none' ? floorDeniedUnderPolicy('none', input.toolName, input.args) : null;
        if (deniedFloor) {
            logger.info(`[${input.taskId}] 정책 none — 바닥 호출(${deniedFloor}) 거절: ${input.toolName}`);
            auditAutoRejected(input, 'policy_floor', deniedFloor);
            return { decision: 'rejected', reason: 'policy_floor', waitedMs: 0 };
        }
        // 무인 작업 — 기다려도 승인할 사람이 없다. 질문 도구는 종전대로 답을 기다린다(예약의 기본 동작을 바꾸지 않는다).
        if (this.unattendedTasks.has(input.taskId) && !HITL_ALWAYS_WAIT_TOOLS.has(input.toolName)) {
            const outcome = resolveUnattendedOutcome(UNATTENDED_APPROVAL_OUTCOME, approvalFloorReason(input.toolName, input.args) !== null);
            if (outcome !== 'wait') {
                logger.info(`[${input.taskId}] 무인 실행 — 승인 대기 없이 ${outcome === 'approve' ? '통과' : '거절'}: ${input.toolName}`);
                if (outcome === 'reject') auditAutoRejected(input, 'unattended', null);
                return outcome === 'approve' ? { decision: 'approved', waitedMs: 0 } : { decision: 'rejected', reason: 'unattended', waitedMs: 0 };
            }
        }
        // 재시작 후 이어받기(124): 같은 호출에 이미 내려진 결정이 있으면 대기 없이 소비하고,
        // 살아 있는 pending 이 있으면 그 id 를 그대로 써서 승인함의 항목이 바뀌지 않게 한다.
        const argsHash = hashApprovalArgs(input.args);
        // 저장소가 없으면(테스트·비영속) 대기 등록까지 동기적으로 끝낸다 — 호출 직후 list() 가 보이도록.
        if (this.store) await this.closing.get(input.taskId);
        // 취소 때 무효화가 실패해 남은 취소 전 결정은 이어받기가 스스로 거른다(저장소의 마지막 취소 전이 기준 — 재시작 뒤에도 유지)
        let prior = this.store ? await this.persist((s) => s.takeoverForCall(input.taskId, input.toolName, argsHash, input.server?.serverId ?? null)) : undefined;
        // 오래된 미소비 승인은 쓰지 않고 다시 묻는다 — 승인함 "최근 결정" 창을 벗어나면 사용자가 볼 수도 철회할 수도 없다.
        // 질문 도구의 답은 권한이 아니라 사용자의 답이라 그대로 이어받는다. 이어받기가 이미 소비 표시를 했으므로 행은 다시 쓰이지 않는다.
        if (prior?.status === 'approved' && !HITL_ALWAYS_WAIT_TOOLS.has(input.toolName)
            && prior.decided_at && Date.now() - new Date(prior.decided_at).getTime() > APPROVAL_RECENT_WINDOW_MS) {
            logger.info(`[${input.taskId}] 오래된 승인이라 다시 묻습니다: ${input.toolName}`);
            prior = undefined;
        }
        if (prior && prior.status !== 'pending') {
            // abort 우선 — 이어받기를 기다리는 사이 취소됐으면 결정과 무관하게 abort(호출부는 승인 뒤 중단 신호를 다시 보지 않는다)
            if (opts.signal?.aborted) return { decision: 'rejected', reason: 'abort', waitedMs: 0 };
            logger.info(`[${input.taskId}] 재시작 전 결정 이어받음(${prior.status}): ${input.toolName}`);
            const carried = { waitedMs: 0, ...(prior.answer_text ? { text: prior.answer_text } : {}), ...(prior.consumed_at ? {} : { consume: this.consumer(prior.approval_id) }) };
            return prior.status === 'approved' ? { decision: 'approved', ...carried } : { decision: 'rejected', reason: 'user', ...carried };
        }
        const approvalId = prior?.approval_id ?? `apv_${input.taskId}_${Date.now().toString(36)}_${this.seq++}`;
        const riskClass = classifyToolRisk(input.toolName, input.args);
        // 저장·표시는 가린 사본으로 — 결속(argsHash)·위험 판정은 위에서 원래 인자로 끝냈다.
        const core = { taskId: input.taskId, userId: input.userId, toolName: input.toolName, args: redactApprovalArgs(input.toolName, input.args) };
        const preview = redactApprovalPreview(input.preview);
        const pending: PendingApproval = {
            approvalId, ...core, createdAt: prior ? new Date(prior.created_at).getTime() : Date.now(),
            riskClass, sensitive: isSensitiveWrite(input.toolName, input.args),
            ...(preview ? { preview } : prior?.preview ? { preview: prior.preview } : {}),
            ...(input.server ? { serverName: input.server.serverName, ...(input.server.serverId ? { serverId: input.server.serverId } : {}) } : {}),
        };
        if (!prior && this.store) {
            let unknown = false; // 저장됐는지 모르면 묻지도 실행하지도 않는다. 저장하지 못한 것이 분명하면 메모리로만 묻는다
            const closed = await this.persist((s) => s.insertPending({ approvalId, ...core, argsHash, riskClass, timeoutMs: opts.timeoutMs, preview, ...(input.server ?? {}) }),
                (e) => { unknown = e instanceof ApprovalOutcomeUnknownError; });
            if (unknown) return { decision: 'rejected', reason: opts.signal?.aborted ? 'abort' : 'unsaved', waitedMs: 0 };
            // 같은 호출을 다른 서버로 물어 둔 대기는 행이 닫혔으므로 답 없이 끝낸다 — 닫힌 카드의 답으로 실행하지 않는다
            for (const id of closed || []) this.waiters.get(id)?.resolve({ decision: 'rejected', reason: 'server_changed', waitedMs: 0 });
            void this.event(approvalId, 'requested', null, { toolName: input.toolName, riskClass, ...(opts.policy ? { policy: opts.policy } : {}) });
        }
        // 슬롯 양보(재시도 카드가 대기열을 막는 문제) — parked 를 받으면 그 자리에서 주차하는 재개 가능한 대기만.
        // 결정 때 자리가 없으면 결정을 미소비로 저장하고 주차로 넘기므로, 넘길 곳(대기 연장 저장소)이 있어야 한다.
        const yieldable = !!opts.parkable && !opts.parkDeferred && !!this.store?.extendPending;
        return new Promise<ApprovalResult>((resolvePromise) => {
            const settle = ({ decidedBy, stored, ...r }: ApprovalDecisionInput) => {
                const w = this.waiters.get(approvalId);
                if (!w || w.saving) return;
                clearTimeout(w.timer);
                const noSlot = yieldable && r.reason !== 'abort' && r.reason !== 'parked' && !this.slotPort.tryReclaimSlot(input.taskId);
                if (stored) {
                    // 답이 이미 저장돼 있다 — 자리가 있으면 바로 쓰고, 없으면 주차해 재개가 이어받는다
                    this.waiters.delete(approvalId);
                    if (noSlot) this.slotPort.resumeAfterRelease(input.taskId);
                    resolvePromise({
                        ...(noSlot ? { decision: 'rejected' as const, reason: 'parked' as const } : { ...r, consume: this.consumer(approvalId) }),
                        waitedMs: Date.now() - pending.createdAt,
                    });
                    return;
                }
                if (noSlot) {
                    w.saving = true;
                    void this.saveForPark(approvalId, input.taskId, r, decidedBy, opts.signal,
                        (res) => resolvePromise({ ...res, waitedMs: Date.now() - pending.createdAt }));
                    return;
                }
                this.waiters.delete(approvalId);
                if (r.decision === 'rejected') logger.info(`[${input.taskId}] 승인 거절/만료(${r.reason}): ${input.toolName}`);
                // 주차(F16.7) — 결정이 아니라 대기 연장: 행은 pending 으로 남아 승인함에 계속 보이고, 답은 재개된 작업이 소비한다
                if (r.reason === 'parked') void this.persist((s) => s.extendPending!(approvalId, AGENT_TASK_LIMITS.HITL_PARK_MAX_MS));
                // 살아 있는 waiter 의 결정은 즉시 실행(소비)된다 — consumed 표시로 재시작 이어받기·철회(138) 대상에서 뺀다
                else void this.persist((s) => s.markDecided(approvalId,
                    r.decision === 'approved' ? 'approved' : r.reason === 'timeout' ? 'expired' : r.reason === 'abort' || r.reason === 'server_changed' ? 'aborted' : 'rejected',
                    r.text, decidedBy, true));
                resolvePromise({ ...r, waitedMs: Date.now() - pending.createdAt });
            };
            const graceMs = this.parkGraceMs(opts.parkable, opts.timeoutMs);
            const timer = graceMs > 0
                ? setTimeout(() => settle({ decision: 'rejected', reason: 'parked' }), graceMs)
                : setTimeout(() => settle({ decision: 'rejected', reason: this.canPark(input.toolName) ? 'parked' : 'timeout' }), opts.timeoutMs);
            this.waiters.set(approvalId, { pending, resolve: (r) => settle(r), timer, floor: approvalFloorReason(input.toolName, input.args) !== null });
            if (opts.signal) {
                if (opts.signal.aborted) { settle({ decision: 'rejected', reason: 'abort' }); return; }
                opts.signal.addEventListener('abort', () => settle({ decision: 'rejected', reason: 'abort' }), { once: true });
            }
            if (yieldable) this.slotPort.yieldSlot(input.taskId);
            opts.onPending?.(pending);
        });
    }

    /**
     * 자리 없이 결정이 온 양보 대기 — 결정을 미소비로 저장하고(무응답 만료는 대기 연장) **성공을 확인한 뒤에만** 주차로 답한다.
     * 저장된 행이 결정의 유일한 사본이라 persist()(실패를 삼킨다)를 쓰지 않는다. 저장 뒤에는 중단 신호를 결과보다 먼저 본다:
     * 저장 중 온 중단은 settle 이 무시했고 listener 는 once 라 다시 오지 않는다 — 중단이면 저장 성공·실패와 무관하게 abort
     * (남은 행은 취소 정리 closeTask 가 닫고, 서버 종료면 남겨 복구가 다시 묻거나 이어받는다). 저장이 실패하면 결정이 메모리에만
     * 있으므로 상한을 넘겨 슬롯을 되찾고 원래 결정을 돌려준다(레지스트리의 fail-open 과 같은 쪽).
     * 판정부터 호출부 해제까지 await 가 없다 — 그 사이에 중단이 끼어들 수 없다.
     */
    private async saveForPark(
        approvalId: string, taskId: string, r: Omit<ApprovalDecisionInput, 'decidedBy'>, decidedBy: string | undefined, signal: AbortSignal | undefined,
        answer: (res: Omit<ApprovalResult, 'waitedMs'>) => void,
    ): Promise<void> {
        const timedOut = r.reason === 'timeout';
        let saved = false;
        try {
            saved = timedOut
                ? (await this.store!.extendPending!(approvalId, AGENT_TASK_LIMITS.HITL_PARK_MAX_MS)) === true
                : (await this.store!.markDecided(approvalId, r.decision === 'approved' ? 'approved' : 'rejected', r.text, decidedBy, false)) === true;
            if (!saved) logger.warn(`[${taskId}] 승인 결정 저장 실패(행이 pending 아님): ${approvalId}`);
        } catch (e) {
            logger.warn(`[${taskId}] 승인 결정 저장 실패: ${approvalId} — ${e instanceof Error ? e.message : e}`);
        }
        this.waiters.delete(approvalId);
        if (signal?.aborted) { answer({ decision: 'rejected', reason: 'abort' }); return; }
        if (saved) {
            if (!timedOut) this.slotPort.resumeAfterRelease(taskId);
            logger.info(`[${taskId}] 승인 결정 뒤 실행 자리 없음 — 결정을 남기고 주차: ${approvalId}`);
            answer({ decision: 'rejected', reason: 'parked' });
            return;
        }
        this.slotPort.forceReclaimSlot(taskId);
        answer(r);
    }

    /** 메모리 waiter 가 없으면(프로세스 재시작으로 작업이 내려간 상태) 저장소 pending 행에 결정만 남긴다 —
     *  재개된 작업이 같은 호출을 다시 요청할 때 takeoverForCall 로 소비한다. */
    private settleOrPersist(approvalId: string, r: ApprovalDecisionInput): Promise<boolean> {
        const w = this.waiters.get(approvalId);
        if (w) { w.resolve({ ...r, waitedMs: Date.now() - w.pending.createdAt }); return Promise.resolve(true); }
        return this.persist((s) => s.markDecided(approvalId, r.decision === 'approved' ? 'approved' : 'rejected', r.text, r.decidedBy))
            .then((ok) => ok === true);
    }

    /** REST 승인 — owner 검증은 호출부 책임. 성공 시 true. */
    approve(approvalId: string, actorId?: string): Promise<boolean> {
        void this.event(approvalId, 'approved', actorId);
        return this.settleOrPersist(approvalId, { decision: 'approved', decidedBy: actorId });
    }

    /**
     * 철회(138) — "아직 실행되지 않은 허가" 만 되돌린다: 살아 있는 waiter 는 결정 즉시 도구가 실행되므로
     * 'consumed', 저장소의 미소비 approved 행(프로세스가 내려간 사이 내린 승인)만 'revoked'. 주체 확인은 호출부(find)와 저장소가 한다.
     */
    async revoke(approvalId: string, actorId: string, asAdmin = false): Promise<'revoked' | 'consumed' | 'not_found'> {
        if (this.waiters.has(approvalId)) return 'consumed';
        if (!this.store?.revokeUnconsumed) return 'not_found';
        const r = (await this.persist((s) => s.revokeUnconsumed!(approvalId, actorId, asAdmin))) ?? 'not_found';
        if (r === 'revoked') void this.event(approvalId, 'revoked', actorId);
        return r;
    }

    /**
     * 담당자 이관·에스컬레이션(138) — 살아 있는 waiter 의 pending 과 저장소 행을 함께 갱신. 권한(같은 조직·admin)은 호출부.
     * 결정 채널(approve/reject/answer)은 그대로이므로 새 담당자가 결정하면 종전과 같이 해소된다.
     */
    async reassign(approvalId: string, toUserId: string, actorId: string, opts: { escalate?: boolean; reason?: string | null } = {}): Promise<boolean> {
        const w = this.waiters.get(approvalId);
        if (w) w.pending.assigneeUserId = toUserId;
        const ok = this.store?.reassign ? (await this.persist((s) => s.reassign!(approvalId, toUserId, opts))) === true : false;
        if (!w && !ok) return false;
        void this.event(approvalId, opts.escalate ? 'escalated' : 'reassigned', actorId, { toUserId, reason: opts.reason ?? null });
        return true;
    }

    /** 최근 결정 목록(138) — 저장소가 없으면 빈 목록. */
    async recent(userId: string, sinceMs: number): Promise<Array<ApprovalRow & { revocable: boolean }>> {
        if (!this.store?.listRecentDecisions) return [];
        return (await this.persist((s) => s.listRecentDecisions!(userId, sinceMs))) ?? [];
    }

    private event(approvalId: string, kind: 'approved' | 'rejected' | 'answered' | 'revoked' | 'requested' | 'reassigned' | 'escalated', actorId?: string | null, detail?: Record<string, unknown>): Promise<void> {
        if (!this.store?.recordEvent) return Promise.resolve();
        return this.persist((s) => s.recordEvent!(approvalId, kind, actorId ?? null, detail)).then(() => undefined);
    }

    /** REST 거절 — reasonText 는 사용자가 적은 사유(선택). 답변과 같은 칸(answer_text)에 남아 재시작 뒤에도 모델에 전달된다. */
    reject(approvalId: string, actorId?: string, reasonText?: string): Promise<boolean> {
        void this.event(approvalId, 'rejected', actorId);
        return this.settleOrPersist(approvalId, { decision: 'rejected', reason: 'user', decidedBy: actorId, ...(reasonText ? { text: reasonText } : {}) });
    }

    /**
     * REST 자유텍스트 답변 — ask_human 질문에 사용자가 텍스트로 응답. 진행(approved)으로
     * 해소하되 답변 본문을 함께 전달해 에이전트가 실제 답을 받아 이어가게 한다.
     * (승인 게이트가 아닌 ask_human 대기에만 의미 있음 — 호출부가 owner 검증.)
     */
    answer(approvalId: string, text: string, actorId?: string): Promise<boolean> {
        void this.event(approvalId, 'answered', actorId, { chars: text.length });
        return this.settleOrPersist(approvalId, { decision: 'approved', text, decidedBy: actorId });
    }

    /** 저장소에 답을 저장한 뒤 기다리는 쪽을 깨운다(browser-handoff-answer). 이 프로세스에 기다리는 쪽이 없으면 false */
    wakeAnswered(approvalId: string, text: string, actorId: string): boolean {
        void this.event(approvalId, 'answered', actorId, { chars: text.length });
        const w = this.waiters.get(approvalId);
        w?.resolve({ decision: 'approved', text, stored: true, waitedMs: 0 });
        return !!w;
    }

    private consumer(approvalId: string): () => Promise<void> {
        return () => this.persist((s) => s.markConsumed?.(approvalId) ?? Promise.resolve()).then(() => undefined);
    }

    /** 결과를 저널에서 다시 쓴 호출 — 소비 표시 전에 끊겨 남은 답을 닫는다. */
    async consumeReused(taskId: string, toolName: string, args: Record<string, unknown>): Promise<void> {
        await this.persist((s) => s.consumeDecidedForCall?.(taskId, toolName, hashApprovalArgs(args)) ?? Promise.resolve());
    }

    /** 작업 종료 시 저장소에 남은 pending 정리(124) — 메모리 waiter 는 signal abort 가 이미 해소했다.
     *  정리가 끝나야 풀린다. 그동안 같은 작업의 이어받기는 기다린다. 실패는 삼킨다 — pending 은 이어받아도 다시 묻고,
     *  무효화되지 못한 미소비 승인은 이어받기(takeoverForCall)가 마지막 취소·실패 전이보다 앞선 결정이라 쓰지 않는다(fail-closed, 영속 기준). */
    /** closeTask 정리가 진행 중인지 — 취소 정리 중 주차 재개(resumeParkedTask)가 claim 하지 않게 */
    isClosing(taskId: string): boolean {
        return this.closing.has(taskId);
    }

    closeTask(taskId: string): Promise<void> {
        this.autoApproveTasks.delete(taskId);
        this.unattendedTasks.delete(taskId);
        // 만료 → 무효화 순서(동시 실행 금지) — 만료 뒤에는 markDecided(status='pending' 조건)가 실패하므로, 두 문장 사이에 도착한 결정도 무효화가 잡는다
        const done = this.persist((s) => s.expirePendingForTask(taskId))
            // 자리가 없어 주차로 넘긴 미소비 승인 — 취소·종료된 작업을 다시 실행해도 옛 승인이 쓰이지 않게(주차·서버 종료는 closeTask 를 타지 않는다)
            .then(() => this.persist((s) => s.voidUnconsumedForTask?.(taskId) ?? Promise.resolve()))
            .then(() => undefined);
        this.closing.set(taskId, done);
        void done.then(() => { if (this.closing.get(taskId) === done) this.closing.delete(taskId); });
        return done;
    }
}

let registry: ApprovalRegistry | null = null;
export function getApprovalRegistry(): ApprovalRegistry {
    if (!registry) {
        // 저장소는 첫 사용 때 만든다 — DB 풀이 아직 없거나(부팅 순서·테스트 mock) 실패하면 persist 가 삼킨다.
        let repo: AgentTaskApprovalRepository | null = null;
        const lazy = (): AgentTaskApprovalRepository => (repo ??= new AgentTaskApprovalRepository(getPool()));
        registry = new ApprovalRegistry({
            insertPending: (r) => lazy().insertPending(r),
            markDecided: (id, s, t, by, c) => lazy().markDecided(id, s, t, by, c),
            listPending: (u) => lazy().listPending(u),
            getPending: (id) => lazy().getPending(id),
            takeoverForCall: (t, n, h, s) => lazy().takeoverForCall(t, n, h, s),
            expirePendingForTask: (t, s) => lazy().expirePendingForTask(t, s),
            getById: (id) => lazy().getById(id),
            revokeUnconsumed: (id, a, admin) => lazy().revokeUnconsumed(id, a, admin),
            listRecentDecisions: (u, ms, l) => lazy().listRecentDecisions(u, ms, l),
            recordEvent: (id, k, a, d) => lazy().recordEvent(id, k, a, d),
            reassign: (id, to, o) => lazy().reassign(id, to, o),
            extendPending: (id, ms) => lazy().extendPending(id, ms),
            voidUnconsumedForTask: (t) => lazy().voidUnconsumedForTask(t),
            markConsumed: (id) => lazy().markConsumed(id),
            consumeDecidedForCall: (t, n, h) => lazy().consumeDecidedForCall(t, n, h),
        });
    }
    return registry;
}
