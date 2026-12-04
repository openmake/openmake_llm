/**
 * 메인 채팅 시스템 프롬프트(services/chat-service/external-system-prompt)의 가변 영역(DYNAMIC BOUNDARY 뒤)에
 * 싣는 고정 지시문 — 웹 검색 grounding, 사용 중인 모델 안내, 기기 GPS 위치, 오케스트레이션 배정, 병렬 위임.
 *
 * 한국어는 한국어, 그 밖의 언어는 영어다. 같은 자리의 날짜·반환각·도구 능력 지시와 같은 규칙으로 고른다
 * (`chatDirectiveLocale`). 프롬프트 뼈대에 한국어가 섞이면 입력에 한국어가 조금만 있어도 답이 한국어로
 * 뒤집힌다(2026-09-14 영문 UI 한국어 혼입). 한국어 문구는 prefix 캐시를 위해 바이트 그대로 둔다.
 *
 * @module prompts/chat-turn-directives
 */

/** 이 모듈의 지시문 언어 — 한국어 외 판정 언어는 모두 영어 지시문을 받는다. */
export type ChatDirectiveLocale = 'ko' | 'en';

/**
 * 판정 언어 → 지시문 언어. 언어 값이 비면 한국어다(같은 자리의 다른 지시와 같다 — 실제 채팅은
 * language-resolver 가 늘 값을 채우므로 빈 값은 평가용 호출에서만 탄다).
 */
export function chatDirectiveLocale(langCode: string | undefined): ChatDirectiveLocale {
    return langCode && langCode !== 'ko' ? 'en' : 'ko';
}

const WEB_SEARCH_GROUNDING: Readonly<Record<ChatDirectiveLocale, string>> = {
    ko: '제공된 웹 검색 결과를 최우선 근거로 삼아 정확히 답변하세요. 검색 결과에 없는 사실'
        + '(특히 최신 인물·직위·날짜 등 시의성 정보)은 추측하지 말고, 확인되지 않으면 모른다고 답하세요.',
    en: 'Answer precisely, treating the provided web search results as your primary source. Do not guess facts '
        + 'that are not in the search results (especially time-sensitive information such as current people, '
        + 'positions, or dates); if you cannot confirm something, say that you do not know.',
};

/** 웹 검색 컨텍스트가 있는 턴의 grounding·반환각 지시. */
export function webSearchGroundingDirective(locale: ChatDirectiveLocale): string {
    return WEB_SEARCH_GROUNDING[locale];
}

/** 사용 중인 모델 안내 — 모델/provider 를 묻는 질문에 식별자를 그대로 답하게 한다. */
export function modelIdentityDirective(locale: ChatDirectiveLocale, modelId: string): string {
    return locale === 'ko'
        ? `[현재 사용 중인 모델: ${modelId}] 사용자가 모델/provider 정보를 묻는 경우 위 식별자를 그대로 알려주세요.`
        : `[Model in use: ${modelId}] If the user asks about the model or provider, tell them this identifier exactly as written.`;
}

/**
 * 기기 GPS 위치 안내. `hint` 는 통합(add-on)이 위치 안내 뒤에 잇는 문장(`userLocationHint`)으로,
 * 마지막 문장 앞에 그대로 끼운다.
 */
export function userLocationDirective(locale: ChatDirectiveLocale, lat: number, lng: number, hint: string): string {
    return locale === 'ko'
        ? `[사용자 현재 위치 — 기기 GPS] 위도 ${lat.toFixed(6)}, 경도 ${lng.toFixed(6)}. `
            + '"내 주변"·"근처"·"현재 위치" 류 질문은 이 좌표를 기준으로 답하세요. '
            + hint
            + '좌표 값 자체를 답변 본문에 나열하지는 마세요.'
        : `[User's current location — device GPS] Latitude ${lat.toFixed(6)}, longitude ${lng.toFixed(6)}. `
            + 'Answer "near me", "nearby", and "current location" questions relative to these coordinates. '
            + hint
            + 'Do not list the coordinate values themselves in the answer.';
}

/** 오케스트레이션 배정 가이드에서 위임 도구(delegate_agent_task)를 설명하는 절. */
export const DELEGATE_GUIDE_CLAUSE: Readonly<Record<ChatDirectiveLocale, string>> = {
    ko: 'delegate_agent_task 는 파일 산출·코드 실행이 필요할 때',
    en: 'delegate_agent_task when the work requires producing files or running code',
};

/**
 * 오케스트레이션 배정 가이드 — 도구별 설명 절(`clauses`, 같은 언어)을 한 문장으로 잇는다.
 * 절이 없을 때 '' 로 돌려주는 판단은 호출부(orchestration-dispatch)가 한다.
 */
export function orchestrationGuide(locale: ChatDirectiveLocale, clauses: readonly string[]): string {
    return locale === 'ko'
        ? '\n\n[오케스트레이션 배정]\n'
            + '- 이 턴에 제공된 오케스트레이션 도구는 사용자 요청 유형과 이미 일치한다고 판단되어 노출된 것입니다. '
            + '해당 도구가 다루는 작업이면 그 도구로 처리하고, 결과를 사용자에게 정리해 전달하세요.\n'
            + `- ${clauses.join(', ')} 사용합니다.\n`
            + '- 도구가 다루지 않는 요청이면 평소처럼 직접 답하세요.'
        : '\n\n[Orchestration assignment]\n'
            + '- The orchestration tools provided in this turn were exposed because they were judged to already match '
            + 'the type of the user\'s request. If the request is work that one of these tools handles, handle it with '
            + 'that tool and give the user an organized summary of the result.\n'
            + `- Use ${clauses.join(', ')}.\n`
            + '- If no tool covers the request, answer directly as usual.';
}

const SPAWN_GUIDE: Readonly<Record<ChatDirectiveLocale, string>> = {
    ko: '\n\n[병렬 위임]\n'
        + '- 이 요청은 독립 하위 작업 병렬 처리 의도로 판단됩니다. 서로 의존하지 않는 하위 작업 '
        + '2개 이상으로 나눌 수 있으면 spawn_agents 도구로 병렬 분담하세요 — 각 태스크는 '
        + '자기완결적으로 서술하고, 결과를 받은 뒤 직접 종합해 답하세요.\n'
        + '- 하위 작업으로 나눌 수 없는 순차 작업이면 평소처럼 직접 수행하세요.',
    en: '\n\n[Parallel delegation]\n'
        + '- This request was judged to ask for independent subtasks to be handled in parallel. If it can be split '
        + 'into two or more subtasks that do not depend on each other, divide them in parallel with the spawn_agents '
        + 'tool — describe each task so it is self-contained, and after receiving the results, combine them yourself '
        + 'into the answer.\n'
        + '- If it is sequential work that cannot be split into subtasks, do it directly as usual.',
};

/**
 * 병렬 위임(spawn_agents) 가이드 — SPAWN_INTENT_PATTERNS 매칭 턴에만 주입한다(상시 주입 금지).
 * 도구 description 의 보수적 경고가 과작동해 자발 채택이 0 이던 갭 보완: 병렬 의도가 명시된
 * 턴에는 "이 요청은 병렬 분담 대상"이라는 긍정 신호를 줘서 경고와 균형을 맞춘다.
 */
export function spawnPromptGuide(locale: ChatDirectiveLocale): string {
    return SPAWN_GUIDE[locale];
}
