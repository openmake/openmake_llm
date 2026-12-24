/**
 * 외부 provider 시스템 프롬프트 조립 — external-provider 에서 분리 (파일 크기 가드).
 *
 * 정적 헌법(가드·아티팩트 가이드) → DYNAMIC BOUNDARY → 가변(agent/memory/custom/언어/시간/
 * 반환각/웹검색 grounding/모델ID/지도 넛지) 순으로 systemPromptParts 를 조립한다. prefix 캐시
 * 보존을 위해 정적 콘텐츠를 반드시 앞에 둔다(Cache-aware). 동작·순서는 원본과 동일.
 *
 * @module services/chat-service/external-system-prompt
 */
import type { ChatMessageRequest } from '../chat-service-types';
import { getActiveChatTurnIntegrations } from './turn-integrations';
import type { ResolvedProvider } from '../../providers/provider-router';
import { getExternalProviderSystemGuards } from '../../chat/prompt';
import { getCurrentDate } from '../../utils/datetime';
import { getStyleGuard, normalizeStyle } from '../../chat/style';
import { buildOrchestrationPromptGuide } from './orchestration-dispatch';
import { hasOrchestrationIntent, isArtifactIntentTurn, type OrchestrationIntents } from './external-tool-plan';
import { LANGUAGE_DISPLAY_NAMES, resolvePromptLocale, type SupportedLanguageCode } from '../../chat/language-policy';
import type { StreamFromExternalContext } from './external-provider-types';
import { CHAT_STYLE_GUARD_AFTER_STATIC } from '../../config/runtime-limits-tools';
import { wantsArtifactDesignSystem } from '../../chat/artifact-design-system-intent';
import { getDesignSystemGuide } from '../../prompts/design-system-guide';
import {
    chatDirectiveLocale,
    modelIdentityDirective,
    spawnPromptGuide,
    userLocationDirective,
    webSearchGroundingDirective,
} from '../../prompts/chat-turn-directives';

type ExternalSystemPromptParams = {
    req: ChatMessageRequest;
    resolved: ResolvedProvider;
    ctx: StreamFromExternalContext;
    /** 통합(add-on)이 이 턴에 넣는 시스템 프롬프트 조각 — 호출부가 원 메시지 기준으로 계산해 전달 */
    integrationPromptParts?: readonly string[];
    /** 통합(add-on)의 사용자별 고정 조각 — 호출부가 이 턴의 도구 계획 뒤에 모아 전달(`collectUserSystemPromptParts`) */
    userPromptParts?: readonly string[];
    /** 오케스트레이션 자동 배정 의도(external-tool-plan 과 공유) — 매칭 턴에만 가이드 주입. */
    orchestration?: OrchestrationIntents;
    /** 병렬 위임 의도(SPAWN_INTENT_PATTERNS) — 매칭 턴에만 spawn_agents 가이드 주입. */
    wantsSpawn?: boolean;
};

/**
 * 외부 provider 요청의 시스템 프롬프트 본문을 조립해 반환. 비면 '' (호출부가 system 미주입).
 * integrationPromptParts 는 호출부에서 계산해 전달(원 메시지 기준 — effectiveReq 와 다를 수 있다).
 */
export function buildExternalSystemPrompt(params: ExternalSystemPromptParams): string {
    const { staticParts, dynamicParts } = buildExternalSystemPromptParts(params);
    return [...staticParts, ...dynamicParts].join('\n\n');
}

/**
 * 같은 조립을 DYNAMIC BOUNDARY 기준으로 나눠 반환 — 정적 prefix 크기·지문 관측(F24.2·F26.8 예산 게이트)용.
 * `buildExternalSystemPrompt` 는 이 두 배열을 순서대로 이어 붙인 것과 바이트 단위로 같다.
 */
export function buildExternalSystemPromptParts(params: ExternalSystemPromptParams): { staticParts: string[]; dynamicParts: string[] } {
    const { req, resolved, ctx, integrationPromptParts, userPromptParts, orchestration, wantsSpawn } = params;
    const staticParts: string[] = [];
    const dynamicParts: string[] = [];
    let systemPromptParts = staticParts;

    // ════════════════════════════════════════════════════════════════════
    // 정적 헌법 (CACHE PREFIX) — 모든 요청 공통이라 prefix caching hit 을 극대화한다.
    // 가변 데이터를 이 앞에 두면 prefix 가 매 요청 달라져 vLLM/OpenRouter 캐시가 무효화되므로,
    // 정적 콘텐츠(가드·아티팩트 가이드)를 반드시 시스템 프롬프트 맨 앞에 배치한다. (Cache-aware 원칙)
    // ════════════════════════════════════════════════════════════════════
    // 응답 스타일 가드 (concise/verbose) — 종전: 정적 prefix 맨 앞. default 면 빈 문자열(overhead 0).
    // CHAT_STYLE_GUARD_AFTER_STATIC 이면 공통 정적 블록 뒤(DYNAMIC BOUNDARY 앞)로 — 스타일이 달라도 공통 prefix 공유.
    const styleGuard = getStyleGuard(
        normalizeStyle(ctx.style),
        ctx.resolvedLanguage || req.userLanguagePreference || 'en',
    );
    if (styleGuard && !CHAT_STYLE_GUARD_AFTER_STATIC) {
        systemPromptParts.push(styleGuard.trim());
    }
    const guards = getExternalProviderSystemGuards(ctx.resolvedLanguage || req.userLanguagePreference || 'en');
    if (guards) {
        systemPromptParts.push(guards.trim());
    }
    // 답변 형식 가드 (구조적 질문) — 정적 prefix. prose/concise 면 빈 문자열이라 미주입.
    if (ctx.answerFormatBlock) {
        systemPromptParts.push(ctx.answerFormatBlock.trim());
    }
    // Artifacts guide (디자인시스템·<artifact> 형식) — 정적.
    if (ctx.artifactGuideBlock) {
        systemPromptParts.push(ctx.artifactGuideBlock.trim());
    }
    // 보고서 데이터 계약 (P1 파이프라인) — 보고서 의도 턴에만 존재. artifact guide 뒤에 두어
    // 이번 턴의 산출물 형식(reportdata JSON)이 일반 가이드보다 우선 적용되게 한다.
    if (ctx.reportGuideBlock) {
        systemPromptParts.push(ctx.reportGuideBlock.trim());
    }

    if (styleGuard && CHAT_STYLE_GUARD_AFTER_STATIC) {
        systemPromptParts.push(styleGuard.trim());
    }

    // ──────────────────── DYNAMIC BOUNDARY ────────────────────
    systemPromptParts = dynamicParts;
    // 아래는 요청/사용자/세션별 가변 콘텐츠. prefix 캐시 보존을 위해 반드시 정적 헌법 뒤에 배치한다.
    // system 채널이라 위치가 뒤여도(최근일수록 attention↑) 사용자 맥락(memory/custom)의 우선순위는 유지된다.
    if (ctx.agentSystemMessage) {
        systemPromptParts.push(ctx.agentSystemMessage);
    }
    // Cross-conversation Memory + Custom Instructions (claude.ai Memory/Custom Instructions 동등).
    if (ctx.memoryBlock) {
        systemPromptParts.push(ctx.memoryBlock.trim());
    }
    if (ctx.customInstructionsBlock) {
        systemPromptParts.push(ctx.customInstructionsBlock.trim());
    }
    // 통합(add-on)의 사용자별 고정 조각(예: 연결된 서버 목록) — 같은 사용자의 턴끼리 같은 글이라 턴마다 바뀌는 조각보다 앞에 둔다.
    if (userPromptParts && userPromptParts.length > 0) systemPromptParts.push(...userPromptParts);
    // 턴 통합(add-on)의 시스템 프롬프트 조각 — custom instructions 바로 뒤(동적 경계 뒤)에 붙인다.
    // Base 는 문구·형식을 모른 채 문자열만 싣는다(예: Knowledge Space 소유자 지침·메모리). WS 만 채운다(REST 미지원).
    if (req.turnSystemPromptPart) {
        systemPromptParts.push(req.turnSystemPromptPart.trim());
    }
    // 승격된 지침(RSI) — 낮은 신뢰의 참고 구획. 짝 평가가 후보를 싣는 자리와 같다.
    if (ctx.guidance) systemPromptParts.push(ctx.guidance.block);
    // 디자인 시스템(Astryx) 아티팩트 — 아티팩트 가이드가 실린 턴에서 사용자가 그 디자인을 원하거나 최근 아티팩트가
    // 그것을 쓸 때만. 정적 html 토큰 지시를 이 턴에 한해 덮으므로 정적 가이드 뒤(여기)에 둔다 — 정적 prefix 는 그대로.
    if (ctx.artifactGuideBlock && wantsArtifactDesignSystem(req.message, req.history)) {
        systemPromptParts.push(getDesignSystemGuide(ctx.resolvedLanguage || req.userLanguagePreference));
    }

    const langCode = ctx.resolvedLanguage || req.userLanguagePreference;
    // 아래 고정 지시문(grounding·모델·위치·배정·병렬 위임)의 언어 — 날짜·반환각·도구 능력 지시와 같은 규칙(ko 외 en)
    const directiveLocale = chatDirectiveLocale(langCode);

    // 시간 컨텍스트 (2026-07-04): 일반 채팅 system 에 현재 날짜가 어디에도 없어, 모델이
    // 학습 컷오프나 검색 스니펫의 기사 날짜를 "오늘"로 오인하는 팩트 결함이 있었다
    // (실사례: 7/4 에 "오늘(6월 19일)" 로 응답). answer-composer 경로에만 있던 temporal
    // context 를 메인 채팅 경로에도 주입한다.
    const todayStr = getCurrentDate();
    systemPromptParts.push(
        langCode && langCode !== 'ko'
            ? `Today's date is ${todayStr}. Interpret "current/today/recent" relative to this date; for time-sensitive facts after your training cutoff, rely only on the provided search results — never guess dates. When you cannot verify precise figures or statistics (population, economic indicators, rankings, dates, counts) — especially recent ones — do NOT state exact numbers as fact; acknowledge the uncertainty or recommend checking an official source or enabling web search.`
            : `오늘 날짜는 ${todayStr} 입니다. "현재/오늘/최근"은 이 날짜를 기준으로 판단하고, 학습 지식 이후의 시의성 정보는 제공된 검색 결과에만 근거하세요. 날짜를 추측해 말하지 마세요. 검증할 수 없는 구체적 수치·통계(인구·경제지표·순위·날짜·건수 등, 특히 최근 값)는 정확한 값을 사실로 단정하지 말고, 불확실성을 밝히거나 공식 출처 확인 또는 웹 검색을 권하세요.`,
    );

    // 반-환각(거짓 전제·미확인 개체) — 로컬 채팅 경로엔 buildSystemPrompt 의 환각방지
    // systemRules 가 실리지 않아, 존재하지 않는 인물/직함 등 거짓 전제 질문에 그럴듯한
    // 세부사항을 날조하던 결함 완화(예: "조선 25대 왕 이현종" → 가짜 전기 생성).
    // 도구 미호출(parametric) 경로에도 적용되도록 tool-error anti-fabrication 과 별개로 상시 주입.
    systemPromptParts.push(
        langCode && langCode !== 'ko'
            ? 'Do not fabricate details about specific people, entities, works, events, or identifiers you cannot verify. If a question assumes a fact that may be false (e.g., a person, title, or work that may not exist), do not invent a plausible-sounding answer — state that it cannot be confirmed and suggest verification or web search when appropriate.'
            : '확실히 알지 못하는 특정 인물·개체·작품·사건·식별자의 세부사항을 지어내지 마세요. 질문이 거짓일 수 있는 전제(예: 존재하지 않을 수 있는 인물·직함·작품)를 담고 있으면 그럴듯한 답을 만들어내지 말고, 사실이라면 근거를 제시하되 확인되지 않으면 "확인되지 않는다"고 명확히 밝히고 필요 시 검증이나 웹 검색을 권하세요.',
    );

    // 도구 능력 부정 환각 방지 (2026-07-17): 모델이 "웹 검색 불가/오프라인 모드"라고 지어낸
    // 발언이 봇 대화 히스토리로 재주입되며 자기 강화되던 결함(Discord 사례 — tools=9 제공됐는데
    // 호출 0회 후 "검색 불가 환경" 답변) 완화. 히스토리의 과거 발언보다 이 지시가 우선한다.
    systemPromptParts.push(
        langCode && langCode !== 'ko'
            ? 'If tools (e.g., web_search) are provided in this request, you CAN use them right now — call the tool instead of claiming inability. Never say you are "offline" or "unable to search the web" while a search tool is in your tool list, even if earlier messages in this conversation claimed otherwise; those past statements are stale — judge only by the tools currently provided.'
            : '이 요청에 도구(예: web_search)가 제공되어 있으면 지금 바로 사용할 수 있습니다 — "오프라인 환경", "실시간 웹 검색 불가" 같은 능력 부정을 하지 말고 도구를 호출하세요. 대화 히스토리에 과거 "검색 불가" 발언이 있더라도 그것은 낡은 정보이니 무시하고, 현재 제공된 도구 목록만을 기준으로 판단하세요.',
    );

    // 웹검색 컨텍스트가 있을 때 grounding + 반-환각 지시를 시스템 프롬프트에 보강한다.
    // enhancedMessage(user turn)에 검색 컨텍스트가 이미 포함된 경로(message-pipeline)에서는
    // 지시문만 추가해 중복 주입을 피하고, 직접 경로(enhancedMessage 미설정)에서는
    // 지시 + 컨텍스트를 함께 넣는다. fast 모드(thinking OFF) 모델이 주입 컨텍스트를
    // 무시하고 단정적 오답을 내는 것을 완화 — 최신 사실이 검색 결과에 없으면 추측 대신
    // 불확실성을 인정하도록 유도 (system 채널이라 응답 절제 가드보다 우선 적용).
    if (req.webSearchContext) {
        const groundingDirective = webSearchGroundingDirective(directiveLocale);
        systemPromptParts.push(
            ctx.enhancedMessage
                ? groundingDirective
                : `${groundingDirective}\n\n${req.webSearchContext}`,
        );
    }

    systemPromptParts.push(modelIdentityDirective(directiveLocale, resolved.fullId));

    // 기기 GPS 위치 (폰 기능 2단계, 옵트인) — 클라이언트가 위치 관련 턴에만 첨부한 좌표를
    // 결정적 주입한다. 전 provider 공통 단일 경로(이 함수)라 로컬/외부 대칭이 보장된다.
    // 턴 단위 값이며 대화 저장에는 남지 않는다(system 채널).
    if (req.userLocation) {
        const { lat, lng } = req.userLocation;
        const hint = getActiveChatTurnIntegrations().map((i) => i.userLocationHint?.() ?? '').join('');
        systemPromptParts.push(userLocationDirective(directiveLocale, lat, lng, hint));
    }

    // 통합(add-on) 넛지 — 의도 턴에 그 통합의 도구를 우선 쓰도록 하는 조각 (예: 지도 통합).
    if (integrationPromptParts && integrationPromptParts.length > 0) systemPromptParts.push(...integrationPromptParts);

    // 오케스트레이션 자동 배정(Stage 1) — 해당 의도 프리필터 매칭 턴에만 배정 가이드 주입
    // (도구 노출과 동일 조건 공유 — external-tool-plan.detectOrchestrationIntents).
    // 위임 절은 delegate_agent_task 가 실제로 노출되는 턴에만 — 아티팩트 의도 턴은 플랜이 그 도구를
    // 숨기므로(external-tool-plan) 안내만 남으면 모델이 없는 도구를 찾는다.
    if (hasOrchestrationIntent(orchestration)) {
        const guide = buildOrchestrationPromptGuide({
            includeDelegate: orchestration?.taskDelegate === true && !isArtifactIntentTurn(req),
            locale: directiveLocale,
        }).trim();
        if (guide) systemPromptParts.push(guide);
    }

    // 병렬 위임 의도 — 매칭 턴에만 spawn_agents 사용 가이드 주입 (오케스트레이션 가이드와
    // 동일 관용구: 상시 주입 금지, 도구 description 의 보수적 경고와 균형).
    if (wantsSpawn) {
        systemPromptParts.push(spawnPromptGuide(directiveLocale).trim());
    }

    // 응답 언어 — 시스템 프롬프트 맨 끝에 배치(가장 최근 = attention 우위).
    // ⚠️ 이 지시만으로 스크립트 혼입(한글 문장에 한자·간체자)은 해결되지 않는다.
    // 2026-08-02 A/B: 지시를 대상 언어로 바꾸고 맨 끝으로 옮겨도 혼입률이 50%→45% 로
    // 노이즈 수준 변동에 그쳤고, 도구 결과 뒤 리마인더 주입도 효과가 없었다.
    // 실제 제거는 후단 교정(services/chat-service/script-purity.ts)이 담당하며,
    // 이 지시는 그 앞단의 (비용 0 인) 1차 방어로만 유지한다.
    if (langCode) {
        systemPromptParts.push(buildLanguageDirective(langCode));
    }

    return { staticParts, dynamicParts };
}

/**
 * 응답 언어 지시문. 대상 언어로 작성해야 모델이 그 언어로 출력할 확률이 높아지므로
 * 한국어는 한국어로, 그 외는 영어로 쓴다(혼입 실사례가 관측된 것은 한국어 경로).
 *
 * @param langCode - resolvedLanguage (regex 감지 또는 사용자 설정)
 */
function buildLanguageDirective(langCode: string): string {
    const langName = LANGUAGE_DISPLAY_NAMES[langCode as SupportedLanguageCode] || langCode;
    if (resolvePromptLocale(langCode) === 'ko') {
        return [
            '**[필수] 응답 언어: 한국어**',
            '- 답변 전체를 한국어로 작성하세요. 검색 결과·도구 결과·참고 자료가 다른 언어(중국어·일본어·영어)여도 반드시 한국어로 옮겨 쓰세요.',
            '- 한글 이외의 문자(한자·중국어 간체자·일본어 가나)를 문장 안에 섞지 마세요.',
            '  잘못된 예: "하반期", "부실化和", "搜索结果에 따르면", "거래日是", "상황을 冷静하게"',
            '  올바른 예: "하반기", "부실화와", "검색 결과에 따르면", "거래일은", "상황을 냉정하게"',
            '- 고유명사·외래어도 한글로 음차하세요(荷 → 네덜란드). 기술 용어만 괄호로 원어를 병기할 수 있습니다.',
        ].join('\n');
    }
    return [
        `**[REQUIRED] Response language: ${langName}**`,
        `- Write the entire answer in ${langName}, even when search results, tool output, or references are in another language — translate them.`,
        `- Use only ${langName}'s native script; do not mix in characters from other writing systems mid-sentence.`,
        `- Transliterate foreign terms and proper nouns into ${langName}; only technical terms may carry the original in parentheses.`,
    ].join('\n');
}
