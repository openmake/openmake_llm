/**
 * Agent Task 서브에이전트 위임 (Phase 5-1).
 *
 * delegate 도구를 1-shot 자문에서 **depth=1 미니 tool-loop** 로 승격한다 — 서브에이전트가
 * 전문가 페르소나 + 안전 도구 서브셋(호스트 화이트리스트, 예: web_search)으로 하위 목표를
 * 실제 수행하고 결과를 반환한다.
 *
 * 폭주 가드(설계 원칙 — 재귀·비용 차단):
 *  - depth 1 고정: 서브에이전트 도구 목록에 delegate 없음(재위임 구조적 불가).
 *  - 턴 상한 SUBAGENT_MAX_TURNS(기본 3) · 위임당 토큰 상한 SUBAGENT_MAX_TOKENS.
 *  - 토큰은 onTokens 로 부모 totalTokens 에 합산 — 부모 runaway 가드도 함께 적용.
 *  - 도구는 부모와 동일한 HITL 승인 게이트 경유(정책 우회 없음) — 자동승인 task 면 즉시.
 *  - 받은 도구 목록 밖 이름(위조·환각)은 어떤 실행 경로로도 실행하지 않는다. 채팅 서브(skipApprovalGate)는 승인 창이 없어
 *    기다리지 않을 뿐 권한 판정은 그대로 한다 — 부모 정책과 실제 인자로 승인이 필요하면 거절(바닥은 policy_floor, 그 밖은 unattended).
 *  - 샌드박스(쓰기) 도구는 제외 — 부모 컨테이너 상태를 서브가 변경하지 못함.
 *
 * @module services/agent-task/subagent
 */
import type { LLMClient } from '../../llm';
import { cutAttemptOf, receivedTextOf, rejectCutAnswer } from '../../llm/stream-abort';
import type { ChatMessage, ToolCall, ToolDefinition, UsageMetrics } from '../../llm/types';
import { getToolRuntime } from '../../runtime-ports/tool-runtime';
import type { UserContext } from '../../tool-contract/types';
import { approvalServerOf, approvedDestinationOf, callServerOf, canonicalizeToolNames, isServerRefusal, type ApprovedDestination } from '../../tool-contract/canonical-tool-name';
import type { TaskSandboxConfig } from '../../config/task-sandbox';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { requiresApproval, getApprovalRegistry, auditAutoRejected, type ApprovalResult } from '../task-sandbox/approval-gate';
import { bringsExternalContent } from '../../config/tool-policy';
import { CHAT_TOOL_APPROVAL } from '../../config/chat-approval';
import {
    batchTaintJudge, notePostTaintResultUrls, noteSearchResultUrls, taintApplies, type SearchResultBasis, type TaintedQueryBudget, type TaintedQueryRule,
} from '../chat-service/chat-taint-rules';
import { getChatApprovalDeniedResult } from '../../prompts/chat-approval';
import { floorDeniedUnderPolicy } from '../task-sandbox/approval-floor';
import { runWithCostSession } from '../../utils/cost-attribution-context';
import { runTool } from './task-steps';
import { prefetchReadOnlyCalls } from '../tool-parallel';
import type { SubagentTrace } from './subagent-trace';
import { AgentTaskParked } from './types';
import { findDanglingToolCalls } from './turn-reentry';
import { tokensOfCutAttempt } from './turn-context';
import { isRejectedCall } from './turn-call-guards';
import { createLogger } from '../../utils/logger';
import { detectLanguage, LANGUAGE_DISPLAY_NAMES } from '../../chat/language-policy';
import { buildSubagentDelegationRules, SUBAGENT_FINAL_TURN_NOTICE, partialSubagentResult, getSubagentToolNotExposedNotice, getSubagentApprovalRequiredNotice } from '../../prompts/subagent-system';
import { getApprovalRejectedNotice } from '../../prompts/agent-task-approval';
import { getMalformedToolArgsResult } from '../../prompts/agent-task-turn-loop';
import { prepareToolArgs } from './tool-args';
import { exitReasonForError, type SubagentExitReason } from '../../config/agent-task-delegation';

const logger = createLogger('AgentTaskSubagent');

/** qwen 이 도구 없는 최종 턴에 raw <tool_call> XML 을 텍스트로 뱉는 결함 정리 —
 *  XML 만 남으면 빈 문자열이 되어 호출부의 명시적 실패 문구로 대체된다. */
function stripRawToolCallXml(text: string): string {
    return text.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '').trim();
}

/**
 * 채팅 서브의 오염 문맥(W3 S3 taint) — 부모에게서 물려받은 값과, 서브가 외부 결과를 받았을 때 부모에 알리는 콜백,
 * 그리고 페이지 읽기 완화(chat-taint-rules)의 근거. 판정은 부모 채팅 루프와 같은 함수(taintApplies)다.
 */
export interface SubagentChatTaint {
    inherited: boolean;
    onExternalOutput?: () => void;
    /** 부모 턴의 사용자 원문 — "사용자가 적은 주소" 완화의 근거. 부모 모델이 쓴 과제 글(subgoal)은 근거가 아니다. 없으면 이 완화 없음. */
    said?: string;
    /** 부모가 오염 전에 모은 검색 결과 주소(exactUrlKey) — 서브는 이 사본에서 시작해 자신의 오염 전 검색 결과를 더한다. */
    searchResultUrls?: ReadonlySet<string>;
    /**
     * 부모가 모은 오염 뒤 검색 결과 주소(근거가 되는 것만 — exactUrlKey) — 서브는 이 사본에서 시작해, 자신이 오염된 뒤 검색어 규칙을 통과시킨 검색의
     * 결과를 더한다(서브에는 승인 창이 없어 사용자가 승인한 검색은 없다). 이 근거로만 묻지 않는 읽기 수는 taintedQueries 로 부모와 함께 센다.
     */
    postTaintResultUrls?: ReadonlySet<string>;
    /** 이 답변의 오염 뒤 검색 수·읽기 수 — 부모와 모든 서브가 같은 객체를 센다(chat-taint-rules 의 횟수 상한). 없으면 이 서브만 센다. */
    taintedQueries?: TaintedQueryBudget;
}

/** 한 배치의 도구 호출 — taint 판정(batchTaintJudge)은 이 객체를 열쇠로 쓴다. */
interface CallItem { id: string | undefined; name: string; args: Record<string, unknown>; tc: ToolCall }

interface SubagentParams {
    client: LLMClient;
    /** 전문가 페르소나 system prompt (keyword-router 가 고른 산업 agent). */
    personaPrompt: string;
    subgoal: string;
    /** 안전 도구 서브셋 — 부모의 호스트 화이트리스트(extraTools). delegate 류는 호출부가 제외. */
    tools: ToolDefinition[];
    userCtx: UserContext;
    /** 승인 레지스트리 키(에이전트 작업 taskId). 채팅 경로는 대기를 만들지 않아(skipApprovalGate) 감사 식별용일 뿐. */
    taskId: string;
    /** 승인 정책·대기 상한. skipApprovalGate — 채팅 경로만 true: 승인 창이 없어 **대기만** 생략한다. 권한 판정은 그대로 —
     *  approvalPolicy(부모 채팅의 실효 정책)와 실제 인자로 승인이 필요하면 기다리지 않고 거절한다(#1469). */
    sandboxCfg: Pick<TaskSandboxConfig, 'approvalPolicy' | 'approvalTimeoutMs' | 'deviceGatesShell'> & { skipApprovalGate?: boolean };
    signal?: AbortSignal;
    /** 서브 LLM 호출 토큰을 부모 누적에 합산. */
    onTokens?: (n: number, metrics?: UsageMetrics) => void;
    /** 부모 작업의 남은 토큰 예산 — 0 이하가 되면 다음 턴으로 가지 않는다(형제 서브의 사용분도 onTokens 로 반영된 값). */
    remainingTokens?: () => number;
    /** 승인 대기 시간을 부모 pausedMs 에 합산(4-1 pause-aware 일관). */
    onPausedMs?: (ms: number) => void;
    /** 활동 기록(109) — 에이전트 작업 경로만 넘긴다. 채팅 경로는 작업 행이 없어 무기록. */
    trace?: SubagentTrace;
    /**
     * 승인 주차(173) — 에이전트 작업의 delegate 경로만 넘긴다. 승인 대기가 유예를 넘기면 대화를 save 로 남기고
     * AgentTaskParked 를 던져 부모가 delegate 호출 지점에서 주차된다. restored 가 있으면 그 대화에서 이어간다.
     */
    park?: { restored?: SubagentResumeState; save: (state: SubagentResumeState) => Promise<void> };
    /** 승인이 대기에 들어감 — delegate 경로만 넘긴다(부모 작업 paused + 알림, 부모 턴의 승인과 같은 발행). args 는 승인 행의 인자. */
    onApprovalPending?: (toolName: string, args?: Record<string, unknown>) => void;
    /** 그 대기가 유예 안에 결정(승인·거절)됨 — 부모 작업을 running 으로 되돌린다. 주차되면 부르지 않는다. */
    onApprovalDecided?: () => void;
    /** 종료 사유 — 결과 문자열을 돌려주기 직전에 한 번 부른다. 주차(AgentTaskParked)는 종료가 아니라 부르지 않는다. */
    onExit?: (reason: SubagentExitReason) => void;
    /** 도구 호출 하나가 끝날 때마다(실행·거절 모두) — 핸드오프 봉투의 증거 수집용(handoff-envelope). 결과 본문은 성공한 호출만 넘긴다. */
    onToolOutcome?: (toolName: string, outcome: 'ok' | 'error' | 'denied', resultText?: string) => void;
    /** 최종 답 검사 — 교정 요청문을 돌려주면 그 문장을 대화에 싣고 도구 없이 한 번만 더 부른다. null 이면 그대로 끝낸다. */
    finalCheck?: (text: string) => string | null;
    /** 채팅 경로만 — 오염 문맥(#1469). 있으면 부모 채팅 루프와 같은 taint 규칙(TAINT_ENABLED·예외 도구·requiresApproval)으로 판정한다. */
    chatTaint?: SubagentChatTaint;
}

/** 주차된 서브에이전트의 재개 지점 — 결과 없는 tool_call 로 끝나는 대화 + 그 턴·누적 토큰. */
export interface SubagentResumeState {
    conversation: ChatMessage[];
    turn: number;
    tokens: number;
}

/**
 * depth=1 미니 tool-loop 실행 — 최종 텍스트 반환. 실패는 문자열로 흡수(부모 luoop 를 죽이지 않음).
 */
export async function runSubagent(p: SubagentParams): Promise<string> {
    const maxTurns = AGENT_TASK_LIMITS.SUBAGENT_MAX_TURNS;
    const mcp = getToolRuntime();
    const restored = p.park?.restored;
    let tokens = restored?.tokens ?? 0;

    // role-client.ts 의 부모 턴과 같은 이유 — 기본 LLM_TIMEOUT(120s)은 채팅용이라,
    // 서브의 마지막 턴(도구 없이 장문 최종 답변)이 넘기면 "Request timed out" 으로 죽는다.
    // 실제 한계는 p.signal(상위 잔여 예산)이 governor 다.
    // maxRetries 0: 타임아웃을 SDK 가 맹목 재시도하면 같은 조건에서 또 실패하면서
    // 모델 슬롯만 3배로 점유해 동시 실행 중인 다른 서브까지 함께 느려진다
    // (external-throttle.ts 가 외부 provider 에 같은 이유로 0 을 쓴다).
    // 외부 role 클라이언트가 이미 더 긴 timeout 을 들고 있으면 그쪽을 존중한다.
    const client = p.client.derive({
        timeout: Math.max(p.client.requestTimeout, AGENT_TASK_LIMITS.SCHEDULE_TOTAL_TIMEOUT_MS),
        maxRetries: 0,
    });

    const conversation: ChatMessage[] = restored ? [...restored.conversation] : [
        {
            role: 'system',
            content: p.personaPrompt + '\n\n' + buildSubagentDelegationRules(maxTurns, p.tools.map((t) => t.function.name), LANGUAGE_DISPLAY_NAMES[detectLanguage(p.subgoal).language]),
        },
        { role: 'user', content: p.subgoal },
    ];
    // 재개: 저장된 턴은 LLM 을 다시 부르지 않고 결과 없는 호출만 이어서 실행한다(이미 끝난 호출은 대화에 결과가 있다).
    let resumeCalls: ToolCall[] | null = restored ? (findDanglingToolCalls(conversation)?.calls ?? null) : null;
    /** 쓴 토큰 — 이 위임의 누적과 부모의 누적에 함께 넣는다. */
    const spend = (used: number, metrics?: UsageMetrics): void => {
        tokens += used;
        p.onTokens?.(used, metrics);
    };
    /** 위임당 고정 상한 + 부모 잔여 — 종전엔 서브가 부모의 남은 예산과 무관하게 고정 상한까지 썼다. */
    const overBudget = (): boolean => tokens > AGENT_TASK_LIMITS.SUBAGENT_MAX_TOKENS || (p.remainingTokens !== undefined && p.remainingTokens() <= 0);
    /** 상한을 넘겨 끝낸다 — 받은 데까지를 부분 결과로 돌려준다. */
    const stopAtBudget = (content: string): string => {
        logger.warn(`[Subagent] 토큰 상한 초과 — 조기 종료 (${tokens})`);
        p.trace?.record('final', `[토큰 상한 ${tokens}] ${content || '(부분 결과 없음)'}`);
        p.onExit?.('tokens');
        return partialSubagentResult('tokens', content);
    };
    /** 승인 대기가 유예를 넘김 → 대화를 남기고 부모 주차. 저장 실패는 주차를 막지 않는다(재개 때 처음부터). */
    const parkHere = async (turn: number, toolName: string): Promise<never> => {
        p.trace?.record('parked', toolName); // 저장 전에 남긴다 — 체크포인트의 다음 순번에 포함
        await p.park!.save({ conversation, turn, tokens })
            .catch((e) => logger.warn(`[Subagent] 주차 대화 저장 실패 — 재개 때 처음부터 다시: ${e instanceof Error ? e.message : e}`));
        throw new AgentTaskParked();
    };

    if (restored) p.trace?.record('resumed', '');

    const exposed = new Set(p.tools.map((t) => t.function.name));
    // 오염 문맥(채팅 경로만) — 물려받은 taint 에서 시작해 외부 결과를 받으면 켠다(되돌리지 않는다). 판정은 부모 채팅 루프와 같은 함수다
    // (chat-taint-rules.taintApplies — 예외 도구, 부모 턴 사용자가 적은 주소·검색 결과 주소 그대로 읽기). 결과 주소 근거는 서브마다
    // 따로 둔다(spawn_agents 의 형제 서브가 같은 chatTaint 를 받는다) — 부모의 사본(오염 전·오염 뒤 따로)에서 시작해 이 서브의 검색 결과를 더한다:
    // 오염되지 않은 배치의 검색은 오염 전 근거, 오염된 배치의 검색은 검색어 규칙을 통과했을 때만 오염 뒤 근거(judge.resultBasis — 부모와 같은 함수).
    // 오염 뒤 검색어 규칙도 같은 판정기다 — 배치마다 runCalls 가 판정기를 새로 만든다(배치 시작 문맥, 검색 수·읽기 수는 부모와 같은 객체).
    let tainted = p.chatTaint?.inherited ?? false;
    const taintCtx = {
        said: p.chatTaint?.said ?? '',
        searchResultUrls: new Set(p.chatTaint?.searchResultUrls ?? []),
        postTaintResultUrls: new Set(p.chatTaint?.postTaintResultUrls ?? []),
    };
    const queryBudget: TaintedQueryBudget = p.chatTaint?.taintedQueries ?? { used: 0 };
    let judge: {
        applies: (c: CallItem) => boolean;
        queryRule: (c: CallItem) => TaintedQueryRule | undefined;
        resultBasis: (c: CallItem, approvedByUser: boolean) => SearchResultBasis | null;
    } = {
        applies: (c) => taintApplies(c.name, c.args, taintCtx), queryRule: () => undefined, resultBasis: () => null,
    };
    const taintedFor = (c: CallItem): boolean => !!p.chatTaint && CHAT_TOOL_APPROVAL.TAINT_ENABLED && tainted && judge.applies(c);
    const noteResult = (name: string, args: Record<string, unknown>): void => {
        if (!p.chatTaint || !bringsExternalContent(name, args)) return;
        tainted = true;
        p.chatTaint.onExternalOutput?.();
    };
    const approvalOpts = (c: CallItem) => ({ deviceGatesShell: p.sandboxCfg.deviceGatesShell, taintedContext: taintedFor(c) });
    /**
     * 실행 전 권한 거절 — 거절이면 모델에 줄 결과, 아니면 null. 두 실행 경로(선실행·순차)가 실행 직전에 똑같이 부른다.
     * 노출 목록 밖 이름은 늘 거절. 채팅 서브(skipApprovalGate)는 승인이 필요하면 대기 없이 거절하고 기존 무인 거절 감사를 남긴다.
     * 오염 뒤 검색어 규칙에 걸린 검색은 부모 채팅과 같은 검색어 문구(고칠 곳·더 검색하지 말 것)를 준다.
     */
    const childRejection = (c: CallItem): string | null => {
        const { name, args } = c;
        if (!exposed.has(name)) {
            logger.warn(`[Subagent] 받지 않은 도구 호출 거절: ${name}`);
            return getSubagentToolNotExposedNotice(name);
        }
        if (!p.sandboxCfg.skipApprovalGate || !requiresApproval(p.sandboxCfg.approvalPolicy, name, args, approvalOpts(c))) return null;
        const input = { taskId: p.taskId, userId: String(p.userCtx.userId), toolName: name, args };
        const floor = floorDeniedUnderPolicy(p.sandboxCfg.approvalPolicy, name, args);
        auditAutoRejected(input, floor ? 'policy_floor' : 'unattended', floor);
        const queryRule = judge.queryRule(c);
        if (floor) return getApprovalRejectedNotice(name, 'policy_floor');
        return queryRule ? getChatApprovalDeniedResult(name, 'unattended', detectLanguage(p.subgoal).language, queryRule) : getSubagentApprovalRequiredNotice(name);
    };

    try {
        for (let turn = restored?.turn ?? 0; turn < maxTurns; turn++) {
            if (p.signal?.aborted) { p.onExit?.('error'); return 'Error: 상위 작업이 중단되었습니다.'; }
            const toolCalls = resumeCalls ?? await llmTurn(turn);
            resumeCalls = null;
            if (typeof toolCalls === 'string') return toolCalls;
            await runCalls(toolCalls, turn);
        }
        // 턴 소진 — 마지막 assistant 내용 반환.
        const last = [...conversation].reverse().find((m) => m.role === 'assistant');
        const exhausted = stripRawToolCallXml((last?.content as string) || '') || '(서브에이전트가 턴 상한에 도달했습니다)';
        p.trace?.record('final', `[턴 상한 도달] ${exhausted}`);
        p.onExit?.('turns');
        return partialSubagentResult('turns', exhausted);
    } catch (e) {
        if (e instanceof AgentTaskParked) throw e; // 주차는 실패가 아니다 — 부모가 받아 주차한다
        const msg = e instanceof Error ? e.message : String(e);
        p.trace?.record('error', msg);
        logger.warn(`[Subagent] 실행 실패: ${msg}`);
        p.onExit?.(exitReasonForError(msg));
        return `Error: 서브에이전트 실행 실패 — ${msg}`;
    }

    /** LLM 1턴 — 도구 호출이 있으면 그 목록, 없으면(또는 상한) 최종 텍스트. */
    async function llmTurn(turn: number, correcting = false): Promise<ToolCall[] | string> {
        {
            // 마지막 턴엔 도구를 제거해 최종 답변을 강제(도구 호출로 끝나 결과가 없는 상황 방지).
            const lastTurn = turn === maxTurns - 1;
            // 마지막 턴 진입을 모델에게 명시 — 안내문·배경은 prompts/subagent-system.ts 참고.
            if (!correcting && lastTurn && turn > 0 && p.tools.length > 0) {
                conversation.push({ role: 'user', content: SUBAGENT_FINAL_TURN_NOTICE });
            }
            // 원장 귀속 — 부모 작업의 id 로 묶는다. 채팅 경로의 식별용 가짜 id(`__…__`)는 작업이 아니므로 싣지 않는다.
            const tools = correcting || lastTurn ? [] : p.tools;
            const callLlm = () => client.chat(conversation, undefined, undefined, {
                tools: tools.length === 0 ? undefined : tools,
                signal: p.signal,
                think: false,
                requestClass: 'fanout',
            });
            let cutAnswer: Parameters<typeof cutAttemptOf>[0];
            let result: Awaited<ReturnType<typeof callLlm>>;
            try {
                result = rejectCutAnswer(await (p.taskId.startsWith('__') ? callLlm() : runWithCostSession(p.taskId, callLlm)), (cut) => { cutAnswer = cut; });
            } catch (e) {
                // 받다가 끊긴 답의 사용량은 오지 않는다 — 부모 턴처럼 어림해 이 위임과 부모의 예산에 넣는다. 받은 것이 없으면 세지 않는다
                const cut = cutAttemptOf(cutAnswer ?? { content: receivedTextOf(e) }, 0);
                if (cut) spend(tokensOfCutAttempt(conversation, tools, cut));
                // 그것으로 상한을 넘겼으면 오류가 아니라 상한으로 끝낸다 — 오류로 끝난 위임은 재개나 재위임 때 처음부터 다시 돈다. 상위 작업이 멈춘 것이면 그대로 던진다
                if (cut && !p.signal?.aborted && overBudget()) return stopAtBudget(cutAnswer?.content ?? '');
                throw e;
            }
            spend((result.metrics?.prompt_tokens ?? 0) + (result.metrics?.completion_tokens ?? 0), result.metrics);
            if (overBudget()) return stopAtBudget(result.content || '');

            // 노출 목록 대조·승인 판정·기록·실행이 모두 같은 이름을 보게 별칭부터 실제 이름으로 바꾼다
            await canonicalizeToolNames(mcp, p.userCtx, (result.tool_calls ?? []).map((tc) => tc.function), p.signal);
            conversation.push({
                role: 'assistant',
                content: result.content,
                ...(result.tool_calls && { tool_calls: result.tool_calls }),
                ...(result.reasoning_details && { reasoning_details: result.reasoning_details }), // OpenRouter 추론 블록 — 다음 요청에 그대로(#1657)
            });
            if (correcting || !result.tool_calls || result.tool_calls.length === 0) {
                const finalText = stripRawToolCallXml(result.content || '');
                const correction = correcting ? null : p.finalCheck?.(finalText);
                if (correction) {
                    conversation.push({ role: 'user', content: correction });
                    return llmTurn(turn, true);
                }
                p.trace?.record('final', finalText || '(빈 응답)');
                p.onExit?.('completed');
                return finalText || '(서브에이전트가 빈 응답을 반환했습니다)';
            }
            for (const tc of result.tool_calls) {
                // 활동 기록에는 민감 키를 가린 인자를 남긴다(부모 경로의 스텝 기록과 같은 기준).
                p.trace?.record('tool_call', JSON.stringify(prepareToolArgs(tc.function.arguments ?? {})), tc.function.name);
            }
            return result.tool_calls;
        }
    }

    /** 도구 호출 실행 — 승인이 주차되면 그 호출 앞에서 대화를 남기고 던진다. */
    async function runCalls(calls: ToolCall[], turn: number): Promise<void> {
        {
            const items: CallItem[] = calls.map((tc) => ({ id: tc.id, name: tc.function.name, args: (tc.function.arguments ?? {}) as Record<string, unknown>, tc }));
            // 인자가 깨져 {} 로 강등된 호출 — 부모 턴처럼 실행하지 않고 모델에게 돌려준다. 받지 않은 도구는 종전대로 노출 거절이 먼저다.
            // 인자를 모르므로 승인을 묻지 않고, 오염 판정과 오염 뒤 검색 수에도 넣지 않는다.
            const broken = new Set(items.filter((c) => exposed.has(c.name) && isRejectedCall(c.tc)));
            // 검색 결과 주소는 이 배치의 시작 문맥으로 근거를 정한다 — 오염되지 않았으면 오염 전 근거, 오염돼 있었으면 검색어 규칙을 통과한 검색만 오염 뒤 근거
            // (한 번에 부른 호출은 배치 시작 문맥에서 정해졌다 — 부모 루프와 같다). 서브에는 승인 창이 없어 사용자가 승인한 검색은 없다(approvedByUser=false).
            // 오염 뒤 검색어 규칙도 이 배치의 시작 문맥으로 판정한다(chat-taint-rules.batchTaintJudge — 부모 루프와 같은 함수).
            const taintedAtStart = tainted;
            judge = batchTaintJudge(items.filter((c) => !broken.has(c)), { taintedAtStart: !!p.chatTaint && taintedAtStart, ctx: taintCtx, budget: queryBudget });
            const sourcesOf = (c: CallItem) => {
                const basis = p.chatTaint ? judge.resultBasis(c, false) : null;
                if (basis === 'pre') return (sources: Array<{ url: string; readPage?: boolean }>) => noteSearchResultUrls(taintCtx, sources);
                if (basis === 'post') return (sources: Array<{ url: string; readPage?: boolean }>) => notePostTaintResultUrls(taintCtx, sources);
                return undefined;
            };
            const prefetchDenied = new Set<string>();
            /** 선실행 중 승인이 거절된 호출 — 핸드오프 증거에서 거절로 센다(taint 판정은 종전과 같다). */
            const prefetchRejected = new Set<string>();
            /** 핸드오프 증거 — 실행한 호출은 결과로 성공·실패를 가르고, 실행 전에 막힌 호출은 거절로 센다. */
            const reportOutcome = (name: string, text: string, denied: boolean): void => {
                if (!p.onToolOutcome) return;
                if (denied) p.onToolOutcome(name, 'denied');
                else if (text.startsWith('Error')) p.onToolOutcome(name, 'error');
                else p.onToolOutcome(name, 'ok', text);
            };
            // 읽기 전용 도구 병렬 선실행 — 승인 필요 호출은 자동 승인 작업에서만(부모 루프와 같은 규칙).
            const prefetched = await prefetchReadOnlyCalls(
                items,
                // 받은 도구만, 채팅 서브는 승인이 필요 없는 호출만 선실행한다(나머지는 아래 순차 경로가 거절한다).
                (c) => exposed.has(c.name) && !broken.has(c) && (!requiresApproval(p.sandboxCfg.approvalPolicy, c.name, c.args, approvalOpts(c))
                    || (!p.sandboxCfg.skipApprovalGate && getApprovalRegistry().autoApproves(p.taskId, c.name, c.args))),
                async (c) => {
                    const { name, args, tc } = c;
                    const denied = childRejection(c);
                    if (denied !== null) { prefetchDenied.add(tc.id ?? ''); return denied; }
                    if (!p.sandboxCfg.skipApprovalGate && requiresApproval(p.sandboxCfg.approvalPolicy, name, args, { deviceGatesShell: p.sandboxCfg.deviceGatesShell })) {
                        const r = await getApprovalRegistry().request(
                            { taskId: p.taskId, userId: String(p.userCtx.userId), toolName: name, args },
                            { timeoutMs: p.sandboxCfg.approvalTimeoutMs, signal: p.signal, policy: p.sandboxCfg.approvalPolicy },
                        );
                        p.onPausedMs?.(r.waitedMs);
                        if (r.decision !== 'approved') { prefetchRejected.add(tc.id ?? ''); return getApprovalRejectedNotice(name, r.reason, r.text); }
                    }
                    return runTool(mcp, name, args, p.userCtx, undefined, p.signal, undefined, sourcesOf(c));
                },
                { path: 'subagent', ...(p.signal ? { signal: p.signal } : {}) },
            );
            for (const c of items) {
                const { name, args, tc } = c;
                if (broken.has(c)) {
                    const text = getMalformedToolArgsResult(name);
                    reportOutcome(name, text, false);
                    p.trace?.record('tool_result', text, name);
                    conversation.push({ role: 'tool', content: text, tool_name: name, tool_call_id: tc.id });
                    continue;
                }
                const pre = tc.id !== undefined ? prefetched.get(tc.id) : undefined;
                if (pre !== undefined) {
                    // 선실행 결과는 원래 순서대로 소비하면서 taint 를 켠다 — 같은 응답의 뒤 호출(쓰기 등)이 그 결과 뒤에 판정되게.
                    if (!prefetchDenied.has(tc.id ?? '')) noteResult(name, args);
                    reportOutcome(name, pre, prefetchDenied.has(tc.id ?? '') || prefetchRejected.has(tc.id ?? ''));
                    p.trace?.record('tool_result', pre, name);
                    conversation.push({ role: 'tool', content: pre, tool_name: name, tool_call_id: tc.id });
                    continue;
                }
                const denied = childRejection(c);
                if (denied !== null) {
                    reportOutcome(name, denied, true);
                    p.trace?.record('tool_result', denied, name);
                    conversation.push({ role: 'tool', content: denied, tool_name: name, tool_call_id: tc.id });
                    continue;
                }
                // 부모와 동일한 승인 게이트 — 정책 우회 없음(자동승인 task 면 즉시 approved).
                let approved = true;
                let rejected: { reason?: string; text?: string } = {};
                let destination: ApprovedDestination | null = null;
                if (!p.sandboxCfg.skipApprovalGate && requiresApproval(p.sandboxCfg.approvalPolicy, name, args, { deviceGatesShell: p.sandboxCfg.deviceGatesShell })) {
                    const server = await callServerOf(mcp, String(p.userCtx.userId), name, args); // 묻기 전에 정한 서버로만 부른다
                    if (!isServerRefusal(server)) destination = approvedDestinationOf(mcp, name, args, server);
                    let pended = false;
                    const r: ApprovalResult = isServerRefusal(server) ? { decision: 'rejected', ...server, waitedMs: 0 } : await getApprovalRegistry().request(
                        { taskId: p.taskId, userId: String(p.userCtx.userId), toolName: name, args, server: approvalServerOf(mcp, name, args, server) },
                        {
                            timeoutMs: p.sandboxCfg.approvalTimeoutMs, signal: p.signal, parkable: !!p.park, policy: p.sandboxCfg.approvalPolicy,
                            // 대기 진입 — 활동 기록에 awaiting(유예 구간도 "승인 대기"로 보이게) + 부모 paused·알림.
                            ...(p.onApprovalPending || p.trace ? { onPending: (pa) => {
                                pended = true;
                                p.trace?.record('awaiting', JSON.stringify(prepareToolArgs(args)), name);
                                p.onApprovalPending?.(pa.toolName, pa.args);
                            } } : {}),
                        },
                    );
                    p.onPausedMs?.(r.waitedMs);
                    if (r.reason === 'parked' && p.park) await parkHere(turn, name);
                    if (pended) { p.trace?.record('resumed', ''); p.onApprovalDecided?.(); }
                    approved = r.decision === 'approved';
                    rejected = r;
                }
                const toolResult = approved
                    ? await runTool(mcp, name, args, p.userCtx, undefined, p.signal, undefined, sourcesOf(c), undefined, destination)
                    : getApprovalRejectedNotice(name, rejected.reason, rejected.text);
                if (approved) noteResult(name, args);
                reportOutcome(name, toolResult, !approved);
                p.trace?.record('tool_result', toolResult, name);
                conversation.push({ role: 'tool', content: toolResult, tool_name: name, tool_call_id: tc.id });
            }
        }
    }
}
