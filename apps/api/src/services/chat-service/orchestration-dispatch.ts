import { historyEvent } from '../../utils/harness-history';
import { getRequestId } from '../../utils/request-context';
/**
 * ============================================================
 * 오케스트레이션 자동 배정 (Stage 1) — 모델이 도구로 직접 배정
 * ============================================================
 *
 * 채팅 도구 루프에 두 도구를 의도 프리필터 게이트로 노출한다:
 *  - add-on 이 기여한 도구(예: 인라인 다각 관점 토론) — turn-integrations 의 orchestrationTool
 *  - delegate_agent_task: 장시간·파일 산출 작업을 백그라운드 에이전트 작업으로 위임
 *
 * 설계 원칙 (오케스트레이션은 앱 자체 구현 유지 — 게이트웨이는 모델 호출만 담당):
 *  - 별도 라우터 LLM 없음 — 메인 모델의 tool_choice:auto 가 같은 턴에 결정.
 *  - 상시 노출 금지 — 도구별 의도 프리필터 매칭 시에만 노출(도구폭주 방지).
 *  - 비용 가드 — 기여 도구는 자체 캡(전문가·시간), 위임 작업은 기존 승인 정책(HITL)·큐·goal judge 를 그대로 탄다.
 *  - 실행 주체는 앱 — LiteLLM 게이트웨이는 모델 호출만 담당(이중 라우팅 없음).
 *
 * @module services/chat-service/orchestration-dispatch
 */
import { randomUUID } from 'crypto';
import { getActiveChatTurnIntegrations, getChatTurnIntegrations, type ContributedOrchestrationTool } from './turn-integrations';
import { integrationGate } from '../addon/integration-gate';
import { integrationGateRefusal } from '../addon/integration-gate-refusal';
import type { ToolDefinition } from '../../llm/types';
import type { UserContext } from '../../tool-contract/types';
import { getUnifiedDatabase } from '../../data/models/unified-database';
import { AgentTaskService } from '../AgentTaskService';
import { dispatchAgentTask } from '../agent-task/task-queue';
import { claimDelegatedTaskDurable, releaseDelegatedTask } from '../agent-task/create-idempotency';
import { resolveDefaultMaxTurns } from '../agent-task/task-inputs';
import { withOrgApprovalFloor } from '../agent-task/org-approval-floor';
import { DELEGATE_AGENT_TASK_TOOL_NAME } from './confirmed-delegation';
import { getTaskSandboxConfig, type TaskSandboxApprovalPolicy } from '../../config/task-sandbox';
import { strictestApprovalPolicy } from '../org/effective-policy';
import type { ChatTurnAttachments } from '../chat-service-types';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { createLogger } from '../../utils/logger';
import { isAdminRole } from '../../data/user-manager';
import { DELEGATE_GUIDE_CLAUSE, orchestrationGuide, type ChatDirectiveLocale } from '../../prompts/chat-turn-directives';
import { DELEGATE_AGENT_TASK_DESCRIPTION, DELEGATE_TURN_CONTEXT_NOTE } from '../../prompts/chat-delegate-task';
import { resolveDelegateAttachments, delegateAttachmentsResult, delegateAttachmentSourceLabel } from './delegate-attachments';
import { collectDelegateTurnContext } from './delegate-turn-context';

const logger = createLogger('OrchestrationDispatch');

export { DELEGATE_AGENT_TASK_TOOL_NAME };

/** add-on 이 기여한 오케스트레이션 도구 (예: 인라인 토론) — turn-integrations 의 orchestrationTool. 노출·의도·가이드용이라 꺼진 add-on 은 뺀다(상태 캐시) */
export function contributedOrchestrationTools(): ContributedOrchestrationTool[] {
    return getActiveChatTurnIntegrations().flatMap((i) => (i.orchestrationTool ? [i.orchestrationTool] : []));
}

/** 실행 경로 분류 — 꺼진 add-on 의 도구 호출도 runOrchestrationTool 로 보내 명시적 거절 문구를 받게 전체 목록에서 찾는다 */
export function isOrchestrationTool(name: string): boolean {
    return name === DELEGATE_AGENT_TASK_TOOL_NAME
        || getChatTurnIntegrations().some((i) => i.orchestrationTool?.name === name);
}

/**
 * 시스템 프롬프트에 주입하는 배정 가이드 — 해당 의도 프리필터 매칭 턴에만 주입된다.
 * 도구별 설명 절은 기여 도구(등록 순서) → 위임 도구 순으로 잇는다.
 * includeDelegate=false(위임 도구가 이 턴에 노출되지 않음 — 예: 아티팩트 의도 턴)면 위임 절을 빼고,
 * 남는 절이 없으면 '' 를 돌려준다(없는 도구를 권하지 않는다).
 * locale 은 지시문 언어(`chatDirectiveLocale`) — 문구와 절을 같은 언어로 고른다. 기본은 한국어.
 */
export function buildOrchestrationPromptGuide(opts: { includeDelegate?: boolean; locale?: ChatDirectiveLocale } = {}): string {
    const locale = opts.locale ?? 'ko';
    const clauses = [
        ...contributedOrchestrationTools().map((t) => t.promptGuideClause[locale]),
        ...(opts.includeDelegate !== false ? [DELEGATE_GUIDE_CLAUSE[locale]] : []),
    ];
    if (clauses.length === 0) return '';
    return orchestrationGuide(locale, clauses);
}

export function buildDelegateAgentTaskTool(): ToolDefinition {
    return {
        type: 'function',
        function: {
            name: DELEGATE_AGENT_TASK_TOOL_NAME,
            description: DELEGATE_AGENT_TASK_DESCRIPTION,
            parameters: {
                type: 'object',
                properties: {
                    goal: { type: 'string', description: '작업 목표 — 산출물과 완료 조건을 구체적으로 기술' },
                    max_turns: { type: 'number', description: `최대 턴 수 (선택, 기본 ${AGENT_TASK_LIMITS.DEFAULT_MAX_TURNS})` },
                },
                required: ['goal'],
            },
        },
    };
}

/** 사용자가 작성창에서 고른 승인 모드. typedGoal — 작업 목표가 사용자가 친 글 그대로인가(confirmed-delegation.isTypedGoal) */
export interface DelegateApproval {
    chosen: TaskSandboxApprovalPolicy;
    typedGoal: boolean;
}

/**
 * 이 위임이 요청하는 승인 정책 — 목표가 사용자가 친 글 그대로일 때만 고른 값을 그대로 쓴다.
 * 모델이 목표를 썼으면(서버가 확정한 위임이어도) 앞에서 읽은 외부 글이 목표를 빚었을 수 있어, 서버 기본값보다 엄격할 때만 쓴다.
 */
const requestedApproval = (approval: DelegateApproval | undefined): TaskSandboxApprovalPolicy | undefined =>
    approval && !approval.typedGoal ? strictestApprovalPolicy(approval.chosen, getTaskSandboxConfig().approvalPolicy) : approval?.chosen;

/** 로그에 남길 승인 정책과 그 출처 — 고른 값이 쓰이지 않았으면 그 값도 적는다 */
function approvalLogLabel(approval: DelegateApproval | undefined, applied: TaskSandboxApprovalPolicy | undefined): string {
    const serverDefault = getTaskSandboxConfig().approvalPolicy;
    const policy = applied ?? serverDefault;
    const source = policy !== (requestedApproval(approval) ?? serverDefault) ? '조직 하한' : policy === approval?.chosen ? '클라이언트' : '서버 기본값';
    return `${policy}(${source}${approval && approval.chosen !== policy ? `, 고른 값 ${approval.chosen}` : ''})`;
}

/** delegate_agent_task 실행 — 작업 생성 + 백그라운드 디스패치(즉시 반환, HITL·큐는 기존 경로). */
async function runDelegateAgentTask(params: {
    args: Record<string, unknown>;
    userCtx: UserContext;
    /** 이번 턴 첨부 — 작업 입력(input_files·input_images)으로 넘겨 실행 때 uploads/ 에 쓰인다 */
    attachments?: ChatTurnAttachments;
    /** 채팅 요청 id(clientRequestId) — 같은 요청의 재전송만 같은 작업으로 묶는다(하네스 C1) */
    requestId?: string;
    /** 이 턴의 대화 id(요청 세션 — 접근 검사를 지난 것) — 이번 턴 첨부가 없을 때 이전 메시지 이미지를 찾는 범위, 연결된 자료를 찾는 대화 */
    sessionId?: string;
    userLanguage?: string;
    approval?: DelegateApproval;
}): Promise<string> {
    const goal = String(params.args.goal ?? '').trim();
    if (!goal) return 'Error: goal 이 필요합니다.';
    const userId = String(params.userCtx.userId ?? '');
    if (!userId || userId === 'guest') return 'Error: 로그인된 사용자만 에이전트 작업을 위임할 수 있습니다.';

    // 이번 턴 첨부가 있으면 그것, 없으면 같은 대화의 이전 사용자 메시지 이미지(소유자 확인) — 중복 판정 범위보다 먼저 정한다
    const picked = await resolveDelegateAttachments({ current: params.attachments, sessionId: params.sessionId, userId });
    const inputFiles = picked.attachments?.files?.length ? picked.attachments.files : undefined;
    const inputImages = picked.attachments?.images?.length ? picked.attachments.images : undefined;
    const rawTurns = Number(params.args.max_turns);
    // 인자가 없으면 첨부 기준 기본값 — 샌드박스에서 직접 파싱해야 하는 대형·미추출 문서는 턴 예산을 올린다
    const maxTurns = Number.isFinite(rawTurns) && rawTurns > 0
        ? Math.min(Math.floor(rawTurns), AGENT_TASK_LIMITS.MAX_TURNS_CEILING)
        : resolveDefaultMaxTurns(undefined, inputFiles);

    // 중복 판정 범위 — 첨부 내용 지문 + 요청 id. 같은 이름에 내용만 바뀐 첨부·새 요청은 새 작업이다(하네스 C1).
    const scope = { attachments: { files: inputFiles, images: inputImages }, requestId: params.requestId };
    let claimed = false;
    try {
        const taskId = randomUUID();
        const db = getUnifiedDatabase();
        const requestId = params.requestId ?? getRequestId();
        // 고른 승인 모드가 없으면 실행기 기본값. 어느 쪽이든 조직 승인 하한(129)을 건다(채팅 사용자 = 작업 소유자의 활성 조직)
        const approvalPolicy = await withOrgApprovalFloor(userId, requestedApproval(params.approval));
        // 도구 실행에 사용자 승인이 필요한 작업인가 — 위임 안내문(chat-delegated-answer)이 사용자가 할 일을 말하는 근거
        const needsApproval = (approvalPolicy ?? getTaskSandboxConfig().approvalPolicy) !== 'none';
        const duplicate = (id: string): string => {
            historyEvent('task_duplicate', { requestId, taskId: id });
            return JSON.stringify({ task_id: id, status: 'duplicate', needs_approval: needsApproval, note: '같은 목표의 작업을 방금 위임했습니다 — 새로 만들지 않고 기존 작업을 사용합니다.' });
        };
        // 모델이 한 턴에 같은 위임을 반복 호출해도 작업은 한 번만 만든다 — 메모리 + DB 키(재시작 뒤·다른 서버)
        const { priorTaskId, createKey } = await claimDelegatedTaskDurable({
            userId, goal, maxTurns, taskId, ...scope, findByKey: (u, k) => db.findAgentTaskByCreateKey(u, k),
        });
        if (priorTaskId) return duplicate(priorTaskId);
        claimed = true;
        // 대화에 연결된 자료 — 중복 판정 범위에는 넣지 않는다(찾은 근거는 부를 때마다 달라질 수 있어 같은 위임이 새 작업이 된다)
        const turnContext = await collectDelegateTurnContext({ userId, sessionId: params.sessionId, goal, userLanguage: params.userLanguage });
        const taskFiles = turnContext ? [...(inputFiles ?? []), turnContext] : inputFiles;
        const created = await db.createAgentTask({ id: taskId, userId, goal, maxTurns, inputFiles: taskFiles, inputImages, ...(createKey ? { idempotencyKey: createKey } : {}) });
        if (!created && createKey) {
            // 유니크 충돌 — 다른 서버가 같은 위임을 방금 만들었다. 그 작업을 돌려준다.
            const existing = await db.findAgentTaskByCreateKey(userId, createKey);
            if (existing) return duplicate(existing.id);
            throw new Error('작업을 저장하지 못했습니다');
        }
        historyEvent('task_delegated', { requestId, taskId });
        const service = new AgentTaskService();
        const outcome = await dispatchAgentTask({
            taskId,
            userId,
            persist: { approvalPolicy, thinkingLevel: undefined }, // 위임은 추론 수준을 받지 않는다('off')
            run: () => service.execute({
                taskId,
                goal,
                userId,
                userRole: (isAdminRole(params.userCtx.role) ? 'admin' : 'user'),
                maxTurns,
                files: taskFiles,
                images: inputImages,
                approvalPolicy,
            }),
        });
        logger.info(`[delegate_agent_task] 작업 위임: ${taskId} (${outcome}) 첨부 파일 ${inputFiles?.length ?? 0}·이미지 ${inputImages?.length ?? 0} — 출처 ${delegateAttachmentSourceLabel(picked)}, 대화 자료 ${turnContext?.size ?? 0}바이트, 승인 ${approvalLogLabel(params.approval, approvalPolicy)}`);
        return JSON.stringify({
            task_id: taskId,
            status: outcome,
            needs_approval: needsApproval,
            note: '백그라운드 에이전트 작업으로 위임되었습니다. 위험 도구 사용 시 채팅/작업 페이지에 승인 요청이 표시됩니다. '
                + '진행 상황은 agent_task_get 도구 또는 "에이전트 작업" 페이지에서 확인할 수 있습니다.'
                + (turnContext?.content ? DELEGATE_TURN_CONTEXT_NOTE : ''),
            attachments: delegateAttachmentsResult(picked),
        });
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (claimed) releaseDelegatedTask(userId, goal, maxTurns, scope);
        logger.warn(`[delegate_agent_task] 실패: ${msg}`);
        return `Error: 작업 위임 실패 — ${msg}`;
    }
}

/** 오케스트레이션 도구 실행 진입점 — 실패는 문자열로 흡수(채팅 루프를 죽이지 않음). */
export async function runOrchestrationTool(params: {
    name: string;
    args: Record<string, unknown>;
    userCtx: UserContext;
    userLanguage?: string;
    signal?: AbortSignal;
    /** 이번 턴 첨부 — delegate_agent_task 만 쓴다 */
    attachments?: ChatTurnAttachments;
    /** 채팅 요청 id(clientRequestId) — delegate_agent_task 의 중복 판정 범위 */
    requestId?: string;
    /** 이 턴의 대화 id — delegate_agent_task 가 이번 턴 첨부가 없을 때 이전 메시지 이미지를, 그리고 대화에 연결된 자료를 찾는 범위 */
    sessionId?: string;
    /** delegate_agent_task 의 승인 모드 — 없으면 서버 기본값 */
    approval?: DelegateApproval;
}): Promise<string> {
    const owner = getChatTurnIntegrations().find((i) => i.orchestrationTool?.name === params.name);
    if (owner?.orchestrationTool) {
        // 기능 훅 게이트 — 의도 프리필터(순수 훅)로 노출됐어도 실행 시점에 add-on 이 꺼져 있거나 조직 허용 목록 밖이면 돌리지 않는다(설계 문서 8.4)
        const gate = await integrationGate(owner.id, params.userCtx.userId !== undefined ? String(params.userCtx.userId) : undefined);
        if (!gate.allowed) {
            logger.info(`기여 도구 '${params.name}' 실행 거절 — add-on '${owner.id}' ${gate.reason}${gate.detail ? `: ${gate.detail}` : ''}`);
            return `Error: ${integrationGateRefusal(owner.id, gate.reason)}`;
        }
        return owner.orchestrationTool.run({
            args: params.args,
            ...(params.userLanguage ? { userLanguage: params.userLanguage } : {}),
            ...(params.signal ? { signal: params.signal } : {}),
        });
    }
    if (params.name === DELEGATE_AGENT_TASK_TOOL_NAME) {
        return runDelegateAgentTask({
            args: params.args, userCtx: params.userCtx, attachments: params.attachments, requestId: params.requestId, sessionId: params.sessionId, userLanguage: params.userLanguage, approval: params.approval,
        });
    }
    return `Error: 알 수 없는 오케스트레이션 도구 — ${params.name}`;
}
