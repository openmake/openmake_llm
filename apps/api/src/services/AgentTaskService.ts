/**
 * ============================================================
 * AgentTaskService — 백그라운드 자율 도구 에이전트
 * ============================================================
 *
 * `external-provider.ts` 의 멀티턴 tool-calling 루프를 fork 하여 다음 seam 을 추가한다
 * (원본 hot-path 는 건드리지 않음 — "6 strategies 변경 금지" 관행):
 *   (1) 턴별 DB 체크포인트 (addAgentTaskStep) — 연결이 끊겨도 taskId 로 복구
 *   (2) task 전용 AbortController — WebSocket close 와 격리 (ws.close 가 죽이지 못함)
 *   (3) runaway 가드 (턴 상한 · 전체 타임아웃 · 누적 토큰 상한)
 *
 * DeepResearchService 처럼 REST 라우트에서 detached(`.catch()`)로 실행되며,
 * 진행상황/결과는 DB(agent_tasks / agent_task_steps)가 진실의 원천(DB-primary).
 *
 * @module services/AgentTaskService
 */
import { type LLMClient } from '../llm';
import type { ChatMessage, ToolDefinition } from '../llm/types';
import { initAgentRoleState, defaultAgentClient, runStateOf } from './agent-task/role-client';
import { getToolRuntime } from '../runtime-ports/tool-runtime';

import { getUnifiedDatabase } from '../data/models/unified-database';
import { AGENT_TASK_LIMITS } from '../config/runtime-limits';
import { emitAgentTaskProgress } from '../utils/event-bus';
import { getAgentTaskStuckNudge, getTaskSandboxGuidance, getLocalExecutorGuidance, getWorktreeIsolationNote } from '../prompts/agent-task-prompt';
import { syncWorktreeIsolationNote } from '../prompts/agent-task-isolation-note';
import { isTerminalStatus, notifyTaskTerminal } from './agent-task/terminal-notify';
import { createLogger } from '../utils/logger';
import type { UserContext } from '../tool-contract/types';
import { buildDelegateFn } from './agent-task/delegate';
import { buildSubagentApprovalHooks } from './agent-task/approval-pending';
import { buildTaskSpawnFn } from './agent-spawn/spawn-agents';
import { filterRestrictedTools } from './chat-service/tool-restrictions';
import { TaskRuntime } from './task-sandbox/runtime';
import { getApprovalRegistry } from './task-sandbox/approval-gate';
import { marksUnattendedApproval } from '../config/agent-task-approval';
import { currentPlanStepIndex } from './task-sandbox/planning';
import { afterLostTokens, endsAfterTools, pastLimitAfterTurn, withMemorySaveExposure, type TurnGateFlags } from './agent-task/turn-gate';
import { AgentTaskAbort, AgentTaskParked, TurnFinalizeNeeded, assertWithinLimits, turnContextOf, type AgentTaskRunInput, type AgentTaskStepDenial } from './agent-task/types';
import { parkForMissingDevice } from './agent-task/device-wait';
import { parkForModelOutage } from './agent-task/model-wait';
import { callTurnWithModelSwitch, parkForModelSwitch, startModelSwitch } from './agent-task/model-switch';
import { decideTaskEgress } from './agent-task/task-egress';
import { splitInternalOnlyTools } from '../config/internal-only-policy';
import { touchProgress, clearProgress } from './agent-task/progress-tracker';
import { auditInternalOnly } from './agent-task/internal-only-audit';
import { partialResultOf } from './agent-task/turn-call';
import { injectTaskInputs } from './agent-task/task-inputs';
import { recheckDelegateTurnContext } from './chat-service/delegate-turn-context';
import { finalizeTask, finalizeMaxTurnsExhausted, type VerifyHold } from './agent-task/finalize';
import { initialVerifyRetries, bumpVerifyRetries, VERIFY_RETRIES_SPENT } from './agent-task/verify-retry';
import { sandboxEnvironment } from './agent-task/sandbox-environment';
import { markRunStart } from './agent-task/workspace-result-files';
import { buildJudgeToolEvidence } from './agent-task/goal-judge';
import { loadChainContext, gateTurnWithContinuation, prepareSegmentWorkspace, effectiveSegmentTimeoutMs, finishIfAlreadyContinued } from './agent-task/continuation-hook';
import { cleanupTaskRun } from './agent-task/run-cleanup';
import { recordIsolationStart } from './agent-task/isolation-state';
import { beginTaskLease } from './agent-task/task-lease';
import { trackAgentTaskRun, isShutdownAbort, recordShutdownInterrupt, AGENT_TASK_OWNERSHIP_ABORT } from './agent-task/shutdown-drain';
import { withSpan } from '../observability/otel';
import { restoreExecutionProof, TOOL_EXECUTION_UNVERIFIED_ERROR } from './agent-task/execution-proof';
import { findDanglingToolCalls, loadReentryState, writeTurnCheckpoint, usedToolNamesFrom } from './agent-task/turn-reentry';
import { isEmptyTurn, pushStuckSignature } from './agent-task/turn-guards';
import { nextTurnProgress } from './agent-task/turn-progress';
import { replyNudge } from './agent-task/one-shot-notice';
import { pickNoToolNudge, isFirstModelTurn } from './agent-task/turn-stall';
import { applyPendingSteering } from './agent-task/steering';
import { resolveExecutorPlan } from './agent-task/executor-select';
import { effectiveApprovalPolicy } from './agent-task/approval-policy-restore';
import { effectiveThinkingLevel } from './agent-task/thinking-level-restore';
import { noteThinkingSuccess } from './agent-task/thinking-downgrade';
import { createSandboxWaiting, handleSandboxUnavailable } from './agent-task/sandbox-unavailable';
import { executeTurnToolCalls } from './agent-task/turn-executor';
import { isRecordedBrowserCall } from './agent-task/browser-turn';
import { normalizeTurnToolCalls, nudgeEmptyResponse, recordResponseStep } from './agent-task/turn-response';
import { assembleAgentTools } from './agent-task/tool-assembly';
import { appendPolicyHiddenToolsNote } from './agent-task/policy-hidden-tools-note';
import { callAgentTurnWithContext } from './agent-task/turn-context';
import { CacheUsageTally } from './agent-task/cache-usage';
import { createTaskGuidance, MODEL_STEP_TYPE } from './agent-task/rsi-guidance';
import { buildAgentTaskSystemParts, resolveSkillToolBindings } from './agent-task/skill-block';
import { insertUserSystemPromptParts } from './agent-task/user-prompt-parts';
import { collectAgentTaskIncludeTools } from './chat-service/turn-integrations';
import { ensureAddonStates } from './addon/addon-state';
import { detectLanguage } from '../chat/language-policy';

// 기존 import 호환 재노출 — 타입/에러는 services/agent-task/types 로 분리 (파일 크기 가드).
export { type AgentTaskInputFile } from './agent-task/types';

const logger = createLogger('AgentTaskService');

export class AgentTaskService {
    /** 실행 중 인스턴스 레지스트리 — detached 실행을 cancel 엔드포인트에서 중단하기 위함 */
    private static readonly running = new Map<string, AgentTaskService>();

    private client: LLMClient;
    private readonly abortController = new AbortController();
    private readonly explicitModel: boolean; // model 명시 시 role 해석 생략 (기존 계약 유지)

    constructor(model?: string) {
        this.client = defaultAgentClient(model);
        this.explicitModel = !!model;
    }

    /**
     * taskId 로 실행 중인 작업을 취소. 실행 중이면 AbortController 를 신호하고 true 반환,
     * 레지스트리에 없으면(이미 종료/타 프로세스) false 반환 — 호출자가 DB 상태를 직접 갱신.
     */
    static cancel(taskId: string): boolean {
        const svc = AgentTaskService.running.get(taskId);
        if (!svc) return false;
        svc.abort();
        return true;
    }

    static isRunning(taskId: string): boolean { return AgentTaskService.running.has(taskId); } // 소유권 점검이 자기 작업을 가져가지 않게

    /** 외부에서 작업 중단 — reason 없이 부르면 사용자 취소, 서버 종료는 사유를 싣는다(agent-task/shutdown-drain) */
    abort(reason?: unknown): void { this.abortController.abort(reason); }

    /**
     * 자율 도구 루프 실행. 백그라운드 detached 호출 전제 — 예외를 던지지 않고
     * 모든 종료 경로에서 agent_tasks 상태를 갱신한다.
     */
    async execute(input: AgentTaskRunInput): Promise<void> { return withSpan('agent-task', 'agent_task.run', () => trackAgentTaskRun(this, input.taskId, () => this.runLoop(input)), { root: true, attributes: { 'agent_task.id': input.taskId } }); } // 종료 중이면 시작하지 않는다. 루트 span(#1478) — 시작 요청 trace 에 매달리지 않는다
    private async runLoop(input: AgentTaskRunInput): Promise<void> {
        const { taskId, goal, userId, userRole, maxTurns, allowedSkills } = input;
        const db = getUnifiedDatabase();
        const mcp = getToolRuntime();
        const signal = this.abortController.signal;
        const startedAt = Date.now();
        // 총 타임아웃 예산 — 예약(무인) task 는 input.totalTimeoutMs 로 더 긴 예산을 받는다(기본 전역값).
        const turnCeiling = Math.min(maxTurns, AGENT_TASK_LIMITS.MAX_TURNS_CEILING);
        // 턴 상한과 정합(근거는 runtime-limits TURN_TIME_BUDGET_MS) — 명시/예약 예산이 더 크면 그대로.
        let totalTimeoutMs = Math.max(input.totalTimeoutMs ?? AGENT_TASK_LIMITS.TOTAL_TIMEOUT_MS,
            turnCeiling * AGENT_TASK_LIMITS.TURN_TIME_BUDGET_MS);

        // 반출 판정(하네스 P0-2) — 로컬 실행기·민감도 기준. 역할 모델·실행기·감사가 같은 판정을 쓴다(agent-task/task-egress). 저장된 입력으로 한 번만 정한다 —
        // 자료의 접근을 거둬 이번 입력에서 빠져도(recheckDelegateTurnContext) 그 글로 하던 대화를 이어받으므로 내부 전용은 풀리지 않는다.
        const taskEgress = decideTaskEgress(input);
        // 디스패처의 실행 게이트가 읽는다(tool-contract/tool-dispatch) — 내부 전용이면 외부 도구 호출을 실행하지 않는다.
        const userCtx: UserContext = { userId, role: userRole, auditTaskId: taskId, language: detectLanguage(goal).language, ...(taskEgress.internalOnly ? { egressInternalOnly: true } : {}) };
        // 'agent' role 해석 — 상세는 agent-task/role-client (생성자 model 명시 시 그대로 사용)
        const roleState = await initAgentRoleState(taskId, String(userId), this.explicitModel ? this.client : undefined, { internalOnly: taskEgress.internalOnly, hasImages: (input.images?.length ?? 0) > 0 });
        this.client = roleState.client;
        const checkExecution = () => {
            if (roleState.requireExecutionProof && !roleState.executedTool) {
                throw new Error(TOOL_EXECUTION_UNVERIFIED_ERROR);
            }
        };

        let stepNumber = input.resume?.fromStep ?? 0;
        let totalTokens = 0;
        const cacheUsage = new CacheUsageTally(); // 캐시 적중 토큰 누적(182, 관측용) — 서버가 값을 안 주면 아무것도 저장하지 않는다
        const budgetTokens = (): number => cacheUsage.budgetTokens(totalTokens); // 상한 판정용 — 캐시 적중 입력을 낮게 센다. 저장·표시는 totalTokens
        // pause-aware 타임아웃(4-1): 승인 대기 시간 누적 — 총 타임아웃 예산에서 제외한다.
        // HITL 이 켜져 있을수록(승인 대기가 길수록) task 가 timeout 으로 죽던 역설 해소.
        // 개별 대기는 approvalTimeoutMs 가 별도 상한이므로 무한 연장은 불가.
        let pausedMs = 0;
        let searchCalls = 0;
        let browserCalls = 0;
        // HITL 무응답 강등: 승인 timeout(명시 거절 아님) 누적 — 임계 도달 시 승인 필요 도구 제거.
        let approvalTimeouts = 0;
        // 턴 자원 가드의 "1회 nudge" 플래그 — turn-gate 가 제자리 갱신.
        const gateFlags: TurnGateFlags = {
            searchLimitNotified: false, browserLimitNotified: false,
            finalTurnNotified: false, approvalDegradeNotified: false,
        };
        let curStatus = 'pending';
        let curProgress = 0;
        let curTurn = 0;
        let taskRuntime: TaskRuntime | null = null;
        let parked = false, interrupted = false, continuedToSuccessor = false; // 질문 응답 대기 주차(F16.7)·서버 종료로 끊김·이어가기(188) — finally 가 승인·workspace 를 남긴다
        const recentSignatures: string[] = [];
        let stuckNotified = false, stuckPending = false;
        let emptyRetries = 0;
        let stallNudges = 0; // 행동 예고 재촉 횟수(turn-stall)
        let verifyRetries = initialVerifyRetries(); // 게이트별 수정 요청 횟수(하네스 A1)
        const verifyHold: VerifyHold = {}; // 검증이 보류한 답변 — 턴 상한에 걸리면 결과로 쓴다(finalize)
        // 5-3(b): 실제 사용한 도구 추적 — goal judge 의 실행 컨텍스트(수행 흔적)로 전달.
        const usedTools = usedToolNamesFrom(input.resume?.conversation); // 재개면 이전 실행분을 복원
        // 스텝→플랜 노드 귀속(088): 기록 시점의 in_progress 단계 인덱스(결정적, 추정 귀속 없음).
        const planIdx = (): number | undefined =>
            taskRuntime ? currentPlanStepIndex(taskRuntime.getPlanSnapshot()) : undefined;

        // DB 갱신 + 진행상황 발행(fire-and-forget). ws 계층이 구독해 owner user 에게 relay.
        // ws 를 직접 참조하지 않으므로 소켓 연결 여부와 무관하게 실행은 끝까지 진행된다.
        let leaseLost = false; // 소유권을 잃음(176) — 다른 서버가 가져갔다. 이후로는 상태를 쓰지 않는다(새 소유자의 것)
        const update = async (u: Parameters<typeof db.updateAgentTask>[1]): Promise<void> => {
            if (leaseLost) return;
            touchProgress(taskId);
            curStatus = (u.status ?? curStatus) as string;
            curProgress = u.progress ?? curProgress;
            curTurn = u.currentTurn ?? curTurn;
            // 누적 토큰 영속(4-4) — 매 갱신에 싣는다: 종료 때만 쓰면 주차·중단된 작업은 값이 안 남아 재개가 0 부터 다시 셌다.
            // terminal 전이엔 알림 표식(174)도 같은 쓰기로 남긴다 — 저장 직후 죽어도 주기 점검이 종료 알림을 다시 보낸다.
            const terminal = isTerminalStatus(u.status) && u.completionPath !== 'continued'; // 이어짐 마감(188)은 종료 알림을 보내지 않는다
            u = { ...u, totalTokens, ...cacheUsage.snapshot(), ...(terminal ? { terminalNotifyPending: true } : {}) };
            await db.updateAgentTask(taskId, u);
            emitAgentTaskProgress({ userId, taskId, status: curStatus, progress: curProgress, currentTurn: curTurn });
            // terminal 상태 → web push (페이지가 닫혀 있어도 알림) 후 표식 정리. fire-and-forget.
            if (terminal) notifyTaskTerminal({ userId, taskId, goal, status: curStatus, progress: curProgress, currentTurn: curTurn }, undefined, { emit: false, push: input.onTerminal?.(u) });
        };

        // cancel 레이스 봉쇄: 어떤 await 보다 먼저 레지스트리에 등록해 /cancel 이 항상
        // AbortController 에 도달하게 한다 (기존엔 스킬 조회 await 사이의 취소가 유실됐다).
        // 레지스트리 소유권(2026-10-09 점검 ①) — 같은 taskId 가 이미 이 프로세스에서 돌면 두 번째 인스턴스는 시작하지 않는다
        // (DB claim·디스패치 중복 거부(큐 submit·runDirect)가 먼저 막는다 — 디스패치를 거치지 않는 호출의 방어). 등록을 덮어쓰면 /cancel 이 첫 루프에 못 닿는다.
        if (AgentTaskService.running.has(taskId)) { logger.warn(`[AgentTask] 이미 실행 중인 작업 — 두 번째 인스턴스 시작 안 함: ${taskId}`); return; }
        AgentTaskService.running.set(taskId, this);
        const lease = await beginTaskLease(taskId, () => { leaseLost = true; this.abortController.abort(AGENT_TASK_OWNERSHIP_ABORT); }); // 실행 소유권(176): 잃으면 루프를 멈춘다(사유로 사용자 취소와 구분)
        if (!lease.acquired) { AgentTaskService.running.delete(taskId); return; }
        try {
            touchProgress(taskId); // 마지막 진행 시각(191, R8) — 소유권을 잡은 실행의 시작도 진행이다(finally 가 clear)
            // 레지스트리 등록 전(detached 스케줄링 창)에 접수된 취소는 DB 에만 기록됨 — 시작 전 존중. 재개도 같다(2026-10-09 점검 ①):
            // 모든 재개 진입점이 먼저 claim 으로 cancelled 를 벗어나므로(라우트 claimForExecute→queued, 주차 claimParkedTask→pending,
            // 부팅 claimAgentTaskForRecovery→pending) 여기서 보이는 cancelled 는 항상 claim 뒤에 들어온 새 취소다.
            // (종전엔 resume 이 영속 cancelled 를 무시했다 — 취소된 작업 재개가 202 직후 다시 aborted 로 끝나던 2026-08-26 문제는 claim 이 해결한다.)
            const preTask = await db.getAgentTask(taskId);
            input = await recheckDelegateTurnContext(input); // 맡긴 대화의 자료를 지금도 읽을 수 있는가 — 아니면 입력과 이어받은 대화에서 뺀다
            if (input.resume) restoreExecutionProof(taskId, preTask?.checkpoint, roleState);
            if (signal.aborted || preTask?.status === 'cancelled') throw new AgentTaskAbort('aborted');
            let chainCtx = await loadChainContext(taskId, preTask); // 장기 실행 체인(188)이면 현재·루트 행 — 아니면 null(종전과 같다)
            // resume: 이전 실행분 토큰을 이어서 누적(4-4) — runaway 토큰 가드도 통산 기준으로 동작.
            // "나머지 모두 승인" 도 함께 복원(124) — 종전엔 메모리뿐이라 재시작 후 다시 물었다.
            if (input.resume) { totalTokens = Number(preTask?.total_tokens ?? 0); cacheUsage.restore(preTask); }
            // 이미 후속을 만든 로컬 세그먼트의 재실행은 같은 worktree 를 후속과 함께 고치지 않게 곧바로 후속을 따른다(continuation-hook) — 토큰 복원 뒤: 마감 update 가 누적값을 싣는다
            if (input.resume && input.executor === 'local' && await finishIfAlreadyContinued({ preTask, userRole, update })) { continuedToSuccessor = true; return; }
            if (input.resume && preTask?.auto_approve) getApprovalRegistry().setAutoApprove(taskId, true);
            // 무인 표시(예약) — 승인할 사람이 없어 승인 대기 없이 결론낸다. 처음 실행은 예약 실행기가, 다시 도는 실행(부팅 복구·주차 재개·후속 세그먼트)은 행의 무인 출처(233)를 싣는다. 종료(closeTask) 때 풀린다
            if (marksUnattendedApproval(input.unattendedOrigin)) getApprovalRegistry().setUnattended(taskId, true);
            // 승인 정책(183) — 요청 값, 재개면 남긴 값으로 되살린다(주차 재개는 요청 본문이 없다). 행에 남기는 것은 디스패치가 한다
            // (task-queue dispatchAgentTask → persistApprovalPolicy — 대기열에 넣는 시점이라 재시작으로 대기열이 사라져도 복구가 같은 정책으로 돈다).
            const approvalPolicy = effectiveApprovalPolicy(input, preTask?.approval_policy);
            userCtx.approvalPolicy = approvalPolicy; // 도구 호출 감사의 판정 근거(tool-execution-guard toolCallPolicyBasis)
            // 추론 수준(184) — 승인 정책과 같은 규칙(요청 값, 재개면 남긴 값 — 행에 남기는 것도 디스패치가 한다). 역할 상태는 위에서 'off' 로 만들어졌으므로 여기서 덮는다.
            roleState.thinkingLevel = effectiveThinkingLevel(input, preTask?.thinking_level);

            // resume 은 checkpoint(end-of-turn conversation)에서 복원, 새 시작은 system 에 활성 스킬
            // 지식(prompt_md)+크로스-task 학습(5-2, 플래그 OFF/실패 시 '') 주입. resume 은 old system 유지.
            // 새 시작의 공통 정적 앞부분(head) 뒤에는 도구 조립 뒤 사용자별 고정 조각을 끼운다(agent-task/user-prompt-parts).
            const freshSystem = input.resume ? null : await buildAgentTaskSystemParts(userId, goal, taskId);
            const conversation: ChatMessage[] = freshSystem
                ? [{ role: 'system', content: freshSystem.head + freshSystem.tail }, { role: 'user', content: goal }]
                : [...(input.resume?.conversation ?? [])];
            const startTurn = input.resume?.fromTurn ?? 0;

            // fresh 재실행 시 이전 시도의 checkpoint 도 함께 리셋 — 남겨두면 turn 1 완료 전
            // 재실패 시 resumable=true 로 남아 Resume 이 예전 대화를 이어가는 혼선이 생긴다.
            await update({ status: 'running', progress: 2, ...(input.resume ? {} : { checkpoint: null }) });
            // fresh 재실행(실패/취소 작업을 처음부터): 이전 시도의 스텝을 비워
            // stepNumber 0 재시작으로 인한 (task_id, step_number) 중복·표시 혼선을 방지.
            if (!input.resume) await db.deleteAgentTaskSteps(taskId);

            // user MCP 풀 보장 — 도구를 모으기 **전에** await 해야 한다. 채팅 경로만 풀을 채우던
            // 탓에, 프로세스 재시작 후 채팅 없이 바로 실행한 작업은 user MCP 도구가 0개인 채로
            // 돌아 모델이 "MCP 서버 미설치"로 오판하고 포기했다. 멱등이라 재실행 비용은 없다.
            await getToolRuntime().ensureUserToolsForTask(userId, taskId, { startServers: !taskEgress.internalOnly });

            // 역할 게이팅(채팅 경로와 동일) — 고위험 전역 도구(Python REPL 등)를 역할 미달 user 에게서 제거.
            const allTools = filterRestrictedTools((await mcp.listLLMTools({ userId })) as unknown as ToolDefinition[], userRole);

            // 활성 스킬(global+user)의 tool_bindings 머지 — 상세는 agent-task/skill-block.
            const { mcpTools, skillBindings } = await resolveSkillToolBindings({ userId, allTools, ...(allowedSkills ? { allowedSkills } : {}) });

            // 스텝 실시간 발행(4-5) — DB 기록 직후 요약을 WS 로 브로드캐스트(채팅 인라인 카드의 "현재 단계").
            // denial: 실행하지 않은 호출의 거절 표지(step-denial) — 카드가 "거절됨 · 사유"로 보인다(없으면 싣지 않는다).
            const emitStep = (stepType: string, toolName?: string, content?: string | null, denial?: AgentTaskStepDenial): void => {
                emitAgentTaskProgress({
                    userId, taskId, status: curStatus, progress: curProgress, currentTurn: curTurn,
                    step: { stepType, ...(toolName ? { toolName } : {}), preview: (content ?? '').slice(0, 200), ...(denial ? { denial } : {}) },
                });
            };
            // 재시도·컨텍스트 절단·출력 반복·모델 전환을 스텝으로 남긴다 — 발동 빈도·사유를 DB 로 집계(관측 실패가 작업을 죽이지 않게 fail-open).
            const addNote = (stepType: string, note: string): Promise<void> => {
                if (stepType !== MODEL_STEP_TYPE) emitStep(stepType, undefined, note);
                return db.addAgentTaskStep({ taskId, stepNumber: stepNumber++, stepType, content: note, planStepIndex: planIdx() }).catch(() => undefined);
            };

            // 영속 샌드박스(Manus화, 플래그 ON 시만). 생성 실패는 상한이면 기다리고, 끝내 못 만들면 정책대로 알리거나 끝낸다(agent-task/sandbox-unavailable).
            // 설정은 한 번만 읽어 스냅샷 공유. 승인 3모드는 input.approvalPolicy 로 이 실행에만 override
            // (비영속, resume은 전역 폴백; requiresApproval 호출부 2곳이 이 cfg 를 읽어 단일 지점 주입).
            // Cowork D1a: 실행 백엔드(docker/local)·승인 정책 결정 — 상세는 agent-task/executor-select.
            const { sandboxCfg, runtimeEnabled, remoteExecutor } = resolveExecutorPlan({ ...input, approvalPolicy, internalOnly: taskEgress.internalOnly }, taskId, userId, preTask?.continuation?.worktreeKey);
            // 서브에이전트(delegate·spawn)도 내부 전용이면 외부 도구를 받지 않는다 — 부모 도구 조립(tool-assembly)과 같은 허용 목록.
            const subagentMcpTools = sandboxCfg.internalOnly ? splitInternalOnlyTools(mcpTools).kept : mcpTools;
            if (runtimeEnabled) {
                try {
                    // G4 위임 — 상세는 agent-task/delegate (depth=1 tool-loop,
                    // 토큰·승인대기는 부모 누적에 합산되어 runaway 가드·pause-aware 타임아웃 공유).
                    const delegateFn = buildDelegateFn({
                        client: this.client, currentClient: () => roleState.client, userId, taskId, userCtx, sandboxCfg, mcpTools: subagentMcpTools, signal,
                        onTokens: (n, m) => { totalTokens += n; cacheUsage.add(m); }, remainingTokens: () => AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS - budgetTokens(),
                        onPausedMs: (ms) => { pausedMs += ms; },
                        ...buildSubagentApprovalHooks({ userId, taskId, update, getCurStatus: () => curStatus, getTaskRuntime: () => taskRuntime }),
                    });
                    // 병렬 fan-out(spawn_agents)
                    const spawnFn = buildTaskSpawnFn({
                        client: this.client, currentClient: () => roleState.client, userId, taskId, userCtx, sandboxCfg, mcpTools: subagentMcpTools, signal,
                        onTokens: (n, m) => { totalTokens += n; cacheUsage.add(m); }, remainingTokens: () => AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS - budgetTokens(),
                        onPausedMs: (ms) => { pausedMs += ms; },
                    });
                    // add-on 이 기여한 작업 도구 노출은 상태 캐시(동기)로 거른다 — 이 프로세스에 채팅 턴이 없어도 최신 캐시를 보게 먼저 적재한다.
                    await ensureAddonStates();
                    // 이미지 보기 도구가 쓴 비전 모델 토큰도 위임과 같이 작업 누적에 더한다(runaway 가드 공유).
                    taskRuntime = new TaskRuntime(taskId, userId, sandboxCfg, delegateFn, spawnFn, remoteExecutor, goal, { onToolTokens: (n) => { totalTokens += n; }, memoryIsolated: !!turnContextOf(input.files) });
                    if (input.resume?.plan) taskRuntime.restorePlan(input.resume.plan); // 체크포인트의 계획 복원(124)
                    // 이름 교정(P0-b) — 모델에 실제 노출된 도구 이름을 런타임에 알려, 잘못된 이름 호출과
                    // "도구를 셸 명령으로 실행" 을 그 자리에서 교정 안내한다. 오류 메시지 품질을 위한
                    // 부가 기능이므로 여기서 실패해도 샌드박스 경로 전체를 죽이지 않는다(fail-open).
                    try {
                        taskRuntime.setKnownToolNames(mcpTools.map((t) => t.function.name));
                    } catch (e) {
                        logger.warn(`[${taskId}] 도구 이름 교정 목록 주입 실패(무시): ${e instanceof Error ? e.message : String(e)}`);
                    }
                    stepNumber = await createSandboxWaiting(taskRuntime, { taskId, signal, stepNumber, emitStep, conversation });
                    await markRunStart(taskRuntime);
                    await db.updateAgentTask(taskId, {
                        sandboxContainerId: taskRuntime.containerName,
                        workspacePath: taskRuntime.localWorkdir ?? undefined,
                    });
                    // 새 대화(resume 아님)면 system 에 작업환경 안내 주입 — 로컬 실행기는 연결 폴더 기준(컨테이너 안내는 /workspace·브라우저 전제).
                    if (!input.resume && conversation[0]?.role === 'system') {
                        // 설치 목록·계산 엔진 조회는 던지지 않는다(실패는 없음으로) — 이 try 안에서 실패해 샌드박스가 꺼지는 일이 없게.
                        conversation[0].content += remoteExecutor ? getLocalExecutorGuidance({ browser: remoteExecutor.isBrowserEnabled })
                            : getTaskSandboxGuidance(await sandboxEnvironment(taskRuntime));
                        // 로컬 실행기 worktree 격리가 걸렸으면 작업 브랜치·작업 폴더(연결 폴더 기준)를 알린다(사용자 검토 지점).
                        const isolated = remoteExecutor?.isolatedBranch;
                        if (isolated) conversation[0].content += getWorktreeIsolationNote(isolated, remoteExecutor?.isolatedPath);
                    } else if (remoteExecutor && conversation[0]?.role === 'system' && typeof conversation[0].content === 'string') {
                        conversation[0].content = syncWorktreeIsolationNote(conversation[0].content, remoteExecutor.isolatedBranch, remoteExecutor.isolatedPath); // 재개(fork 포함): 체크포인트 system 의 안내를 실제 브랜치·작업 폴더에 맞춘다(같으면 무변경)
                    }
                    logger.info(`[AgentTask] 샌드박스 활성 (${taskId}, ${taskRuntime.containerName})`);
                } catch (e) {
                    await parkForMissingDevice(e, { taskId, update }); // 로컬 기기 미연결이면 주차(던진다, agent-task/device-wait)
                    taskRuntime = null; stepNumber = await handleSandboxUnavailable(e, { taskId, signal, stepNumber, emitStep, conversation, remote: !!remoteExecutor });
                }
            }
            // 로컬 실행 worktree 격리 상태(200)를 작업 행·진행 이벤트에 싣는다(새 실행에 값이 없으면 비움) — agent-task/isolation-state.
            await recordIsolationStart({ taskId, userId, status: curStatus, progress: curProgress, currentTurn: curTurn, local: !!remoteExecutor, resume: !!input.resume, isolation: taskRuntime?.isolation ?? null });
            // 입력 첨부 주입(파일·이미지) — 상세는 agent-task/task-inputs.
            await injectTaskInputs(input, conversation, taskRuntime);
            // 코드 작업 diff 캡처(openmake_code v1) — 첨부까지 기록된 시점을 git baseline 스냅샷(멱등·fail-open).
            if (taskRuntime) await prepareSegmentWorkspace(taskRuntime, preTask, sandboxCfg.codeDiffEnabled, input.executor); // 이어받은 세그먼트는 강제 복원(188, continuation-hook)

            // LLM 에 전달할 도구 세트 조립(샌드박스 도구 + extraTools + 2-A 동적 도구). 상세는
            // agent-task/tool-assembly. extraToolNames = 호스트 실행 도구(디스패치 승인 게이트 대상).
            // injectedSkillIds: 시스템 프롬프트로 전문 주입된 스킬은 load_skill 카탈로그에서 제외
            // (채팅 경로가 활성 바인딩을 제외하는 것과 동일 규칙 — 중복 노출 방지).
            const { tools, extraToolNames, removedForInternalOnly, serverToolsHiddenByPolicy } = await assembleAgentTools({
                mcpTools, taskRuntime, sandboxCfg, goal,
                injectedSkillIds: new Set(skillBindings.map((b) => b.skill_id)),
                userId, includeTools: (toolNames) => collectAgentTaskIncludeTools({ userId: String(userId), toolNames }),
            });
            // 정책 none 으로 외부 MCP 서버 도구를 뺐으면 새 대화 system 에 이유를 한 번 알린다(재개는 체크포인트 그대로) — agent-task/policy-hidden-tools-note
            appendPolicyHiddenToolsNote(conversation, { resume: !!input.resume, serverToolsHidden: serverToolsHiddenByPolicy });
            await insertUserSystemPromptParts(conversation, { resume: !!input.resume, staticHead: freshSystem?.head ?? '', userId: String(userId), toolNames: tools.map((t) => t.function.name) });
            void auditInternalOnly({ taskId, userId: String(userId), blockedModel: roleState.blockedExternal, removedTools: removedForInternalOnly, egress: taskEgress });

            // 턴 중간 재개(124): 결과 없는 tool_call 로 끝난 체크포인트는 LLM 재호출 없이 남은 호출만 실행(turn-reentry).
            let reentry = input.resume ? findDanglingToolCalls(conversation) : null;
            // 배정 외부 모델을 못 쓸 때의 전환 방식(묻기·자동·안 함, 예약·트리거면 묻지 않고 자동)과 재개 시 주차 중 받은 답 — 첫 모델 호출 전(agent-task/model-switch)
            const switchCtx = await startModelSwitch({ state: roleState, taskId, userId: String(userId), unattendedOrigin: input.unattendedOrigin, storedOrigin: preTask?.unattended_origin, resume: !!input.resume, signal,
                approvalTimeoutMs: sandboxCfg.approvalTimeoutMs, onNote: addNote, onWaited: (ms) => { pausedMs += ms; }, ...buildSubagentApprovalHooks({ userId, taskId, update, getCurStatus: () => curStatus, getTaskRuntime: () => taskRuntime }),
                park: (completedTurn) => parkForModelSwitch({ taskId, conversation, completedTurn, taskRuntime, proof: roleState, update }) });
            totalTimeoutMs = effectiveSegmentTimeoutMs(chainCtx, totalTimeoutMs, Date.now() - startedAt - pausedMs); // 체인이면 체인 남은 시간으로 묶는다(최소 한 턴) — continuation-hook

            const syncGuidance = createTaskGuidance({ conversation, userId: String(userId), task: preTask, modelId: () => roleState.client.model, onNote: addNote });
            for (let turn = startTurn; turn < turnCeiling; turn++) {
                assertWithinLimits(signal, startedAt, pausedMs, budgetTokens(), totalTimeoutMs);
                await syncGuidance(); // 승격된 지침(RSI) — 꺼져 있으면 무변경, kill-switch 가 켜지면 도는 작업에서도 뺀다(agent-task/rsi-guidance)
                if (reentry) {
                    const { journal, unknownOutcomeId } = await loadReentryState(taskId, reentry.calls);
                    logger.info(`[AgentTask] 턴 중간 재개: ${taskId} (turn ${turn + 1}, 남은 호출 ${reentry.calls.length}건, 저널 재사용 ${journal.size}건)`);
                    await update({ currentTurn: turn + 1 });
                    // 재개한 호출은 체크포인트에서 왔다 — 실행 전 체크포인트가 저장된 턴이다
                    const re = await executeTurnToolCalls({ goal, executionProof: roleState, checkpointSaved: true,
                        toolCalls: reentry.calls, journal, unknownOutcomeId, taskRuntime, sandboxCfg, extraToolNames, mcp, userCtx,
                        userId: String(userId), taskId, turn, conversation, usedTools, signal,
                        stepNumber, searchCalls, browserCalls, pausedMs, approvalTimeouts, getCurStatus: () => curStatus, update, emitStep,
                    });
                    ({ stepNumber, searchCalls, browserCalls, pausedMs, approvalTimeouts } = re);
                    const content = reentry.content;
                    reentry = null;
                    if (re.terminated) {
                        checkExecution();
                        const fin = await finalizeTask({
                            taskId, goal, userId: String(userId), path: 'terminate', rawContent: content, terminateSummary: re.terminateSummary,
                            taskRuntime, sandboxCfg, usedTools, conversation, toolEvidence: buildJudgeToolEvidence(conversation), turn, stepNumber, verifyRetries, hold: verifyHold,
                            signal, update, emitStep,
                        });
                        stepNumber = fin.stepNumber;
                        if (fin.kind !== 'verify_retry') return;
                        verifyRetries = bumpVerifyRetries(verifyRetries, fin.gate);
                        conversation.push(replyNudge(fin.nudge));
                    }
                    await writeTurnCheckpoint(taskId, conversation, turn, taskRuntime, roleState);
                    continue;
                }

                // 진행률 — plan 단계 완료율, 없으면 점근 곡선(agent-task/turn-progress).
                await update({ currentTurn: turn + 1, progress: nextTurnProgress(taskRuntime?.getPlanSnapshot() ?? [], curProgress) });

                // 턴 자원 가드(검색/브라우저 cap·마무리 턴·HITL 무응답 강등) — 도구 세트 축소 +
                // 최초 발동 시 nudge 주입·스텝 기록. 판정 근거는 agent-task/turn-gate 참고.
                const gr = await gateTurnWithContinuation({ chain: chainCtx, model: roleState.client.model, cont: { roleState, signal, taskRuntime, userRole, activeMs: Date.now() - startedAt - pausedMs, segmentTimeoutMs: totalTimeoutMs, approvalPolicy, thinkingLevel: roleState.thinkingLevel, update }, gate: {
                    taskId, turn, startTurn, turnCeiling, totalTokens, budgetTokens: budgetTokens(),
                    searchCalls, browserCalls, approvalTimeouts,
                    tools, sandboxCfg, conversation, flags: gateFlags, stepNumber, emitStep,
                } });
                if (!gr.gate) { continuedToSuccessor = true; return; } // 이어가기(188): 후속 세그먼트로 넘김. 실패면 체인을 끄고 이 턴이 종전 마무리 턴(continuation-hook). 활성 시간은 주차 제외
                chainCtx = gr.chain; const gate = gr.gate; stepNumber = gate.stepNumber;
                const { effectiveTools, finalTurnReason } = gate;

                // 실행 중 사용자 중간 지시(steering) — 이 턴 경계에 도착한 지시를 conversation 에
                // user 메시지로 주입해 방향을 조정한다. 턴 경계 소비라 tool_call_id 매칭이 유지되고
                // 다음 checkpoint 에 자연 포함된다(resume 안전). 스텝으로 기록해 상세/카드에 노출. 계획 편집(139)도 여기서.
                stepNumber = await applyPendingSteering(taskId, turn, conversation, stepNumber, emitStep, taskRuntime);
                // 오래된 도구 결과 접기·창 초과 사전 판정(인계 요약)은 호출 직전에 한다 — agent-task/turn-context

                // per-call abort: 작업 잔여 예산을 호출에도 바인딩 — 응답이 hang 되면
                // 턴 사이 assertWithinLimits 까지 도달하지 못하므로 호출 자체를 끊는다.
                // 승인 대기 누적(pausedMs)은 예산에서 제외(4-1 pause-aware).
                // 시간 예산 바인딩·마무리 턴 최소 보장·부분 본문 보존 — agent-task/turn-call
                // 배정 외부 모델을 못 쓰면 설정대로 묻거나 멈춘 뒤 같은 턴을 다시 부른다 — 대기는 예산에서 빠진다(agent-task/model-switch)
                const called = await callTurnWithModelSwitch(() => callAgentTurnWithContext({
                    roleState, conversation, tools: withMemorySaveExposure(effectiveTools, conversation), signal,
                    taskId, userId: String(userId), turn, plan: taskRuntime?.getPlanSnapshot(), // 미완 단계 → 도구 필수(외부 하네스 P1)
                    totalTimeoutMs, elapsedActiveMs: Date.now() - startedAt - pausedMs,
                    finalTurn: !!finalTurnReason, onNote: addNote, onLostTokens: (n) => { totalTokens += n; return afterLostTokens(budgetTokens(), !!finalTurnReason, gateFlags, n); },
                }), switchCtx, turn - 1).catch((e) => e instanceof TurnFinalizeNeeded ? null : parkForModelOutage(e, { taskId, signal, update, failOnModelOutage: input.failOnModelOutage })); // 모델 서버가 끝내 응답하지 않으면 실패 대신 주차(model-wait) — 재실행이 붙은 예약 처음 실행만 실패
                if (!called) { turn--; continue; } // 끊긴 시도로 토큰이 마무리 기준에 닿았다 — 같은 턴을 다시 연다(위의 관문이 도구를 막거나, 여유가 있으면 산출 안내부터 한다)
                const { result, callSignal } = called;
                this.client = roleState.client;
                totalTokens += (result.metrics?.prompt_tokens ?? 0) + (result.metrics?.completion_tokens ?? 0);
                cacheUsage.add(result.metrics);
                // 토큰 상한을 호출 직후 즉시 검사 — 큰 도구 결과로 컨텍스트가 부풀어
                // 한도를 넘겼을 때 다음 턴까지 기다리지 않고 바로 중단(runaway 방어 강화). 마무리 턴과 그보다 먼저 준 산출 턴의 답은 받는다(turn-gate).
                const overLimit = pastLimitAfterTurn(totalTokens, budgetTokens(), !!finalTurnReason || gate.beforeFinal);

                // 도구 호출 정리(마무리 턴 차단·텍스트 도구 호출 승격·id 정리) — agent-task/turn-response.
                const screened = await normalizeTurnToolCalls({ result, finalTurnReason, taskId, userCtx, turn, conversation, stepNumber, emitStep, sharedBrowser: !!taskRuntime?.usesSharedBrowser, signal });
                stepNumber = screened.stepNumber;
                if (screened.skip) continue;

                // 빈 응답(본문·도구 호출 없음)은 최종 답변으로 받지 않고 되묻는다 — 일시적 빈 응답 한 번으로 작업이 끝나지 않게(turn-guards).
                if (isEmptyTurn(result) && emptyRetries < AGENT_TASK_LIMITS.EMPTY_RESPONSE_MAX_RETRIES) {
                    emptyRetries++;
                    stepNumber = await nudgeEmptyResponse({ roleState, conversation, taskId, stepNumber, emptyRetries, planIdx });
                    continue;
                }

                noteThinkingSuccess(runStateOf(roleState));
                conversation.push({
                    role: 'assistant',
                    content: result.content,
                    ...(result.tool_calls && { tool_calls: result.tool_calls }),
                    ...(result.reasoning_details && { reasoning_details: result.reasoning_details }), // OpenRouter 추론 블록 — 다음 요청에 그대로(#1657)
                });

                // stuck 감지 — 동일 응답(내용+도구호출)이 STUCK_THRESHOLD 회 연속되면 전략변경 유도(turn-guards).
                const stuck = pushStuckSignature(recentSignatures, result, AGENT_TASK_LIMITS.STUCK_THRESHOLD);
                if (stuck && !stuckNotified) {
                    // 도구 호출이 있으면 결과 뒤에 넣는다 — 호출과 결과 사이에 끼우면 짝이 깨져 턴 중간 재개·fork 가 매달린 호출을 못 찾는다.
                    if (result.tool_calls?.length) stuckPending = true; else conversation.push(replyNudge(getAgentTaskStuckNudge()));
                    stuckNotified = true;
                    logger.info(`[AgentTask] stuck 감지 → 전략변경 주입: ${taskId} (turn ${turn + 1})`);
                } else if (!stuck) stuckNotified = false;

                // 응답 스텝 기록(최종 답변 턴이면 아티팩트 분리) — agent-task/turn-response.
                const rec = await recordResponseStep({ result, turn, taskId, stepNumber, planIdx, emitStep });
                const { hasToolCalls, extracted, stepContent } = rec; stepNumber = rec.stepNumber;

                if (!hasToolCalls) {
                    // 계획만 쓰고 멈춘 첫 턴(산출물 없음)은 1회, 이후 턴의 "이제 ~하겠습니다"식 행동 예고는 상한까지 재촉하고 계속한다.
                    // 수행 불가 선언(마커)은 재촉하지 않고 관문으로 보낸다 — 판정은 agent-task/turn-stall.
                    // 상한을 넘긴 턴의 답은 재촉하지 않는다 — 다시 부를 수 없어 재촉하면 답만 잃는다.
                    const stall = overLimit ? null : pickNoToolNudge({ firstTurn: turn === startTurn && isFirstModelTurn(conversation), content: stepContent, artifactCount: extracted!.artifacts.length,
                        canAct: !finalTurnReason && turn < turnCeiling - 1, stallNudges });
                    if (stall) {
                        if (stall.note) { stallNudges++; await db.addAgentTaskStep({ taskId, stepNumber: stepNumber++, stepType: 'retry', content: stall.note, planStepIndex: planIdx() }); }
                        conversation.push(replyNudge(stall.nudge));
                        continue;
                    }
                    // 완료 판정은 finalizeTask 단일 관문 — 마커·verify·judge·산출물 영속(091).
                    checkExecution();
                    const fin = await finalizeTask({
                        taskId, goal, userId: String(userId), path: 'final_answer',
                        rawContent: result.content ?? '',
                        taskRuntime, sandboxCfg, usedTools, conversation, toolEvidence: buildJudgeToolEvidence(conversation), turn, stepNumber, verifyRetries: overLimit ? VERIFY_RETRIES_SPENT : verifyRetries, hold: verifyHold,
                        signal: callSignal, update, emitStep,
                    });
                    stepNumber = fin.stepNumber;
                    if (fin.kind === 'verify_retry') {
                        verifyRetries = bumpVerifyRetries(verifyRetries, fin.gate);
                        conversation.push(replyNudge(fin.nudge));
                        continue;
                    }
                    return;
                }

                // 도구 실행 전 체크포인트(124): assistant(tool_calls)까지 저장해 첫 도구에서 죽어도 턴 중간 재개가
                // LLM 재호출 없이 같은 호출을 이어가게 한다(승인 이어받기의 args_hash 도 그래야 맞는다).
                // 공유 브라우저 호출이 든 턴은 설정과 관계없이 저장한다 — 쓰기 호출은 저장된 턴에서만 실행한다(재개가 같은 id 로 이어받는다).
                const browserTurn = result.tool_calls!.some(isRecordedBrowserCall);
                const checkpointSaved = AGENT_TASK_LIMITS.MIDTURN_CHECKPOINT_ENABLED || browserTurn
                    ? await writeTurnCheckpoint(taskId, conversation, turn - 1, taskRuntime, roleState).then(() => true, () => false)
                    : false;
                // 도구 실행 + 체크포인트 — 승인 게이트·terminate 감지·스텝 영속은 agent-task/turn-executor.
                const turnExec = await executeTurnToolCalls({ goal, executionProof: roleState, checkpointSaved,
                    toolCalls: result.tool_calls!,
                    taskRuntime, sandboxCfg, extraToolNames, mcp, userCtx,
                    userId: String(userId), taskId, turn, conversation, usedTools, signal,
                    stepNumber, searchCalls, browserCalls, pausedMs, approvalTimeouts,
                    getCurStatus: () => curStatus,
                    update, emitStep,
                });
                stepNumber = turnExec.stepNumber;
                searchCalls = turnExec.searchCalls;
                browserCalls = turnExec.browserCalls;
                pausedMs = turnExec.pausedMs;
                approvalTimeouts = turnExec.approvalTimeouts;
                const { terminated, terminateSummary } = turnExec;
                if (stuckPending) { conversation.push(replyNudge(getAgentTaskStuckNudge())); stuckPending = false; }

                // terminate 도구 호출 — 깔끔한 완료 시그널(max_turns 소진 아님).
                // 종전엔 이 경로가 판정 없이 바로 completed 였다(빈 terminate 로 산출물 0 완료가
                // 라이브 재현). 최종 답변 경로와 같은 관문을 지나게 한다(091).
                // 상한을 넘긴 산출 턴은 함께 온 본문이 충분하면 그것으로 끝낸다(turn-gate).
                if (terminated || (overLimit && endsAfterTools(result.content))) {
                    checkExecution();
                    const fin = await finalizeTask({
                        taskId, goal, userId: String(userId), path: terminated ? 'terminate' : 'final_answer',
                        rawContent: result.content ?? '', terminateSummary,
                        taskRuntime, sandboxCfg, usedTools, conversation, toolEvidence: buildJudgeToolEvidence(conversation), turn, stepNumber, verifyRetries: overLimit ? VERIFY_RETRIES_SPENT : verifyRetries, hold: verifyHold,
                        signal: callSignal, update, emitStep,
                    });
                    stepNumber = fin.stepNumber;
                    if (fin.kind === 'verify_retry') {
                        verifyRetries = bumpVerifyRetries(verifyRetries, fin.gate);
                        conversation.push(replyNudge(fin.nudge));
                        continue;
                    }
                    return;
                }

                // end-of-turn 체크포인트: tool 결과까지 포함된 완전한 conversation + 완료 턴 + 계획(turn-reentry).
                await writeTurnCheckpoint(taskId, conversation, turn, taskRuntime, roleState);
            }

            // 턴 상한 도달 — 완주가 아니라 failed + checkpoint 보존(이어하기 가능). 근거는 finalize.
            await finalizeMaxTurnsExhausted({ taskId, userId, turnCeiling, conversation, taskRuntime, sandboxCfg, stepNumber, update, emitStep, held: verifyHold.answer });
        } catch (err) {
            // 질문 응답 대기 주차(F16.7) — 체크포인트·표식은 turn-executor 가 남겼다. 실행만 끝내 슬롯을 반납한다(재개는 hitl-park)
            if (err instanceof AgentTaskParked && (!signal.aborted || isShutdownAbort(signal))) { // 주차 — 사유를 실어 화면이 무엇을 기다리는지 보이게 한다
                parked = true; emitAgentTaskProgress({ userId, taskId, status: 'paused', progress: curProgress, currentTurn: curTurn, waitReason: err.message }); logger.info(`[AgentTask] 주차(${err.message}): ${taskId}`); return;
            }
            // signal.aborted 가 true 면 client.chat() 호출 도중 던져진 AbortError
            // ("Request was aborted") 도 사용자 취소로 분류 — 턴 사이 abort 뿐 아니라
            // LLM 호출 중간 취소도 cancelled 로 일관 처리.
            if (leaseLost) { logger.warn(`[AgentTask] 소유권을 잃어 실행 중단: ${taskId}`); return; } // 취소·실패가 아니다 — 상태는 새 소유자가 쓴다
            if (isShutdownAbort(signal)) { interrupted = true; await recordShutdownInterrupt(taskId, { totalTokens, ...cacheUsage.snapshot() }); return; } // 서버 종료 — 취소가 아니다. 부팅 복구가 집는 표식으로 남긴다
            const aborted = signal.aborted || (err instanceof AgentTaskAbort && err.kind === 'aborted');
            const kind = aborted ? 'aborted' : (err instanceof AgentTaskAbort ? err.kind : 'failed');
            const msg = err instanceof Error ? err.message : String(err);
            // 다시 실행할 수 있는 상태(cancelled·failed)를 쓰기 전에 미소비 승인을 닫는다 — 곧바로 온 재실행이 옛 승인을 쓰지 않게
            await getApprovalRegistry().closeTask(taskId);
            // 시간 예산으로 끊긴 마무리 턴의 부분 본문은 결과로 남긴다(turn-call 의 partialResultOf).
            await update({ status: aborted ? 'cancelled' : 'failed', error: aborted ? kind : msg, ...partialResultOf(err) })
                .catch((e) => logger.warn(`[AgentTask] 상태 갱신 실패: ${e}`));
            logger.warn(`[AgentTask] ${aborted ? '취소' : '실패'}: ${taskId} — ${kind}: ${msg}`);
        } finally {
            if (AgentTaskService.running.get(taskId) === this) AgentTaskService.running.delete(taskId); // 내 등록일 때만 — 다른 인스턴스 것을 지우지 않는다
            await lease.end(); clearProgress(taskId); // 끝난 실행의 쓰지 않은 진행은 버린다(R8)
            // 승인(주차면 질문 승인 유지)·steering·샌드박스(완료·주차는 workspace 보존) 정리 — agent-task/run-cleanup. 소유권을 잃었으면 새 소유자가 쓰고 있어 건너뛴다.
            if (!leaseLost) await cleanupTaskRun({ taskId, userId, taskRuntime, status: curStatus, parked, progress: curProgress, currentTurn: curTurn, interrupted, keepWorkspace: continuedToSuccessor });
            // 작업이 잡은 사용자 MCP 풀 참조 해제(R6) — 이 프로세스의 장부라 소유권을 잃어도 놓는다. 같은 프로세스가 이 작업을 다시 실행 중이면 그 실행의 것이다.
            if (!AgentTaskService.running.has(taskId)) void getToolRuntime().releaseUserToolsForTask(userId, taskId).catch(() => { /* noop */ });
        }
    }
}
