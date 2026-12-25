/**
 * 채팅 턴 통합 확장점 — 통합형 add-on 이 채팅 파이프라인에 끼어드는 **유일한 계약** (2026-09-19).
 *
 * Base 파이프라인은 특정 통합 기능(지도·노트북 등)의 도구 이름·블록 형식·프롬프트 문구를 알지 않는다.
 * 단계마다 등록된 통합을 순회할 뿐이다: 의도 판정 → 도구 강제 포함 → 첫 턴 tool_choice 강제 →
 * 시스템 프롬프트 조각 → 도구 결과에서 결정적 첨부 블록 분리 → 최종 본문 후처리·첨부.
 * 통합은 addon-host 가 켜진 add-on 에서 모아 준다(`addon-host/chat-integrations.ts`). 통합이 0개면
 * 모든 단계가 빈 순회다.
 *
 * 훅은 순수 함수여야 한다(같은 입력 → 같은 출력) — 평가 하네스와 프롬프트 지문이 이 결과에 의존한다.
 * 기능 훅의 집합은 턴 시작에 적재한 add-on 상태 캐시로 거른다(`getActiveChatTurnIntegrations`) — 같은 상태면 같은 집합이다.
 *
 * @module services/chat-service/turn-integrations
 */
import { loadEnabledChatIntegrations } from '../../addon-host/chat-integrations';
import { getAddonDataModules } from '../../addon-host/addon-data';
import { integrationGate } from '../addon/integration-gate';
import { integrationGateRefusal } from '../addon/integration-gate-refusal';
import { isAddonEnabledSync } from '../addon/addon-state';
import { TURN_CONTEXT_TIMEOUT_MS } from '../../config/service-limits';
import { createLogger } from '../../utils/logger';

const turnContextLog = createLogger('TurnContext');

/** 요청에서 통합이 볼 수 있는 부분 — 필요한 필드만 좁혀 둔다. */
export interface TurnIntegrationRequest {
    message?: string;
    userLocation?: { lat: number; lng: number } | null;
    /** 클라이언트가 고정한 외부 컨텍스트 참조 — add-on id → 참조 (컴포저의 컨텍스트 선택기) */
    contextRefs?: Record<string, { id: string; title: string }>;
}

/** add-on 이 기여하는 오케스트레이션 도구 — 의도 프리필터에 걸린 턴에만 노출되고 같은 턴에 모델이 호출을 결정한다 */
export interface ContributedOrchestrationTool {
    name: string;
    detectIntent(message: string): boolean;
    buildTool(): import('../../llm/types').ToolDefinition;
    /**
     * 배정 가이드의 한 절 — 지시문 언어별(한국어 외 판정 언어는 en). 여러 도구의 절을 이어 한 문장으로 만든다.
     * ko 는 "<도구> 은 ~할 때", en 은 "Use …" 뒤에 이어지는 "<tool> to/when …" 꼴.
     */
    promptGuideClause: Readonly<Record<import('../../prompts/chat-turn-directives').ChatDirectiveLocale, string>>;
    /** 노출 로그 문구 */
    exposureLog: string;
    /** 실패는 'Error: …' 문자열로 돌려준다(채팅 루프를 죽이지 않는다) */
    run(params: { args: Record<string, unknown>; userLanguage?: string; signal?: AbortSignal }): Promise<string>;
}

/** add-on 이 에이전트 작업 스텝에 기여하는 도구 */
export interface ContributedAgentTaskTool {
    tool: { name: string; description: string; inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] } };
    run(args: Record<string, unknown>, ctx: { userId: string }): Promise<{ text: string; isError?: boolean }>;
    /** 승인을 묻기 전 검사(선택) — 실행해도 거절될 호출이면 그 사유를 돌려준다. 사유가 있으면 승인 카드를 띄우지 않고 오류 결과로 끝낸다. */
    precheck?(args: Record<string, unknown>, ctx: { userId: string }): Promise<string | null>;
}

/** 턴 전 컨텍스트 준비 입력 — 세션·사용자 문맥이 필요한 통합(문서 검색 등)이 쓴다 */
export interface TurnContextInput {
    /** 인증 사용자 — 게스트면 없다 */
    userId?: string;
    /** 기존 대화의 세션 — 새 대화의 첫 턴이면 없다 */
    sessionId?: string;
    message: string;
    userLang: string;
    /** 이 통합이 붙일 출처 번호의 시작 오프셋 — 앞서 붙은 출처(웹검색 등)가 N 개면 N+1 부터 쓴다 */
    sourceOffset: number;
    signal?: AbortSignal;
}

/** 턴 전 컨텍스트 기여 — 컨텍스트 블록은 이 턴에만 실리고(다음 턴 재주입 없음) 출처는 기존 출처 계약으로 간다 */
export interface TurnContextContribution {
    /** 사용자 메시지 쪽 컨텍스트 채널(첨부와 같은 채널)에 붙일 블록 */
    contextBlock?: string;
    /** 이 턴의 출처 — 번호(n)는 sourceOffset+1 부터 연속이어야 한다 */
    sources?: import('../../tools/web-search/types').SearchSourceRef[];
    /**
     * 시스템 프롬프트에 붙일 조각(이 턴에만) — custom instructions 뒤(동적 경계 뒤)에 붙는다.
     * 자료 근거(contextBlock)와 달리 사용자 메시지가 아니라 system 채널에 실리는 매 턴 고정 안내다.
     * 통합이 문구를 소유하고, Base 는 이름·형식을 모른 채 문자열만 이어 붙인다.
     */
    systemPromptPart?: string;
}

/** 도구를 고르는 턴 */
export interface ToolSelectionTurn {
    /** 이 사용자가 부를 수 있는 모든 도구 이름 — 이 턴에 싣지 않는 것까지 */
    toolNames: readonly string[];
    /** 산출물을 이 답변에 바로 쓰는 턴 — 로컬 모델은 상시 도구가 보이면 뜻 없이 부르고 그만큼 산출물이 늦는다 */
    artifact: boolean;
}

/** 사용자별 시스템 프롬프트 조각의 입력 — 일반 필드만 */
export interface UserPromptPartInput {
    /** 인증 사용자 */
    userId: string;
    /** 이 턴에 모델에게 실리는 도구 이름 — 부를 수 없는 것을 알려 주지 않게 통합이 스스로 거른다 */
    toolNames: readonly string[];
    /** 이 턴의 응답 언어 판정값(산출물 안내와 같은 값, 없으면 미지정) — 언어별 글을 고르는 데만 쓴다 */
    language?: string;
    /** 이 턴에 Base 산출물 안내(`<artifact>` 형식 가이드)가 실렸는가 — 산출물 작성에 딸린 안내는 이때만 싣는다(꺼진 사용자·보고서 턴 제외) */
    artifactGuide?: boolean;
    /** 이 요청을 가리키는 객체 — 같은 요청의 `plannerContextPart` 와 같은 객체다. 두 훅이 같은 조회를 한 번만 하게 하는 열쇠로만 쓴다(내용을 읽지 않는다) */
    turn?: object;
}

/** 계획 단계 문맥 조각의 입력 — 일반 필드만. 이 턴에 실리는 도구는 계획 뒤에 정해지므로 이름 대신 도구 선별과 같은 값(메시지·산출물 턴)을 준다 */
export interface PlannerContextPartInput {
    /** 인증 사용자 */
    userId: string;
    message: string;
    /** 산출물을 이 답변에 바로 쓰는 턴 — `ToolSelectionTurn.artifact` 와 같은 값 */
    artifact: boolean;
    /** 이 요청을 가리키는 객체(`UserPromptPartInput.turn` 과 같은 것) */
    turn?: object;
}

/** 에이전트 작업 도구 조립에서 통합이 더 실을 도구를 고르는 입력 — 일반 필드만 */
export interface AgentTaskToolIncludeInput {
    /** 작업 소유자 */
    userId: string;
    /** 이 작업이 실을 수 있는 카탈로그 도구 이름(내부 전용·승인 정책 바닥으로 뺀 것은 없다) — 통합은 이 안에서만 고른다 */
    toolNames: readonly string[];
}

export interface ChatTurnIntegration {
    /** add-on id */
    id: string;
    /**
     * 턴 전 비동기 컨텍스트 준비 — 순수 훅과 달리 세션·사용자 문맥을 받고 I/O 를 할 수 있다.
     * 실패는 통합 스스로 처리해 안내 블록으로 돌려주는 것이 원칙이며, 던지면 Base 가 그 통합만 건너뛴다.
     */
    prepareTurnContext?(input: TurnContextInput): Promise<TurnContextContribution | undefined>;
    /**
     * 이 대화에 연결된 자료가 어느 것인가(통합 안의 식별자) — 지금 이 사용자가 읽을 수 있을 때만. 연결이 없거나 권한을 잃었으면 undefined.
     * 맡긴 작업에 저장된 자료를 다시 돌 때 계속 써도 되는지 이 값으로 견준다 — 이 훅이 없는 통합의 자료는 작업에 넘기지 않는다.
     */
    contextSource?(userId: string, sessionId: string): Promise<string | undefined>;
    /**
     * 이 세션이 이 통합의 "메모리 격리" 세션인가 — true 면 그 대화의 사용자 메시지를 전역 메모리
     * (`user_memories`)로 쓰지 않는다(자동 형성·과거 백필 모두). 예: 문서 작업공간에 연결된 대화의
     * 문맥이 일반 채팅으로 새 나가지 않게 한다. 판정 실패는 호출부가 fail-closed 로 격리 처리한다.
     */
    isMemoryIsolatedSession?(userId: string, sessionId: string): Promise<boolean>;
    /**
     * 기본 대화 목록(사이드바 "최근 대화")에서 숨길 세션 id — 이 통합에 속한 대화를 일반 목록에서 빼고
     * 그 통합의 전용 섹션(예: 프로젝트별 목록)에만 보이게 한다. /history·관리자 전체 목록은 숨기지 않는다
     * (호출부가 명시적으로 요청할 때만 제외). 대화는 URL 로는 평소처럼 열리고 폴더·태그도 그대로 쓴다.
     */
    listHiddenSessionIds?(userId: string): Promise<string[]>;
    /** 이 턴이 통합의 의도 턴인가 — 프롬프트 지문·관측 플래그에 그대로 실린다 */
    detectIntent?(message: string): boolean;
    /** cap·relevance 선택과 무관하게 포함할 도구 (이름 부분 일치). 의도와 무관하게 메시지와 턴 정보로 판정한다. */
    forceIncludeTools?(message: string, turn: ToolSelectionTurn): Array<{ nameIncludes: string; reason: string }>;
    /** 첫 턴 tool_choice 강제 대상 — 없으면 undefined */
    forcedFirstTurnTool?(message: string, toolNames: readonly string[]): string | undefined;
    /** 시스템 프롬프트에 덧붙일 조각 */
    systemPromptParts?(req: TurnIntegrationRequest): string[];
    /**
     * 사용자별로 고정인 시스템 프롬프트 조각 — custom instructions 바로 뒤(동적 경계 뒤, 턴마다 바뀌는 조각 앞)에 싣는다.
     * 같은 사용자·같은 상태면 글자 하나 다르지 않아야 한다(prefix cache — 메시지·시각처럼 턴마다 바뀌는 값을 넣지 않는다).
     * 순수 훅과 달리 I/O 를 할 수 있고, 던지거나 시간 상한을 넘기면 Base 가 그 통합만 건너뛴다.
     */
    userSystemPromptPart?(input: UserPromptPartInput): Promise<string | undefined>;
    /**
     * 요청을 계획하는 단계(오케스트레이터)에 알릴 글 — 이 턴에 채팅 모델이 답하면서 직접 조회할 수 있는 연결된 자료원. 계획은 그 자료를 찾는
     * 웹 검색을 따로 세우지 않으므로, 채팅 모델이 실제로 조회할 수 있는 턴에만 돌려준다(그 도구를 싣는 규칙과 같은 규칙으로 — 아니면 검색만 빠진다).
     * I/O 를 할 수 있고, 던지거나 시간 상한을 넘기면 Base 가 그 통합만 건너뛴다(그 글 없이 계획한다).
     */
    plannerContextPart?(input: PlannerContextPartInput): Promise<string | undefined>;
    /** 기기 위치가 첨부된 턴의 위치 안내 뒤에 이어 붙일 문장 (도구 인자 사용법 등) */
    userLocationHint?(): string | undefined;
    /** 사용자 메시지(LLM 전용 enhancedMessage) 앞에 붙일 접두 */
    enhancedMessagePrefix?(req: TurnIntegrationRequest, language: string): string | undefined;
    /** MCP 도구 노출 매칭용 메시지에 덧붙일 힌트 (그 서버를 "언급된 것" 으로 취급) */
    mcpSelectionHint?(req: TurnIntegrationRequest): string | undefined;
    /** 길이 상한 절단 전에 원문에서 보존할 블록 — 반환값은 직렬화 결과 앞에 붙는다 */
    preserveFromRawResult?(rawText: string): string | undefined;
    /** 도구 결과에서 결정적 첨부 블록을 떼어 내고, 모델에게 보낼 텍스트를 돌려준다 */
    extractBlocks?(toolResult: string): { blocks: string[]; modelFacing: string };
    /** 최종 본문 후처리 (모델 환각 제거 등) */
    scrubFinalContent?(content: string): { content: string; removed: number };
    /** 첨부 로그용 이름 */
    blockLabel?: string;
    /** 채팅 도구 루프에 기여하는 오케스트레이션 도구 */
    orchestrationTool?: ContributedOrchestrationTool;
    /** 에이전트 작업 스텝에 기여하는 도구 — 노출 여부(플래그)는 add-on 이 판단해 빈 배열로 끈다 */
    agentTaskTools?(): ContributedAgentTaskTool[];
    /**
     * 에이전트 작업에 목표 관련성 선별과 무관하게 실을 카탈로그 도구 이름 — 그 도구로 할 일이 있는 사용자에게만 돌려준다(상시 추가 금지).
     * 사용자 상태를 읽을 수 있고(I/O), 던지거나 시간 상한을 넘기면 Base 가 그 통합만 건너뛴다.
     */
    agentTaskIncludeTools?(input: AgentTaskToolIncludeInput): Promise<readonly string[]>;
}

let integrations: ChatTurnIntegration[] | null = null;

export function getChatTurnIntegrations(): readonly ChatTurnIntegration[] {
    integrations ??= loadEnabledChatIntegrations();
    return integrations;
}

/** 기능 훅용 — 꺼진(DB 의도 disabled·부팅 실패 failed·env) add-on 의 순수 동기 훅(프롬프트 조각·도구 노출·의도 판정·블록 추출)을 건너뛴다.
 *  동기라 DB 를 기다릴 수 없어 상태 캐시(`isAddonEnabledSync`)로 판정한다 — 캐시는 턴 시작(`runMessagePipeline`)에 `ensureAddonStates` 로
 *  적재(TTL 30초)하고, 비워도 마지막 값을 유지하며, 첫 적재 전에만 켜짐으로 본다. 조직 사용권 축은 실행 시점의 async 게이트
 *  (`integrationGate`)가 맡는다. 보호 훅(`isSessionMemoryIsolated`·`collectHiddenSessionIds`)과 구 클라이언트 필드 매핑
 *  (`collectContextRefs`)은 전체 목록(`getChatTurnIntegrations`)을 그대로 쓴다. */
export function getActiveChatTurnIntegrations(): readonly ChatTurnIntegration[] {
    return getChatTurnIntegrations().filter((i) => isAddonEnabledSync(i.id));
}

/**
 * 에이전트 작업 기여 도구 — 노출은 작업을 만들 때의 상태 캐시 판정이지만, 실행은 호출마다 채팅 오케스트레이션 도구와 같은
 * 게이트(`integrationGate` — 상태 + 조직 사용권)를 거친다(설계 문서 8.4). 작업 도중 관리자가 끄거나 조직 허용 목록 밖이면
 * 승인 전 검사(precheck)에서 거절해 승인 카드를 띄우지 않고, 그 사이에 바뀐 경우를 위해 실행 직전에도 한 번 더 본다.
 */
export function getActiveAgentTaskTools(): ContributedAgentTaskTool[] {
    return getActiveChatTurnIntegrations().flatMap((i) => (i.agentTaskTools?.() ?? []).map((t) => gateAgentTaskTool(i.id, t)));
}

function gateAgentTaskTool(addonId: string, t: ContributedAgentTaskTool): ContributedAgentTaskTool {
    const refusal = async (userId: string): Promise<string | null> => {
        const gate = await integrationGate(addonId, userId);
        if (gate.allowed) return null;
        turnContextLog.info(`작업 기여 도구 '${t.tool.name}' 실행 거절 — add-on '${addonId}' ${gate.reason}${gate.detail ? `: ${gate.detail}` : ''}`);
        return integrationGateRefusal(addonId, gate.reason);
    };
    return {
        tool: t.tool,
        async precheck(args, ctx) {
            return (await refusal(ctx.userId)) ?? (t.precheck ? t.precheck(args, ctx) : null);
        },
        async run(args, ctx) {
            const refused = await refusal(ctx.userId);
            return refused ? { text: refused, isError: true } : t.run(args, ctx);
        },
    };
}

/** 테스트 전용 — 통합 구성을 바꿔 끼운다. */
export function __setChatTurnIntegrationsForTest(list: ChatTurnIntegration[] | null): void {
    integrations = list;
}

/** 통합별 의도 플래그 — 의도 훅이 있는 통합만. */
export function detectIntegrationIntents(message: string): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const i of getActiveChatTurnIntegrations()) {
        if (i.detectIntent) out[i.id] = i.detectIntent(message);
    }
    return out;
}

/** 활성 통합의 시스템 프롬프트 조각 — 꺼진 add-on 의 조각은 싣지 않는다. */
export function collectIntegrationSystemPromptParts(req: TurnIntegrationRequest): string[] {
    return getActiveChatTurnIntegrations().flatMap((i) => i.systemPromptParts?.(req) ?? []);
}

/**
 * 활성 통합의 사용자별 시스템 프롬프트 조각(통합 순서) — 게스트는 없다. 턴 전 컨텍스트와 같은 기능 훅 게이트(관리자 토글·조직 사용권)를
 * 지난 통합만, 통합마다 시간 상한을 두고, 실패·초과한 통합은 건너뛴다(채팅은 계속).
 */
export async function collectUserSystemPromptParts(input: UserPromptPartInput): Promise<string[]> {
    return collectUserTextParts(input, '사용자별 프롬프트 조각', (integration) => integration.userSystemPromptPart);
}

/** 활성 통합이 계획 단계에 알리는 글(통합 순서) — 게스트 제외·게이트·시간 상한·실패 격리는 사용자별 시스템 프롬프트 조각과 같다. */
export async function collectPlannerContextParts(input: PlannerContextPartInput): Promise<string[]> {
    return collectUserTextParts(input, '계획 단계 문맥', (integration) => integration.plannerContextPart);
}

async function collectUserTextParts<I extends { userId: string }>(
    input: I, what: string, hookOf: (integration: ChatTurnIntegration) => ((input: I) => Promise<string | undefined>) | undefined,
): Promise<string[]> {
    if (!input.userId || input.userId === 'guest') return [];
    const parts = await Promise.all(getActiveChatTurnIntegrations().map((integration) => {
        const hook = hookOf(integration);
        return hook ? callGatedUserHook(integration.id, input.userId, what, () => hook.call(integration, input)) : undefined;
    }));
    return parts.map((p) => p?.trim() ?? '').filter((p) => p.length > 0);
}

/**
 * 활성 통합이 에이전트 작업에 실으라고 고른 도구 이름(통합 순서, 중복 없음) — 실을 수 있는 도구(`input.toolNames`) 안의 것만 돌려준다.
 * 게스트는 없다. 사용자별 프롬프트 조각과 같은 게이트·시간 상한·실패 격리(실패한 통합은 고른 것이 없는 것과 같다).
 */
export async function collectAgentTaskIncludeTools(input: AgentTaskToolIncludeInput): Promise<string[]> {
    if (!input.userId || input.userId === 'guest') return [];
    const picked = await Promise.all(getActiveChatTurnIntegrations().map((integration) => (integration.agentTaskIncludeTools
        ? callGatedUserHook(integration.id, input.userId, '작업 도구 고르기', () => integration.agentTaskIncludeTools!(input))
        : undefined)));
    const usable = new Set(input.toolNames);
    return [...new Set(picked.flatMap((names) => [...(names ?? [])]))].filter((name) => usable.has(name));
}

/**
 * 사용자 문맥 훅 하나를 기능 훅 게이트(관리자 토글·조직 사용권) 뒤에, 통합의 시간 상한 안에서 부른다.
 * 게이트에 막히거나 던지거나 상한을 넘기면 undefined — 호출처는 그 통합 없이 진행한다. 상한 뒤에 게이트가 풀려도 훅을 부르지 않는다.
 */
async function callGatedUserHook<T>(id: string, userId: string, what: string, call: () => Promise<T | undefined>): Promise<T | undefined> {
    let timedOut = false;
    try {
        return await withTurnContextTimeout((async () => {
            const gate = await integrationGate(id, userId);
            if (!gate.allowed || timedOut) return undefined;
            return call();
        })(), id, () => { timedOut = true; });
    } catch (err) {
        turnContextLog.warn(`[TurnContext] '${id}' ${what} 실패 — 이 통합 없이 진행: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
    }
}

/** 통합별 결정적 첨부 블록 상태 (턴 상태에 둔다). */
export type IntegrationBlocks = Record<string, string[]>;

/** 도구 결과에서 모든 통합의 블록을 떼어 상태에 모으고(중복 제외) 모델용 텍스트를 돌려준다. */
export function extractIntegrationBlocks(toolResult: string, state: IntegrationBlocks): string {
    let modelFacing = toolResult;
    for (const i of getActiveChatTurnIntegrations()) {
        if (!i.extractBlocks) continue;
        const extracted = i.extractBlocks(modelFacing);
        const bucket = (state[i.id] ??= []);
        for (const b of extracted.blocks) if (!bucket.includes(b)) bucket.push(b);
        modelFacing = extracted.modelFacing;
    }
    return modelFacing;
}

const CONTEXT_REF_ID_MAX = 64;

function sanitizeContextRef(raw: unknown): { id: string; title: string } | undefined {
    const r = raw as { id?: unknown; title?: unknown } | null | undefined;
    return r && typeof r.id === 'string' && r.id.trim() && typeof r.title === 'string'
        ? { id: r.id.trim().slice(0, CONTEXT_REF_ID_MAX), title: r.title }
        : undefined;
}

/**
 * WS chat 메시지에서 통합 컨텍스트 참조를 모은다 — 등록된 통합의 것만 받는다(모르는 add-on id 는 버린다).
 * 참조는 `contextRefs[<add-on id>]` 로만 받는다.
 */
export function collectContextRefs(msg: Record<string, unknown>): Record<string, { id: string; title: string }> | undefined {
    const incoming = (msg.contextRefs && typeof msg.contextRefs === 'object' ? msg.contextRefs : {}) as Record<string, unknown>;
    const out: Record<string, { id: string; title: string }> = {};
    for (const integration of getChatTurnIntegrations()) {
        const ref = sanitizeContextRef(incoming[integration.id]);
        if (ref) out[integration.id] = ref;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 모든 통합의 턴 전 컨텍스트를 모은다 — 기능 훅 게이트(관리자 토글·상태 확인)를 통과한 통합만, 통합마다 시간 상한을 두고, 실패·초과한 통합은 건너뛴다(채팅은 계속).
 * 출처 번호는 통합 순서대로 이어 붙도록 각 통합에 오프셋을 넘긴다. only 를 주면 그 통합들의 것만 모은다.
 */
export async function collectTurnContexts(
    input: Omit<TurnContextInput, 'sourceOffset'> & { sourceOffset?: number },
    only?: { has(integrationId: string): boolean },
): Promise<{ contextBlock: string; sources: import('../../tools/web-search/types').SearchSourceRef[]; systemPromptPart: string }> {
    const sources: import('../../tools/web-search/types').SearchSourceRef[] = [];
    const blocks: string[] = [];
    const systemPromptParts: string[] = [];
    let offset = input.sourceOffset ?? 0;
    for (const integration of getChatTurnIntegrations()) {
        if (!integration.prepareTurnContext || (only && !only.has(integration.id))) continue;
        // 시간 상한이 먼저 끝나면 표시 — 버려진 준비(IIFE)는 계속 돌지만, 게이트가 늦게 풀려도 prepareTurnContext 를 부르지 않는다.
        // 이미 시작된 prepareTurnContext 를 멈추는 것은 범위 밖이다(통합 계약에 취소 신호가 없다)
        let timedOut = false;
        try {
            const r = await withTurnContextTimeout((async () => {
                // 기능 훅 게이트 — 관리자가 끈·조직 허용 목록 밖·상태 확인 불가 add-on 은 이 턴에 기여하지 않는다(통합 0개와 같은 결과, 채팅은 계속). 게이트의 DB 조회도 이 통합의 시간 상한 안에서 돈다
                const gate = await integrationGate(integration.id, input.userId);
                if (!gate.allowed) {
                    turnContextLog.info(`[TurnContext] '${integration.id}' 컨텍스트 준비 건너뜀(${gate.reason}${gate.detail ? `: ${gate.detail}` : ''})`);
                    return undefined;
                }
                if (timedOut) {
                    turnContextLog.info(`[TurnContext] '${integration.id}' 시간 상한 뒤 게이트 통과 — 컨텍스트 준비를 부르지 않음`);
                    return undefined;
                }
                return integration.prepareTurnContext!({ ...input, sourceOffset: offset });
            })(), integration.id, () => { timedOut = true; });
            if (r?.contextBlock) blocks.push(r.contextBlock);
            if (r?.systemPromptPart) systemPromptParts.push(r.systemPromptPart);
            const own = (r?.sources ?? []).filter((s) => s.n > offset);
            sources.push(...own);
            offset = Math.max(offset, ...own.map((s) => s.n));
        } catch (err) {
            turnContextLog.warn(`[TurnContext] '${integration.id}' 컨텍스트 준비 실패 — 이 통합 없이 진행: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    return { contextBlock: blocks.join('\n\n'), sources, systemPromptPart: systemPromptParts.join('\n\n') };
}

/**
 * 이 대화의 자료가 지금 어디서 오는가 — 게이트를 지난 통합마다의 식별자(자료가 없는 통합은 빠진다). 같은 대화·사용자에 대해 앞서 받은 값과 다르면
 * 자료가 바뀌었거나 더는 읽을 수 없다. 확인하지 못하면 던진다(호출부가 읽을 수 없다고 본다).
 */
export async function collectContextSources(userId: string, sessionId: string): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const integration of getChatTurnIntegrations()) {
        if (!integration.contextSource) continue;
        const source = await withTurnContextTimeout((async () => ((await integrationGate(integration.id, userId)).allowed
            ? integration.contextSource!(userId, sessionId) : undefined))(), integration.id, () => undefined);
        if (source) found.set(integration.id, source);
    }
    return found;
}

/**
 * 이 세션이 어느 통합의 메모리 격리 세션이면 true — 전역 메모리 쓰기(자동 형성·백필)를 건너뛴다.
 * fail-closed: 판정 훅이 던지면 격리로 간주한다(누출 방지). 훅을 선언한 통합이 없으면 false(일반 채팅 무영향).
 * userId·sessionId 가 없으면(게스트·새 대화 첫 턴) 격리 대상이 아니다.
 */
export async function isSessionMemoryIsolated(userId: string | undefined, sessionId: string | undefined): Promise<boolean> {
    if (!userId || userId === 'guest' || !sessionId) return false;
    for (const integration of getChatTurnIntegrations()) {
        if (!integration.isMemoryIsolatedSession) continue;
        try {
            if (await integration.isMemoryIsolatedSession(userId, sessionId)) return true;
        } catch (err) {
            turnContextLog.warn(`[TurnContext] '${integration.id}' 메모리 격리 판정 실패 — 안전하게 격리로 간주(전역 메모리 미기록): ${err instanceof Error ? err.message : String(err)}`);
            return true;
        }
    }
    // 데이터 모듈의 격리 판정 — env·DB 로 꺼진 add-on 도 호스트가 불러온다(채팅 통합 목록에서 빠져도 보호는 유지).
    // 모듈을 불러오지 못한 add-on 이 있으면 그 판정을 알 수 없으므로 격리로 본다(fail-closed).
    for (const { addonId, data, error } of getAddonDataModules()) {
        if (error) {
            turnContextLog.warn(`[TurnContext] add-on '${addonId}' 데이터 모듈 없음 — 안전하게 격리로 간주(전역 메모리 미기록): ${error}`);
            return true;
        }
        if (!data?.isMemoryIsolatedSession) continue;
        try {
            if (await data.isMemoryIsolatedSession(userId, sessionId)) return true;
        } catch (err) {
            turnContextLog.warn(`[TurnContext] add-on '${addonId}' 메모리 격리 판정 실패 — 안전하게 격리로 간주(전역 메모리 미기록): ${err instanceof Error ? err.message : String(err)}`);
            return true;
        }
    }
    return false;
}

/**
 * 통합들이 기본 대화 목록에서 숨기려는 세션 id 의 합집합. 통합이 없으면 빈 집합(일반 채팅 무영향).
 * fail-open: 판정 훅이 던지면 그 통합의 숨김만 건너뛴다(사용자 본인 대화의 목록 배치일 뿐 교차 사용자 누출이 아니다).
 */
export async function collectHiddenSessionIds(userId: string | undefined): Promise<Set<string>> {
    const out = new Set<string>();
    if (!userId || userId === 'guest') return out;
    for (const integration of getChatTurnIntegrations()) {
        if (!integration.listHiddenSessionIds) continue;
        try {
            for (const id of await integration.listHiddenSessionIds(userId)) out.add(id);
        } catch (err) {
            turnContextLog.warn(`[TurnContext] '${integration.id}' 숨김 세션 목록 조회 실패(무시): ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    return out;
}

/** 시간 상한 — 넘으면 reject 직전에 `onTimeout` 을 불러 호출처가 늦게 이어지는 작업을 막을 수 있게 한다 */
function withTurnContextTimeout<T>(p: Promise<T>, id: string, onTimeout: () => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            onTimeout();
            reject(new Error(`시간 초과(${TURN_CONTEXT_TIMEOUT_MS}ms, ${id})`));
        }, TURN_CONTEXT_TIMEOUT_MS);
        p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
    });
}
