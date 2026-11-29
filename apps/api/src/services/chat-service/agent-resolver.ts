/**
 * ============================================================
 * Agent Resolver — 에이전트 라우팅 모듈
 * ============================================================
 *
 * 캐시 → URL 단독 직행 → 키워드 라우팅 순의 결정적 선택이다(LLM 호출 없음).
 * LLM 의미론적 라우팅은 2026-11-29 제거했다 — 골든셋 120건에서 LLM 사용 101, 키워드만 107~120 으로 더 부정확했고,
 * 에이전트를 싣는 add-on 이 없는 배포에서는 후보가 비어 매번 폴백했다.
 * ChatService.resolveAgent 메서드에서 추출되었습니다.
 *
 * @module services/chat-service/agent-resolver
 */
import { createLogger } from '../../utils/logger';
import { routeToAgent, getAgentSystemMessage, AGENTS, getAgentById, detectPhase, type AgentSelection } from '../../agents';
import { getCacheSystem } from '../../cache';
import {
    AGENT_ROUTE_CACHE_ENABLED,
    AGENT_URL_ONLY_SKIP,
    AGENT_URL_DOMAIN_HINTS,
} from '../../config/routing-config';
import { ROUTER_DEFAULT_CONFIDENCE } from '../../config/core-runtime-limits';

const logger = createLogger('AgentResolver');

/**
 * "URL 하나만" 질의인지 판별하고 호스트명을 돌려준다.
 * 본문 없이 링크만 붙여넣은 경우가 대상 — 링크에 설명이 한 줄이라도 붙으면
 * 그 텍스트로 라우팅해야 하므로 대상이 아니다.
 */
function urlOnlyHost(message: string): string | null {
    const trimmed = message.trim();
    if (!/^https?:\/\/\S+$/i.test(trimmed)) return null;
    try {
        return new URL(trimmed).hostname.replace(/^www\./i, '').toLowerCase();
    } catch {
        return null;
    }
}

/** 호스트 접미사 매칭 — 서브도메인이 붙어도 같은 힌트를 쓴다 */
function domainHintFor(host: string): string | null {
    for (const [domain, agentId] of Object.entries(AGENT_URL_DOMAIN_HINTS)) {
        if (host === domain || host.endsWith(`.${domain}`)) return agentId;
    }
    return null;
}

/**
 * 에이전트 선택 (결정적 — LLM 호출 없음).
 *
 * 1. **캐시**: 정규화된 동일 질문의 이전 라우팅 결과 재사용 (LRU, cache/index.ts)
 * 2. **URL 단독 직행**: 본문 없는 링크 → 도메인 힌트 또는 'general'
 * 3. **키워드 라우팅**: 켜진 add-on 이 싣는 에이전트 중 최고 점수, 없으면 'general'
 */
async function selectAgent(message: string): Promise<AgentSelection> {
    const cache = getCacheSystem();

    // ① 캐시 히트 — 동일 질문 재라우팅 생략
    if (AGENT_ROUTE_CACHE_ENABLED) {
        const cached = cache.getRoutingResult(message);
        if (cached && getAgentById(cached.agentId)) {
            logger.info(`캐시 라우팅 재사용: ${cached.agentId} (신뢰도: ${cached.confidence})`);
            return {
                primaryAgent: cached.agentId,
                category: getAgentById(cached.agentId)?.category || 'general',
                phase: detectPhase(message),
                reason: '[Cache] 동일 질문의 이전 라우팅 재사용',
                confidence: cached.confidence,
                matchedKeywords: [],
            };
        }
    }

    // ② URL 단독 질의 — 본문이 없어 판단 근거가 도메인뿐이다. 알려진 도메인은 힌트 맵으로 결정적 승격, 나머지는 general.
    if (AGENT_URL_ONLY_SKIP) {
        const host = urlOnlyHost(message);
        if (host) {
            const hinted = domainHintFor(host);
            const agentId = hinted && getAgentById(hinted) ? hinted : 'general';
            logger.info(`URL 단독 직행: ${agentId} (host ${host}${hinted ? ', 도메인 힌트' : ''})`);
            return {
                primaryAgent: agentId,
                category: getAgentById(agentId)?.category || 'general',
                phase: detectPhase(message),
                reason: hinted
                    ? `[URL-only] 도메인 힌트 매칭(${host}) — 결정적 라우팅`
                    : '[URL-only] 본문 없는 링크 — 범용 에이전트 직행',
                confidence: hinted ? 1 : ROUTER_DEFAULT_CONFIDENCE,
                matchedKeywords: [],
            };
        }
    }

    // ③ 키워드 라우팅 (ms 단위 CPU 연산)
    const keywordSelection = await routeToAgent(message);
    const confidence = keywordSelection.confidence ?? 0;
    if (AGENT_ROUTE_CACHE_ENABLED) cache.setRoutingResult(message, keywordSelection.primaryAgent, confidence);
    return { ...keywordSelection, reason: `[Keyword] ${keywordSelection.reason}` };
}

/**
 * resolveAgent 함수의 반환값
 */
interface AgentResolutionResult {
    agentSelection: AgentSelection;
    agentSystemMessage: string;
    selectedAgent: (typeof AGENTS)[string];
}

/**
 * 캐시 → URL 단독 직행 → 키워드 라우팅 순으로 에이전트를 선택하고 시스템 프롬프트를 구성합니다.
 *
 * @param message - 사용자 메시지
 * @param userId - 사용자 ID
 * @param languageCode - 응답 언어 코드
 * @param onAgentSelected - 에이전트 선택 결과 콜백
 * @param onSkillsActivated - 활성화된 스킬 콜백
 * @returns 에이전트 선택 결과, 시스템 메시지, 선택된 에이전트 정보
 */
export async function resolveAgent(
    message: string,
    userId: string | undefined,
    languageCode: string,
    onAgentSelected?: (agent: { type: string; name: string; nameEn?: string; emoji?: string; phase?: string; reason?: string; confidence?: number }) => void,
    onSkillsActivated?: (skillNames: string[]) => void,
): Promise<AgentResolutionResult> {
    const agentSelection: AgentSelection = await selectAgent(message);

    // query 전달 — triggers 를 선언한 스킬은 관련 턴에만 주입된다(skill-manager 게이트).
    const { prompt: agentSystemMessage, skillNames } = await getAgentSystemMessage(
        agentSelection, userId || undefined, languageCode, message);
    const selectedAgent = AGENTS[agentSelection.primaryAgent];
    logger.info(`에이전트: ${selectedAgent.emoji} ${selectedAgent.name}`);

    if (onAgentSelected && selectedAgent) {
        onAgentSelected({
            type: agentSelection.primaryAgent,
            name: selectedAgent.name,
            nameEn: selectedAgent.nameEn,
            emoji: selectedAgent.emoji,
            phase: agentSelection.phase || 'planning',
            reason: agentSelection.reason || '',
            confidence: agentSelection.confidence || 0.5,
        });
    }

    if (onSkillsActivated && skillNames.length > 0) {
        onSkillsActivated(skillNames);
    }

    return { agentSelection, agentSystemMessage, selectedAgent };
}
