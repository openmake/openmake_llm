/**
 * Agent Task 한 턴의 도구 호출 실행 루프 — AgentTaskService 에서 분리 (파일 크기 가드).
 *
 * task 도구(영속 샌드박스)·extra(화이트리스트 호스트) 도구·일반 MCP 도구를 승인 게이트와 함께
 * 실행하고, 각 결과를 conversation·스텝(DB)·WS 로 반영한다. terminate 시그널을 감지해 호출부에
 * 완료 처리를 위임한다. 카운터(step/search/browser/paused)는 값으로 넘겨받아 갱신값을 반환한다.
 *
 * @module services/agent-task/turn-executor
 */
import { getUnifiedDatabase, getPool } from '../../data/models/unified-database';
import { getToolRuntime, TOOL_USER_INPUT_APPROVAL_NAME, type ToolRuntime, type ToolUserInputContext } from '../../runtime-ports/tool-runtime';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { TASK_TERMINATE_SENTINEL } from '../task-sandbox/tools';
import { requiresApproval, getApprovalRegistry, type ApprovalRejectReason, type ApprovalResult } from '../task-sandbox/approval-gate';
import { approvalStepDenial, policyStepDenial, type AgentTaskStepDenial } from './step-denial';
import { currentPlanStepIndex } from '../task-sandbox/planning';
import { runTool, isSearchTool } from './task-steps';
import { toolOutputSource, wrapUntrustedToolResult } from './tool-result-wrap';
import { returnsInstructions } from '../../tools/tool-results';
import { prepareToolArgs } from './tool-args';
import { prefetchReadOnlyCalls } from '../tool-parallel';
import { notifyApprovalPending } from './approval-pending';

import { AgentTaskAbort, AgentTaskParked, AgentTaskRecordError, AGENT_TASK_DEVICE_WAIT_REASON, AGENT_TASK_BROWSER_TAKEOVER_REASON } from './types';
import { isOwnershipAbort, isShutdownAbort } from './shutdown-drain';
import { isBrowserNotRunResult } from './browser-not-run';
import { isRecordedBrowserCall } from './browser-turn';
import { proofFields, type ExecutionProof } from './execution-proof';
import { writeTurnCheckpoint, markToolCallInFlight } from './turn-reentry';
import { hasSideEffects } from '../../config/tool-policy';
import { toolLoopHistory, priorRepetition, repetitionVerdict, cycleVerdict, sameErrorVerdict, rereadNote, retryAfterUnknownOutcome } from './tool-loop-guard';
import { needsReceipt, startReceipt, finishReceipt, receiptStatusOf } from './tool-receipt';
import { runWithToolCallContext, type BrowserCallContext } from '../../utils/tool-call-context';
import { runWithToolMediaSink, toolMediaSinkFor } from '../../utils/tool-media-sink';
import { isRejectedCall, findDuplicateCalls } from './turn-call-guards';
import { getMalformedToolArgsResult, getDuplicateToolCallResult, getToolCallTimeoutResult } from '../../prompts/agent-task-turn-loop';
import { AGENT_TASK_TURN_LOOP } from '../../config/agent-task-turn-loop';
import { runWithToolCallCap } from './tool-call-cap';
import { createLogger } from '../../utils/logger';
import { getAgentTaskUnknownOutcomeNotice, getAgentTaskUnknownOutcomeQuestion, getAgentTaskUnknownOutcomeDeclinedNotice, getAgentTaskUnknownOutcomeAnswerNotice, type UnknownOutcomeCause } from '../../prompts/agent-task-prompt';
import { getApprovalRejectedNotice } from '../../prompts/agent-task-approval';
import { AgentTaskRepository } from '../../data/repositories/agent-task-repository';
import { touchProgress } from './progress-tracker';
import type { TaskRuntime } from '../task-sandbox/runtime';
import type { TaskSandboxConfig } from '../../config/task-sandbox';
import type { UserContext } from '../../tool-contract/types';
import { approvalServerOf, approvedDestinationOf, callServerOf, isServerRefusal, type ApprovedDestination } from '../../tool-contract/canonical-tool-name';
import type { ChatMessage, ToolCall } from '../../llm/types';

const logger = createLogger('AgentTaskService');

type UnifiedDb = ReturnType<typeof getUnifiedDatabase>;
type AgentTaskUpdatePayload = Parameters<UnifiedDb['updateAgentTask']>[1];

interface TurnToolExecInput {
    /** 이 턴에서 모델이 요청한 도구 호출 (recoverTextToolCalls 승격분 포함). */
    toolCalls: ToolCall[];
    taskRuntime: TaskRuntime | null;
    sandboxCfg: TaskSandboxConfig;
    /** 샌드박스 밖 호스트에서 실행되는 도구 이름(tool-assembly). 승인 게이트는 이 집합과 무관하게 task 도구가 아닌
     *  모든 호출에 적용한다 — 목록 밖 이름(위조·환각 호출)도 게이트를 비켜 가지 않게(#1469). */
    extraToolNames: Set<string>;
    mcp: ToolRuntime;
    userCtx: UserContext;
    userId: string;
    taskId: string;
    /** 작업 목표 — 도구 결과 래퍼(tool-result-wrap)가 결과 뒤에 다시 적는다. 없으면 래퍼를 쓰지 않는다. */
    goal?: string;
    turn: number;
    conversation: ChatMessage[];
    /** 실제 사용한 도구 추적 (goal judge 실행 컨텍스트) — 제자리 갱신. */
    usedTools: Set<string>;
    /** 실제 핸들러가 끝난 뒤에만 표시한다. 승인 거절, 차단 안내, 종료 선언은 제외한다. */
    executionProof?: ExecutionProof;
    signal: AbortSignal;
    stepNumber: number;
    searchCalls: number;
    browserCalls: number;
    pausedMs: number;
    /** 승인 무응답(timeout) 누적 횟수 — HITL 강등 판단(호출부). */
    approvalTimeouts: number;
    /** 상태 전이(paused↔running) 판단용 — 최신 curStatus 를 읽는다. */
    getCurStatus: () => string;
    update: (u: AgentTaskUpdatePayload) => Promise<void>;
    /** denial: 실행하지 않은 호출의 거절 표지(step-denial) — 진행 알림의 step 에 실린다(채팅 작업 카드의 "거절됨"). */
    emitStep: (stepType: string, toolName?: string, content?: string | null, denial?: AgentTaskStepDenial) => void;
    /** 턴 중간 재개(172): 실행 도중 끊겨 결과를 알 수 없는 호출 id — 다시 실행하지 않고 안내를 결과로 기록한다. */
    unknownOutcomeId?: string;
    /** 턴 중간 재개(124): tool_call_id → 이미 실행된 결과. 있는 호출은 재실행하지 않고 결과만 대화에 싣는다. */
    journal?: Map<string, string>;
    /** 이 턴의 실행 전 체크포인트가 저장됐는가 — 공유 브라우저의 쓰기 호출은 저장된 턴에서만 실행한다 */
    checkpointSaved?: boolean;
}

interface TurnToolExecResult {
    /** terminate 도구 호출로 깔끔한 완료 시그널이 왔는지. */
    terminated: boolean;
    terminateSummary: string;
    stepNumber: number;
    searchCalls: number;
    browserCalls: number;
    pausedMs: number;
    approvalTimeouts: number;
}

/**
 * 한 턴의 도구 호출을 순차 실행한다. conversation·usedTools 는 제자리 갱신하고,
 * 카운터/terminate 상태는 반환값으로 넘긴다.
 */
export async function executeTurnToolCalls(input: TurnToolExecInput): Promise<TurnToolExecResult> {
    const {
        toolCalls, taskRuntime, sandboxCfg, mcp, userCtx, userId, taskId,
        turn, conversation, usedTools, signal, getCurStatus, update, emitStep,
    } = input;
    const db = getUnifiedDatabase();
    // 이름은 응답을 정리할 때 이미 풀었다(turn-response — 재개한 호출은 체크포인트에 남은 그 이름). 여기서 다시 풀지 않는다 — 대화·체크포인트에 남은 이름과 갈린다.
    let { stepNumber, searchCalls, browserCalls, pausedMs, approvalTimeouts } = input;
    // 승인 무응답 카운트 — task 도구(runtime 내부 게이트)·extra 도구(아래 명시 게이트) 공용.
    const onApprovalRejected = (info: { toolName: string; reason: string }): void => {
        if (info.reason === 'timeout') approvalTimeouts++;
    };

    // 도구 실행 + 체크포인트
    let terminated = false;
    let terminateSummary = '';
    // 승인 대기 진입 콜백 — task 도구·extra 도구 공용(status='paused' + 알림). 발행 내용은 approval-pending 참고.
    const onApprovalPending = (toolName: string, args?: Record<string, unknown>) => notifyApprovalPending({ userId, taskId, update, taskRuntime }, toolName, args);
    // 질문형 승인 만료 → 주차(F16.7): 질문 호출은 결과 없이 남겨 체크포인트하고 주차 표식 후 실행을 끝낸다.
    // 답이 오면 hitl-park 가 재개하고, turn-reentry 가 같은 호출을 다시 실행해 결정을 이어받는다(이미 끝난 호출은 저널 재사용).
    let parkRequested = false;
    // 실행 중 표식(172)을 남긴 호출인가 — 결과 스텝 뒤(또는 주차 전)에 지운다.
    let inFlightMarked = false;
    // reason 을 주면 그 사유로 표식한다(기기 대기) — 생략은 질문 응답 대기.
    const park = async (reason?: string): Promise<never> => {
        if (inFlightMarked) await markToolCallInFlight(taskId, null); // 주차된 호출은 재개 때 다시 실행된다
        if (input.executionProof) await writeTurnCheckpoint(taskId, conversation, turn - 1, taskRuntime, input.executionProof);
        else await writeTurnCheckpoint(taskId, conversation, turn - 1, taskRuntime);
        await update({ status: 'paused' });
        if (reason) await new AgentTaskRepository(getPool()).markParked(taskId, reason);
        else await new AgentTaskRepository(getPool()).markParked(taskId);
        throw new AgentTaskParked(reason);
    };
    // 도구가 사용자 입력을 기다리는 중인 요청 수 — 그동안은 도구 호출 시간 상한을 세지 않는다(tool-call-cap).
    let waitingForUser = 0;
    // 외부 MCP 서버의 사용자 입력 요청(F13.10) — ask_human 과 같은 채널로 묻는다(자동승인·정책 무관, 대기는 pause-aware).
    const elicitCtx: ToolUserInputContext = {
        taskId,
        ask: async (args) => {
            waitingForUser++;
            const r = await getApprovalRegistry().request(
                { taskId, userId, toolName: TOOL_USER_INPUT_APPROVAL_NAME, args },
                // parkDeferred — parked 뒤에도 도구 호출(병렬 선실행 전부)이 끝나야 주차하므로 슬롯을 양보하지 않는다
                { timeoutMs: sandboxCfg.approvalTimeoutMs, signal, onPending: (p) => onApprovalPending(p.toolName, p.args), parkable: true, parkDeferred: true },
            ).finally(() => { waitingForUser--; });
            pausedMs += r.waitedMs;
            if (r.reason === 'parked') { parkRequested = true; return r; } // 서버엔 cancel, 도구가 끝나면 주차
            if (r.decision === 'rejected') onApprovalRejected({ toolName: TOOL_USER_INPUT_APPROVAL_NAME, reason: r.reason ?? 'user' });
            if (getCurStatus() === 'paused') await update({ status: 'running' }).catch(() => { /* noop */ });
            return r;
        },
    };
    // 결과 불명 호출(172) — 사용자에게 묻는다: 승인 = 다시 실행(undefined), 그 밖은 다시 실행하지 않고 돌려줄 도구 결과.
    // 유예가 지나면 다른 승인처럼 주차하되 표식은 남긴다 — 재개 때 같은 질문으로 결정을 이어받는다.
    const resolveUnknownOutcome = async (name: string, toolCallId: string, cause: UnknownOutcomeCause = 'restart'): Promise<string | undefined> => {
        if (!AGENT_TASK_LIMITS.REENTRY_UNKNOWN_OUTCOME_ASK) return getAgentTaskUnknownOutcomeNotice(name);
        const r = await getApprovalRegistry().request(
            { taskId, userId, toolName: 'ask_human', args: { question: getAgentTaskUnknownOutcomeQuestion(name, cause), toolName: name, toolCallId } },
            { timeoutMs: sandboxCfg.approvalTimeoutMs, signal, onPending: (p) => onApprovalPending(p.toolName, p.args), parkable: true },
        );
        pausedMs += r.waitedMs;
        if (r.reason === 'parked') await park();
        if (getCurStatus() === 'paused') await update({ status: 'running' }).catch(() => { /* noop */ });
        if (r.decision === 'approved') return r.text?.trim() ? getAgentTaskUnknownOutcomeAnswerNotice(name, r.text.trim(), cause) : undefined;
        return r.reason === 'user' ? getAgentTaskUnknownOutcomeDeclinedNotice(name, cause) : getAgentTaskUnknownOutcomeNotice(name);
    };
    // 모델에 보이는 도구 결과 — 샌드박스 밖에서 온 결과(호스트·외부 도구)와 browser 는 데이터로 감싼다(플래그 ON·목표가 있을 때만).
    // 결과가 따를 지침인 도구(스킬 불러오기)는 감싸지 않는다 — 감싸면 지침을 따르지 말라는 안내가 붙는다.
    // 출처 태그(tool·server·url)는 호출 이름·인자에서 만든다(toolOutputSource).
    const forModel = (name: string, args: Record<string, unknown>, result: string): string =>
        AGENT_TASK_LIMITS.TOOL_RESULT_WRAP_ENABLED && input.goal && (name === 'browser' || !taskRuntime?.isTaskTool(name)) && !returnsInstructions(name)
            ? wrapUntrustedToolResult(result, input.goal, toolOutputSource(name, args))
            : result;
    /** 다음에 기록할 도구 결과에 실을 조각(tool-answers) */
    const answers: string[] = [];
    const recordExecution = (result: string): string => {
        if (input.executionProof && receiptStatusOf(result) === 'succeeded') input.executionProof.executedTool = true;
        return result;
    };
    // 호스트·외부 도구 호출 — 공통 시간 상한을 걸고, 중단 신호가 오면 호출이 끝나기를 기다리지 않는다(tool-call-cap).
    // onDenial: 정책이 막아 실행하지 않은 호출(도구 결과의 denial — 거절한 자리가 싣는다)을 호출부가 스텝에 남긴다.
    // 시간 상한으로 끝난 호출은 늦게 온 표지를 받지 않는다(결과 글은 시간 초과 안내다).
    // to: 승인을 거친 호출이 갈 곳 — 묻기 전에 정한 서버(기다리는 동안 바뀌었으면 부르지 않는다), 또는 실행할 때 하나로 정하라는 표식.
    const execTool = (name: string, args: Record<string, unknown>, onDenial?: (d: AgentTaskStepDenial) => void, to?: ApprovedDestination | null): Promise<string> => {
        let denial: AgentTaskStepDenial | undefined;
        let timedOut = false;
        return runWithToolCallCap(
            () => runWithToolMediaSink(toolMediaSinkFor(taskRuntime), () => getToolRuntime().runWithUserInputContext(elicitCtx, () => runTool(
                mcp, name, args, userCtx, taskRuntime?.spillLargeResult, signal, (a) => answers.push(a), undefined, (d) => { denial = policyStepDenial(d); }, to,
            ))),
            {
                capMs: AGENT_TASK_TURN_LOOP.TOOL_CALL_TIMEOUT_MS, signal, isWaitingForUser: () => waitingForUser > 0,
                onTimeout: () => { timedOut = true; logger.warn(`[AgentTask] 도구 호출 시간 상한 초과: ${taskId} — ${name}`); return getToolCallTimeoutResult(name, AGENT_TASK_TURN_LOOP.TOOL_CALL_TIMEOUT_MS); },
            },
        ).then((result) => {
            if (denial && !timedOut) onDenial?.(denial);
            return recordExecution(result);
        });
    };
    // 외부 도구(175) — 영수증을 남기고 멱등 키를 호출 문맥에 실어 실행한다(외부 MCP 클라이언트가 읽어 서버에 보낸다).
    let receiptOpen = false;
    const execWithReceipt = async (name: string, args: Record<string, unknown>, toolCallId: string | undefined, onDenial?: (d: AgentTaskStepDenial) => void, to?: ApprovedDestination | null): Promise<string> => {
        if (!AGENT_TASK_LIMITS.REENTRY_UNKNOWN_OUTCOME_ENABLED || toolCallId === undefined || !needsReceipt(name, args)) return execTool(name, args, onDenial, to);
        const idempotencyKey = await startReceipt(taskId, toolCallId, name, args);
        receiptOpen = true;
        return runWithToolCallContext({ idempotencyKey }, () => execTool(name, args, onDenial, to));
    };
    // 읽기 전용 extra 도구(web_search 등) 병렬 선실행. 승인이 필요한 호출은 **자동 승인 작업에서만**
    // 포함한다 — 아니면 승인 창이 동시에 N개 뜬다(HITL fan-in). 결과·스텝 영속은 아래 루프가
    // 원래 순서로 처리하므로 체크포인트 계약은 그대로다.
    const journal = input.journal ?? new Map<string, string>();
    // 한 응답 안의 같은 읽기 호출 — 첫 호출만 실행하고 나머지는 그 호출을 가리키는 짧은 결과로 답한다(turn-call-guards).
    const duplicateOf = findDuplicateCalls(toolCalls);
    // 선실행 호출의 거절 표지(tool_call_id → 표지) — 결과와 함께 아래 순차 루프가 스텝에 남긴다(선실행은 병렬이라 호출별로 둔다).
    const prefetchDenials = new Map<string, AgentTaskStepDenial>();
    const prefetched = await prefetchReadOnlyCalls(
        toolCalls.filter((tc) => (tc.id === undefined || !journal.has(tc.id)) && !isRejectedCall(tc) && !duplicateOf.has(tc)).map((tc) => ({ id: tc.id, name: tc.function.name, tc })),
        ({ name, tc }) => !taskRuntime?.isTaskTool(name)
            && (!requiresApproval(sandboxCfg.approvalPolicy, name, (tc.function.arguments ?? {}) as Record<string, unknown>)
                || getApprovalRegistry().autoApproves(taskId, name, (tc.function.arguments ?? {}) as Record<string, unknown>)),
        async ({ name, tc }) => {
            const args = (tc.function.arguments ?? {}) as Record<string, unknown>;
            const noteDenial = (d: AgentTaskStepDenial | undefined): void => { if (d && tc.id !== undefined) prefetchDenials.set(tc.id, d); };
            // task 도구가 아닌 호출은 모두 호스트 실행 — 아래 순차 경로와 같이 extra 집합 여부와 무관하게 게이트를 거친다(#1469).
            if (requiresApproval(sandboxCfg.approvalPolicy, name, args)) {
                // 자동 승인 작업만 여기 온다 — 감사·집계를 위해 같은 레지스트리를 거친다(즉시 approved). 외부 서버 호출은 자동 승인되지 않아(바닥) 정할 서버가 없다.
                const r = await getApprovalRegistry().request(
                    { taskId, userId, toolName: name, args },
                    { timeoutMs: sandboxCfg.approvalTimeoutMs, signal, policy: sandboxCfg.approvalPolicy },
                );
                pausedMs += r.waitedMs;
                if (r.decision !== 'approved') {
                    noteDenial(approvalStepDenial(r.reason));
                    return getApprovalRejectedNotice(name, r.reason, r.text);
                }
            }
            return execTool(name, args, noteDenial);
        },
        { signal, path: 'agent-task' },
    );
    for (const tc of toolCalls) {
        if (signal.aborted) throw new AgentTaskAbort('aborted');
        if (parkRequested) await park(); // 선실행(prefetch) 중 주차 — 이 턴 호출은 재개 때 다시 실행된다
        const name = tc.function.name;
        // 인자 JSON 이 깨진 호출·한 응답 안의 중복 호출 — 실행하지 않으므로 사용 도구·검색/브라우저 횟수에 세지 않는다(turn-call-guards).
        const malformed = isRejectedCall(tc);
        const original = duplicateOf.get(tc);
        // 이 호출이 사용 도구에 처음 넣었는가 — 공유 브라우저가 실행하지 않은 호출이면 되돌린다
        const addedTool = !malformed && !original && !usedTools.has(name);
        if (!malformed && !original) {
            usedTools.add(name);
            if (isSearchTool(name)) searchCalls++;
            if (name === 'browser') browserCalls++;
        }
        // 공유 브라우저 호출(browser, 브라우저 절차 skill_run) — 호출 기록이 실행 여부를 정하므로 실행 중 표식·결과 불명 질문에서 뺀다
        const recordedBrowser = !!taskRuntime?.usesSharedBrowser && isRecordedBrowserCall(tc);
        const sharedBrowserTool = recordedBrowser && name === 'browser';
        const browserCtx: BrowserCallContext | undefined = recordedBrowser ? {
            callId: tc.id!, userId, checkpointSaved: input.checkpointSaved === true,
            onWaited: (ms) => { pausedMs += ms; }, onApprovalPending: (toolName, args) => onApprovalPending(toolName, args),
        } : undefined;
        const args = (tc.function.arguments ?? {}) as Record<string, unknown>;
        let toolResult: string;
        // 이 호출을 실행하지 않은 까닭(승인 거절·정책 거절) — 거절한 자리가 알린 것만, 결과 스텝·진행 알림에 싣는다(step-denial)
        let stepDenial: AgentTaskStepDenial | undefined;
        const noteDenial = (d: AgentTaskStepDenial | undefined): void => { stepDenial = d; };
        let consumeAnswer: (() => Promise<void>) | undefined;
        // 기기 대기(P1-4) — 이 호출의 결과를 기록한 뒤 주차한다(쓰기·실행을 보낸 뒤 끊겨 결과 불명).
        let parkForDeviceAfterRecord = false;
        inFlightMarked = false;
        receiptOpen = false;
        // 부작용 도구는 승인 뒤·실행 직전에 표식을 남긴다 — 재개 때 저널에 없으면 결과 불명(다시 실행하지 않음).
        const beforeExecute = AGENT_TASK_LIMITS.REENTRY_UNKNOWN_OUTCOME_ENABLED && tc.id !== undefined && hasSideEffects(name, args)
            ? async (): Promise<void> => { inFlightMarked = true; await markToolCallInFlight(taskId, tc.id!, name); }
            : undefined;
        const journaled = tc.id !== undefined ? journal.get(tc.id) : undefined;
        const pre = tc.id !== undefined ? prefetched.get(tc.id) : undefined;
        // 기기와 끊겨 결과 불명으로 끝난 쓰기를 다시 하려 하는가 — 두 번 나가지 않게 사용자에게 묻고(승인하면 다시 실행),
        // 이미 다시 실행하지 않기로 한 쓰기는 묻지 않고 막는다.
        const deviceRetry = journaled === undefined && tc.id !== undefined && !malformed && !sharedBrowserTool && hasSideEffects(name, args)
            ? retryAfterUnknownOutcome(conversation, name, args) : null;
        const unknownResult = journaled === undefined && tc.id !== undefined && !sharedBrowserTool && tc.id === input.unknownOutcomeId
            ? await resolveUnknownOutcome(name, tc.id)
            : deviceRetry === 'ask' ? await resolveUnknownOutcome(name, tc.id!, 'device')
                : deviceRetry === 'declined' ? getAgentTaskUnknownOutcomeDeclinedNotice(name, 'device') : undefined;
        // 반복 가드 — 같은 호출의 연속 실패·같은 결과 반복을 대화에서 세어 안내하거나 실행하지 않는다(tool-loop-guard).
        const history = AGENT_TASK_LIMITS.TOOL_LOOP_GUARD_ENABLED && journaled === undefined && unknownResult === undefined && !original
            ? toolLoopHistory(conversation) : undefined;
        const loop = history ? repetitionVerdict(priorRepetition(history, name, args), { readOnly: !hasSideEffects(name, args), toolName: name }, {
                warnFailures: AGENT_TASK_LIMITS.TOOL_LOOP_WARN_FAILURES, blockFailures: AGENT_TASK_LIMITS.TOOL_LOOP_BLOCK_FAILURES,
                warnSameResult: AGENT_TASK_LIMITS.TOOL_LOOP_WARN_SAME_RESULT, blockSameResult: AGENT_TASK_LIMITS.TOOL_LOOP_BLOCK_SAME_RESULT,
            })
            : undefined;
        // 주기 반복(A-B-A-B) — 서로 다른 호출이 같은 결과로 번갈아 되풀이되면 같은 두 단계로 다룬다.
        const cycle = history ? cycleVerdict(history, name, args) : undefined;
        // 같은 오류 반복 — 같은 도구가 인자만 바꾼 채 같은 오류 문구로 연속 실패하면 같은 두 단계로 다룬다(서명 무관).
        const sameError = history ? sameErrorVerdict(history, name, {
            warn: AGENT_TASK_LIMITS.TOOL_LOOP_WARN_SAME_ERROR, block: AGENT_TASK_LIMITS.TOOL_LOOP_BLOCK_SAME_ERROR,
            excerptMaxChars: AGENT_TASK_LIMITS.TOOL_LOOP_SAME_ERROR_EXCERPT_MAX_CHARS,
        }) : undefined;
        touchProgress(taskId); // 도구 실행 직전 — 긴 도구 호출을 멈춤으로 오판하지 않게(191, R8)
        if (journaled !== undefined) {
            // 저널 재사용(124) — 결과는 이미 스텝에 있으므로 대화에만 싣고 스텝·체크포인트는 건너뛴다.
            conversation.push({ role: 'tool', content: forModel(name, args, journaled), tool_name: name, tool_call_id: tc.id });
            await taskRuntime?.settleReusedCall?.(name, args);
            if (recordedBrowser && isBrowserNotRunResult(journaled)) {
                // 처음 실행 때 빼 둔 미실행 호출 — 재개에서도 호출 횟수·사용 도구에 넣지 않는다
                if (name === 'browser') browserCalls--;
                if (addedTool) usedTools.delete(name);
            }
            continue;
        } else if (unknownResult !== undefined) {
            toolResult = unknownResult;
            inFlightMarked = true; // 남아 있는 표식을 아래에서 지운다
        } else if (malformed) {
            toolResult = getMalformedToolArgsResult(name);
        } else if (original) {
            toolResult = getDuplicateToolCallResult(name, original.id);
        } else if (loop?.block) {
            toolResult = loop.blockedResult;
        } else if (cycle?.block) {
            toolResult = cycle.blockedResult;
        } else if (sameError?.block) {
            toolResult = sameError.blockedResult;
        } else if (pre !== undefined) {
            toolResult = pre;
            noteDenial(prefetchDenials.get(tc.id!)); // pre 는 id 가 있는 호출만 있다
        } else if (taskRuntime?.isTaskTool(name)) {
            // task 도구 — 승인 게이트 통과 후 영속 샌드박스에서 실행.
            // onApprovalWaited: 승인 대기 시간을 pausedMs 로 누적(4-1 pause-aware 타임아웃).
            let started = false;
            const run = (): Promise<string> => taskRuntime.executeTaskTool(name, args, {
                signal,
                onApprovalPending: (p) => onApprovalPending(p.toolName, p.args),
                onApprovalWaited: (ms) => { pausedMs += ms; },
                onApprovalRejected,
                onDenial: noteDenial,
                onStoredAnswer: (consume) => { consumeAnswer = consume; },
                onBeforeExecute: async (info) => { if (!info?.sharedBrowser) await beforeExecute?.(); started = true; },
            });
            toolResult = await (browserCtx ? runWithToolCallContext({ browserCall: browserCtx }, run) : run())
                .catch((e: unknown) => (e instanceof AgentTaskParked ? park() : Promise.reject(e)));
            if (browserCtx?.settlement?.notRun) {
                // 실행하지 않은 브라우저 호출 — 호출 횟수·사용 도구·실행 증거에 넣지 않는다
                started = false;
                if (name === 'browser') browserCalls--;
                if (addedTool) usedTools.delete(name);
            }
            // 로컬 기기가 사라졌다 — 닿지 않은 호출은 결과 없이 주차(재개 때 다시 실행), 결과 불명은 안내를 남기고 주차.
            const deviceLoss = taskRuntime.consumeDeviceLoss?.() ?? null;
            if (deviceLoss === 'rerunnable') await park(AGENT_TASK_DEVICE_WAIT_REASON);
            // 사용자가 브라우저를 넘겨받아 실행하지 않았다 — 결과 없이 주차해 실행 자리를 반납하고, 돌려받으면 같은 호출을 다시 실행한다.
            if (deviceLoss === 'browser_takeover') await park(AGENT_TASK_BROWSER_TAKEOVER_REASON);
            parkForDeviceAfterRecord = deviceLoss === 'unknown';
            if (getCurStatus() === 'paused') await update({ status: 'running' }).catch(() => { /* noop */ });
            if (toolResult.includes(TASK_TERMINATE_SENTINEL)) {
                terminated = true;
                terminateSummary = String(args.summary ?? '');
            } else if (started && !deviceLoss) recordExecution(toolResult);
        } else {
            // 호스트 실행 도구(extra·동적·legacy OFF 전체, 그리고 노출 목록 밖 이름) — 샌드박스 밖 API 프로세스에서 실행되지만
            // HITL 승인은 task 도구와 동일 적용한다. 실행 위치(샌드박스 ON/OFF)나 목록 노출 여부로 승인이 빠지지 않는다(#1469).
            let decision: 'approved' | 'rejected' = 'approved';
            let rejectReason: ApprovalRejectReason | undefined;
            let rejectText: string | undefined;
            let destination: ApprovedDestination | null = null;
            if (requiresApproval(sandboxCfg.approvalPolicy, name, args)) {
                const server = await callServerOf(mcp, userId, name, args);
                if (!isServerRefusal(server)) destination = approvedDestinationOf(mcp, name, args, server);
                const r: ApprovalResult = isServerRefusal(server) ? { decision: 'rejected', ...server, waitedMs: 0 } : await getApprovalRegistry().request(
                    { taskId, userId, toolName: name, args, server: approvalServerOf(mcp, name, args, server) },
                    { timeoutMs: sandboxCfg.approvalTimeoutMs, signal, onPending: (p) => onApprovalPending(p.toolName, p.args), parkable: true, policy: sandboxCfg.approvalPolicy },
                );
                decision = r.decision;
                rejectReason = r.reason;
                rejectText = r.text;
                pausedMs += r.waitedMs; // 4-1 pause-aware
                if (rejectReason === 'parked') await park(); // 유예 초과 → 주차: 실행 전이라 결과 없이 체크포인트, 재개 때 결정 이어받음
                if (decision === 'rejected') onApprovalRejected({ toolName: name, reason: rejectReason ?? 'user' });
                // 승인 대기가 남긴 paused 만 되돌린다 — 승인 없이 실행하는 호출은 상태를 건드리지 않는다(mcp_elicit 주차 계약).
                if (getCurStatus() === 'paused') await update({ status: 'running' }).catch(() => { /* noop */ });
            }
            // 실행 기록(표식·영수증) 저장 실패 — fail-closed 모드에서만 던진다: 실행하지 않고 안내를 결과로 남긴다.
            if (decision !== 'approved') noteDenial(approvalStepDenial(rejectReason)); // 중단(abort)은 거절로 남기지 않는다
            toolResult = decision === 'approved'
                ? await (async () => { await beforeExecute?.(); return execWithReceipt(name, args, tc.id, noteDenial, destination); })()
                    .catch((e: unknown) => (e instanceof AgentTaskRecordError ? `Error: ${e.message}` : Promise.reject(e)))
                : getApprovalRejectedNotice(name, rejectReason, rejectText);
        }
        if (parkRequested) await park(); // mcp_elicit 주차 — 결과(cancel 응답)는 기록하지 않는다
        // 서버 종료로 끊긴 호출의 결과(중단 오류·승인 자동 거절)는 저널에 남기지 않는다 — 남기면 재개가 그것을 실제 결과로 읽는다.
        // 비정상 종료와 같이 둔다: 재개 때 읽기 호출은 다시 실행하고, 부작용 호출은 실행 중 표식으로 결과 불명 처리된다.
        // 실행 소유권을 잃은 실행도 같다 — 다른 실행이 이 작업을 이어 가므로 결과를 쓰지 않는다
        if (isShutdownAbort(signal) || isOwnershipAbort(signal)) throw new AgentTaskAbort('aborted');
        if (loop && !loop.block && !cycle?.block && !sameError?.block) toolResult += loop.noteFor(forModel(name, args, toolResult)) || cycle!.noteFor(forModel(name, args, toolResult)) || sameError!.noteFor(forModel(name, args, toolResult)) || rereadNote(conversation, name, args, toolResult);
        conversation.push({
            role: 'tool',
            content: forModel(name, args, toolResult),
            tool_name: name,
            tool_call_id: tc.id,
            ...(answers.length > 0 ? { toolAnswers: answers.splice(0) } : {}),
        });
        await db.addAgentTaskStep({
            taskId,
            stepNumber: stepNumber++,
            stepType: 'tool_result',
            toolName: name,
            content: toolResult,
            // 스텝→플랜 노드 귀속(088) — plan_update 직후엔 갱신된 스냅샷 기준(새 단계로 귀속).
            planStepIndex: taskRuntime ? currentPlanStepIndex(taskRuntime.getPlanSnapshot()) : undefined,
            // 호출 인자 영속(091) — 마스킹·크기 캡은 prepareToolArgs 가 담당(사후 원인 분석).
            toolArgs: prepareToolArgs(args),
            // 도구 호출 저널(124) — 재개 시 이 id 가 있는 호출은 재실행하지 않는다.
            toolCallId: tc.id,
            // 실행하지 않은 호출의 거절 표지(234) — 작업 화면이 "실패" 대신 "거절됨 · 사유"로 보인다. 글·status 는 그대로다.
            ...(stepDenial ? { denial: stepDenial } : {}),
        });
        await consumeAnswer?.(); // 답을 쓴 결과가 저장됐다 — 이제 다시 쓰지 않는다
        // 영수증 종료(175) — 실행했으면 결과대로, 결과 불명인데 다시 실행하지 않았으면 outcome_unknown 으로 닫는다.
        if (receiptOpen) await finishReceipt(taskId, tc.id!, receiptStatusOf(toolResult));
        else if (unknownResult !== undefined && needsReceipt(name, args)) await finishReceipt(taskId, tc.id!, 'outcome_unknown');
        if (inFlightMarked) await markToolCallInFlight(taskId, null);
        // 공유 브라우저 — 결과 스텝이 저장된 뒤에만 ack·화면 본 세대를 남긴다(그 전에 끊기면 재개가 같은 결과를 다시 받는다)
        await browserCtx?.settlement?.settle?.().catch(() => { /* 다음 호출이 다시 확인한다 */ });
        if (stepDenial) emitStep('tool_result', name, toolResult, stepDenial);
        else emitStep('tool_result', name, toolResult);
        touchProgress(taskId); // 마지막 진행 시각(191, R8)
        // 턴 중간 체크포인트(6-4, opt-in): 도구 결과 단위로 저장 — 이 시점 conversation 은
        // assistant(tool_calls)+실행된 tool 결과들로 유효하며, resume 이 같은 턴(fromTurn=turn)
        // 에서 LLM 호출로 자연 이어져 이미 실행된 도구(특히 write)를 재실행하지 않는다.
        if (AGENT_TASK_LIMITS.MIDTURN_CHECKPOINT_ENABLED) {
            await db.updateAgentTask(taskId, {
                checkpoint: { conversation, completedTurn: turn - 1, ...proofFields(taskId, input.executionProof) },
            }).catch(() => { /* checkpoint 실패는 실행을 막지 않음 */ });
        }
        if (parkForDeviceAfterRecord) await park(AGENT_TASK_DEVICE_WAIT_REASON);
    }

    return { terminated, terminateSummary, stepNumber, searchCalls, browserCalls, pausedMs, approvalTimeouts };
}
