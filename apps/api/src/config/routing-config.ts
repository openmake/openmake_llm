/**
 * ============================================================
 * Routing Config - 라우팅 설정값 (No-Hardcoding Policy)
 * ============================================================
 *
 * 에이전트 라우터, 복잡도 평가기의 설정값을 외부화합니다.
 * 환경변수 오버라이드를 지원합니다.
 *
 * @module config/routing-config
 */
import { inOrder } from '../utils/in-order-rule';

// ── 에이전트 라우팅 (결정적) ─────────────────────────────────

/** 라우팅 결과 LRU 캐시 사용 여부 (env: OMK_AGENT_ROUTE_CACHE_ENABLED, 기본 true) */
export const AGENT_ROUTE_CACHE_ENABLED =
    (process.env.OMK_AGENT_ROUTE_CACHE_ENABLED ?? 'true') === 'true';

/** 본문 없는 URL 단독 질의를 키워드 라우팅 없이 직행시킬지 (env: OMK_AGENT_URL_ONLY_SKIP, 기본 true) */
export const AGENT_URL_ONLY_SKIP =
    (process.env.OMK_AGENT_URL_ONLY_SKIP ?? 'true') === 'true';

/**
 * URL 단독 질의의 도메인 → 에이전트 힌트. 키는 호스트 접미사(서브도메인 무관 매칭).
 * 에이전트 id 는 add-on 콘텐츠라 기본값은 비어 있다 — env `OMK_AGENT_URL_DOMAIN_HINTS`
 * (형식: "domain=agentId,domain=agentId")로만 채운다. 없는 에이전트 id 는 general 로 간다.
 */
export const AGENT_URL_DOMAIN_HINTS: Record<string, string> = (() => {
    const parsed: Record<string, string> = {};
    for (const pair of (process.env.OMK_AGENT_URL_DOMAIN_HINTS ?? '').split(',')) {
        const [domain, agentId] = pair.split('=').map((s) => s.trim());
        if (domain && agentId) parsed[domain.toLowerCase()] = agentId;
    }
    return parsed;
})();

// ── Complexity Assessor 설정 ─────────────────────────────────

// ── Tail 라우팅 게이트 (Stage 1) ─────────────────────────────
// 목표: "복잡한 질문"이 아니라 "모델이 틀릴 것 같고(errorScore) 외부로 검증 가능한(verifiability)"
// 소수 질문만 골라낸다. 아래 값은 셰도우 실측(routing_shadow_decisions Q4)으로 교정할 출발점 —
// "정답 가중치"가 아니라 데이터로 수렴시킬 초기값이다. 감으로 켜지 말 것.

/** tail 판정 임계값 — errorScore 가 이 값 이상이어야 tail 후보 (env: OMK_TAIL_THRESHOLD) */
export const TAIL_THRESHOLD =
    Number(process.env.OMK_TAIL_THRESHOLD ?? '0.55');

/** 오류가능성(errorScore) 시작 점수 — 대부분 trunk 쪽으로 낮게 시작 */
export const ERROR_LIKELIHOOD_NEUTRAL = 0.30;

/** 오류가능성 시그널 가중치 (감점=모델이 잘함, 가점=틀리기 쉬움) */
export const ERROR_LIKELIHOOD_WEIGHTS = {
    /** 표준 알고리즘/교과서 패턴 — 실측상 단발 만점 → 라우팅 낭비 */
    TEXTBOOK_ALGO: -0.25,
    /** 매우 짧은/인사성 쿼리 */
    VERY_SHORT: -0.20,
    /** 주관 질문("네 생각은") — 검증 수단 없음 */
    SUBJECTIVE: -0.15,
    /** 다중 제약 동시충족 — 단발이 조건 일부 흘림 */
    MULTI_CONSTRAINT: 0.25,
    /** 검증가능 팩트 주장(버전·API·수치) — 실측 유일 교정 사례 유형 */
    VERIFIABLE_FACT: 0.20,
    /** novelty/OOD (프로젝트 고유어·비표준 스펙) — 교과서 밖에서만 틀림 */
    NOVELTY_OOD: 0.20,
    /**
     * 낮은 분류 신뢰도 — 모델도 헷갈림의 프록시.
     * 2026-07-18 judge 라벨 Q4 실측(n=66)으로 강등: fail 60.6% ≈ baseline 54.2%
     * (변별력 없음). 신호 자체는 계속 발동·적재해 후속 관측은 유지한다.
     */
    LOW_CONFIDENCE: 0.05,
    /** 정확 수치 계산 요구 */
    NUMERIC_EXACT: 0.10,
    /** 매우 짧음 길이 임계값 */
    VERY_SHORT_THRESHOLD: 20,
    /** 낮은 신뢰도 임계값 */
    LOW_CONFIDENCE_THRESHOLD: 0.5,
} as const;

/**
 * Tail 게이트 regex 패턴 — 인라인 금지(No-Hardcoding #6), 여기서 관리.
 * 축 A(오류예측)와 축 B(검증가능성)가 공유한다. 있는지만 보므로 숫자는 한 자리면 된다(`\d+` 는 숫자가 길게 이어진 글에서 느리다).
 * 차례로 나오는지 보는 것(`A.*B`)은 같은 까닭으로 `inOrder` 로 적는다.
 */
export const TAIL_GATE_PATTERNS = {
    // 축 A
    textbook_algo: /피보나치|정렬|이진\s?탐색|팰린드롬|괄호\s?검사|fizzbuzz|링크드\s?리스트|\bBFS\b|\bDFS\b|two\s?sum|해시맵|스택|큐/i,
    subjective: /어떻게\s?생각|네\s?의견|추천해\s?줘|조언|골라\s?줘|어때\??$/,
    multi_constraint: new RegExp(`${inOrder('(?:하되|한\\s?채|유지하(?:면서|되)|동시에|반드시)', '(?:그리고|또한|,|하고)')}|${inOrder('조건', '(?:모두|전부)')}`),
    verifiable_fact: /버전|version|\d\.\d|지원하(나|는가)|호환|출시|최신|스펙|정확히\s?몇|몇\s?개|얼마/i,
    novelty_ood: /우리\s?(프로젝트|코드|시스템)|이\s?(레포|코드베이스)|사내|커스텀|비표준|엣지\s?케이스/i,
    numeric_exact: /정확히|합계|총합|계산해|나머지|소수점|반올림/,
    // 축 B
    executable_produce: /함수|function|def\s|클래스|class\s|구현|작성해|짜줘|코드|스크립트|정규식|regex|쿼리|\bSQL\b/i,
    executable_pure_hint: /반환|리턴|return|입력|출력|테스트|검증|알고리즘|파싱|변환|계산/i,
    executable_exclude: /브라우저|프론트|배포|인프라|네트워크|파일\s?업로드|서버\s?설정|\bUI\b/i,
    factual_entity: /\b[A-Z][a-zA-Z0-9.+-]{2,}\b|\d\.\d|20\d\d년?/,
    factual_exclude: /내\s?생각|어떻게\s?생각|추천해|조언|의견/,
    decomposable: new RegExp(`비교|분석|조사|정리해|장단점|트레이드오프|영향|원인|${inOrder('왜\\s', '(?:는|한)가')}|각각|종합`),
    decomposable_multi: new RegExp(inOrder('(?:그리고|또한|더불어|,)', '(?:하되|하고|반면|대신)')),
} as const;

// ── Keyword Router 설정 ──────────────────────────────────────

/** 카테고리 직접 매칭 부스트 점수 (env: OMK_CATEGORY_BOOST) */
export const CATEGORY_BOOST =
    Number(process.env.OMK_CATEGORY_BOOST ?? '3');

/** 확장 키워드 감쇠 계수 (env: OMK_EXPANDED_DAMPING) */
export const EXPANDED_DAMPING =
    Number(process.env.OMK_EXPANDED_DAMPING ?? '0.3');

// Vector cache (L1.5) / embedding 인프라는 2026-05-19 제거됨.
// 사유: 단일 모델 환경에서 LLM classifier 자동 우회로 호출 0건 — dead code.
// 재도입 시: VECTOR_CACHE_* 환경변수 + embedding 모델 + LLMClient.embed() 복원 필요.
