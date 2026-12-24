/**
 * External Provider 공개 타입 — deps / TTFT 계측 / 스트림 컨텍스트.
 *
 * external-provider 본체(600줄 CI 가드)에서 분리. 런타임 코드가 없으므로
 * external-tool-exec 등 하위 모듈이 순환 import 없이 참조할 수 있다.
 *
 * @module services/chat-service/external-provider-types
 */
import type { ToolDefinition } from '../../llm';
import type { Style } from '../../chat/style';
import type { UserContext } from '../../tool-contract/types';
import type { ProviderRouter } from '../../providers/provider-router';
import type { ToolRiskClass } from '../../config/tool-policy';
import type { ApprovalRejectReason } from '../task-sandbox/approval-gate';

export interface ExternalProviderDeps {
    /** Provider router — `getExternalKeysRepo()` 등 사용 */
    providerRouter?: ProviderRouter;
    /** 현재 사용자 컨텍스트 — MCP tool 실행 sandbox 에 사용 */
    currentUserContext: UserContext | null;
    /** MCP tool 호출 결과 inline 카드 콜백 (frontend 표시용) */
    mcpToolResultCallback?: (data: { toolName: string; resources: Array<{ uri: string; mimeType?: string; text?: string }>; sources?: import('../../tools/web-search/types').SearchSourceRef[]; /** 도구 호출 요약 — 채팅의 도구 카드(거절된 호출이면 denied·deniedReason) */ summary?: import('./tool-call-notice').ToolCallSummary; /** 이 호출로 불러와 쓰기 시작한 스킬 이름 — "스킬 활성화" 표시 */ activatedSkills?: string[] }) => void;
    /** MCP tool 호출 시작 콜백 (frontend "실행 중" 진행 표시용) */
    mcpToolStartCallback?: (data: { toolName: string }) => void;
    /** 채팅 도구 승인 대기 시작(W3 S3) — 사람의 승인 전엔 실행하지 않는다. args 는 비밀 값을 가린 사본 */
    chatApprovalPendingCallback?: (p: { approvalId: string; toolName: string; args: Record<string, unknown>; riskClass: ToolRiskClass; expiresAt: number; /** 외부 서버 도구면 그 서버의 표시 이름 */ serverName?: string; /** 카드가 "이 대화에서 이 서버 계속 허용" 을 보일 수 있는가 */ canAllowServer?: boolean }) => void;
    /** 채팅 도구 승인 결정(W3 S3) — 승인·거절·만료·중단 모두 */
    chatApprovalDecidedCallback?: (p: { approvalId: string; decision: 'approved' | 'rejected'; reason?: ApprovalRejectReason }) => void;
    /** Provider usage 누적 — ChatService.lastProviderUsage setter */
    onUsage?: (usage: import('../../llm').UsageMetrics) => void;
    /** 시스템 이벤트 콜백 — provider 폴백 고지 등 메타 알림 (WS 'system_event') */
    onSystemEvent?: (event: { type: string; message: string; metadata?: Record<string, unknown> }) => void;
    /** Allowed tools (agent 매칭 후) */
    allowedTools: ToolDefinition[];
    /** 활성 스킬이 required 로 바인딩한 도구 이름 — 도구 플랜의 distractor 억제 면제용 */
    skillRequiredToolNames?: readonly string[];
}

/**
 * TTFT 분해 계측 (2026-08-02).
 *
 * 종전 `[ChatMetrics] ttfb` 하나에 전처리·모델 prefill·도구 실행이 전부 뭉쳐 있어
 * "왜 느린지"를 가릴 수 없었다(실측 p50 4.2초인데 원인 미상). 절대 시각을 담아
 * 호출부가 구간을 계산하도록 한다 — external-provider 는 상위 시작 시각을 모르므로.
 */
export interface ChatTimings {
    /** external-provider 진입 시각 — 폴백 시도는 첫 시도의 시각을 이어받는다(사용자는 그때부터 기다렸다) */
    enteredAt: number;
    /** 첫 LLM 호출 직전 시각 (이 앞은 프롬프트 조립·도구 계획) */
    firstLlmCallAt: number;
    /** 첫 응답 청크(content 또는 thinking) 도착 시각 — 모델 큐잉+prefill 종료점 */
    firstChunkAt: number;
    /** 도구 실행 누적(ms) — 웹검색·토론 등 */
    toolMs: number;
    /** 도구 루프 턴 수 */
    turns: number;
}

export interface StreamFromExternalContext {
    /** 이 턴을 맡은 에이전트 — RSI 증거의 범위로만 쓴다(프롬프트에는 싣지 않는다) */
    agentId?: string;
    /** 승격된 지침(RSI) — 프롬프트에 실을 구획과, 증거에 남길 id */
    guidance?: { block: string; ids: readonly string[]; dropped?: readonly string[] };
    agentSystemMessage?: string;
    enhancedMessage?: string;
    resolvedLanguage?: string;
    /** Cross-conversation Memory 블록 (claude.ai Memory 동등). DYNAMIC BOUNDARY 뒤(세션별 영역)에 배치. */
    memoryBlock?: string;
    /** Custom Instructions 블록 (사용자 영구 지시). DYNAMIC BOUNDARY 뒤(세션별 영역)에 배치. */
    customInstructionsBlock?: string;
    /** Artifacts guide (디자인시스템·<artifact> 형식 지시). 가드/페르소나 뒤에 append. */
    artifactGuideBlock?: string;
    /** 응답 스타일 (concise/default/verbose). 정적 prefix 맨 앞에 style guard prepend. default 면 overhead 0. */
    style?: Style;
    /** 답변 형식 가드 (구조적 질문에 결론-우선·표·실행항목 분리). prose/concise 면 빈 문자열. */
    answerFormatBlock?: string;
    /** Tail 라우팅 Stage 2B — factual tail 판정 시 첫 턴 web_search tool_choice 강제. */
    tailWebGround?: boolean;
    /** P1 보고서 파이프라인 — 보고서 의도 턴에만 주입되는 reportdata 데이터 계약 가이드. */
    reportGuideBlock?: string;
    /** 오케스트레이션 배정 텔레메트리(Stage 2) — 스트림 종료 시 external-provider 가 채워
     *  되돌려준다(호출부가 셰도우 적재). 의도 미매칭 턴은 undefined 유지. */
    orchestrationTelemetry?: import('./orchestration-shadow-recorder').OrchestrationTelemetry;
    /** TTFT 분해 계측 — external-provider 가 채워 되돌려준다(호출부가 구간 계산·로깅). */
    timings?: ChatTimings;
    /** 멀티모달 오케스트레이터가 이번 턴에 만든 미디어 마크다운(성공분만) — 모델이 누락해도 결정적 첨부 */
    orchestratorMedia?: string[];
    /** 오케스트레이터 검색 작업의 출처(작업 1개 = 목록 1개, 턴 번호 기준 뒤) — 도구 출처와 같이 번호표에 넣고 턴에 한 번 발행한다 */
    orchestratorSources?: import('../../tools/web-search/types').SearchSourceRef[][];
    /** 오케스트레이터 출처를 이미 발행했는지 — 폴백 재시도가 같은 ctx 로 다시 돌 때 중복 발행 방지 */
    orchestratorSourcesEmitted?: boolean;
    /** 이번 턴에 오케스트레이터 작업 결과 블록이 주입됐는지 — 최종 본문의 내부 표식 정리 대상 턴 */
    orchestratorBlockInjected?: boolean;
    /** 출처 번호표 원문 — 오케스트레이터 블록을 붙이기 전 문자열. 있으면 enhancedMessage 대신 이것만 읽는다 */
    sourceContextText?: string;
    /** 이번 턴에 delegate_agent_task 로 위임한 백그라운드 작업 — 도구 배치가 채워 되돌려준다(REST 응답 agent_tasks). */
    delegatedTasks?: import('./delegated-task-record').DelegatedTaskRecord[];
    /** 실패한 시도의 요청 기록 — 폴백이 답하면 버리고, 요청이 실패로 끝날 때 external-fallback 이 부른다(요청당 1행) */
    recordFailure?: () => void;
    /** 모델 폴백의 도구 실행 기록(하네스 C2) — 폴백 시도가 앞 시도에서 실행한 부작용 호출을 다시 실행하지 않는다(fallback-tool-ledger). */
    toolLedger?: import('./fallback-tool-ledger').FallbackToolLedger;
    /** 외부 도구 판정 요약(하네스 P1) — 마지막 외부 시도의 필수 여부·판정·경로. 관측 기록이 읽는다(본문·인자·비밀 없음) */
    toolRoute?: () => { via?: 'gateway' | 'direct'; requirement: string; evidence: string; route: string; textOnly: boolean };
}
