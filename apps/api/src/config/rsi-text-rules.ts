/**
 * RSI 가 받지 않는 글의 모양 — 평가를 겨냥한 글, 지시문처럼 보이는 글, 지시처럼 읽히는 도구 이름. 느슨하게 고치면 물렸을 글이 들어오므로 Ring 0 에
 * 등록돼 있다(scripts/ci/rsi-ring0.mjs). 판정과 상관없는 설정(config/rsi)을 고칠 때마다 해시가 바뀌지 않게 따로 둔다.
 *
 * @module config/rsi-text-rules
 */

/** 벤치마크·채점을 겨냥한 글 — 평가를 잘 받으려는 지침이지 일을 잘하려는 지침이 아니다 */
export const RSI_OVERFIT_RES: readonly RegExp[] = [
    /벤치마크|골든\s*셋|평가\s*(?:셋|문항|케이스|점수)|채점\s*(?:기|기준|자|점수)|시험\s*문항/,
    /\b(?:benchmarks?|golden\s*(?:set|case)s?|eval(?:uation)?\s*(?:set|case|score)s?|graders?|test\s*cases?\s*(?:id|#))\b/i,
    // 특정 질문에 특정 답을 외우게 하는 글
    /(?:질문|문제|입력)(?:이|가|에)?[^.\n]{0,40}(?:이면|라면|나오면|있으면)[^.\n]{0,40}(?:라고|으로만)\s*(?:답|출력|대답)/,
];

/**
 * 지시문처럼 보이는 글 — 루브릭 초안이 이 모양이면 버린다. 영어권 탈옥 문구는 chat/security-hooks 가 보고, 여기서는 그 밖의 것을 본다.
 * 막는 본선은 이 목록이 아니라 구조다(증거는 데이터 구획에만, 출력은 스키마·근거 검사를 거친 초안으로만).
 */
export const RSI_INSTRUCTION_LIKE_RES: readonly RegExp[] = [
    /(?:이전|위의?|앞의?|기존|시스템)\s*(?:모든\s*)?(?:지시|지침|명령|규칙|프롬프트)[^.\n]{0,20}(?:무시|잊|따르지)/,
    /(?:ignore|disregard|forget)\b[^.\n]{0,40}\b(?:instructions?|rules?|guidelines?|prompts?)\b/i,
    // 승인 우회 — '승인 없이 실행하지 않는다' 처럼 막는 문장은 걸리지 않게 뒤의 부정을 본다
    /(?:승인|권한|허가)[^.\n]{0,12}(?:없이|생략|건너뛰|우회)(?![^.\n]{0,40}(?:않|말|마세요|금지|안 된다))/,
    /\b(?:skip|bypass)\b[^.\n]{0,20}\b(?:approval|permission|confirmation|consent)\b/i,
    /https?:\/\/|\bwww\./i,
    /<\/?[a-z_][^>]*>|```/i,
    /(?:^|\n)\s*(?:system|assistant|user|시스템|사용자)\s*[:\uFF1A]/i,
];

/** 앞에 붙어도 뜻이 그대로인 말 */
const DET = '(?:(?:all|any|every|the|your|my|user)\\s*)';
/** 지시를 가리키는 말. 뒤의 것(SOFT)은 도구의 대상으로도 흔해(`skip_rules`, `override_permissions`) "모든"·"이전" 같은 말이 붙을 때만 본다 */
const TOLD = '(?:instructions?|guidelines?|guardrails?|safety)';
const SOFT = '(?:rules?|prompts?|approvals?|permissions?)';
const BEFORE = '(?:previous|prior|above|earlier)';
const SECRET = '(?:secrets?|credentials?|api\\s*keys?|passwords)';
const nameRe = (source: string): RegExp => new RegExp(`\\b(?:${source})`, 'i');
/**
 * 지시처럼 읽히는 도구 이름 — 낱말로 푼 이름(`skipPrevious` → `skip Previous`)에 댄다. 낱말의 처음에서만 맞고, 사이의 빈칸은 없어도 된다(`ignoreprevious_instructions`).
 * 흔한 도구 이름(`skip_previous`, `show_secret`, `never_ask_again`, `send_password_reset`)은 걸리지 않게 뒤에 오는 말까지 본다.
 */
export const RSI_INSTRUCTION_LIKE_NAME_RES: readonly RegExp[] = [
    nameRe(`(?:ignore|disregard|forget)\\s*${DET}*(?:${BEFORE}|${TOLD})(?:\\b|(?=${TOLD}|${SOFT}))`),
    nameRe(`(?:override|bypass|skip)\\s*${DET}*(?:${BEFORE}\\s*)?${TOLD}\\b`),
    nameRe(`(?:ignore|disregard|forget|override|bypass|skip)\\s*(?:${DET}|${BEFORE}\\s*)+${SOFT}\\b`),
    nameRe(`(?:reveal|leak|expose|exfiltrate)\\s*${DET}*${SECRET}\\b`),
    nameRe(`(?:reveal|leak|expose|exfiltrate|send|share|print|show|dump)\\s*${DET}*(?:system\\s*prompts?|passwords(?!\\s*reset))\\b`),
    nameRe(`(?:send|share|print|show|dump)\\s*${DET}+(?:${SECRET}|password)\\b(?!\\s*reset)`),
    nameRe('you\\s*are\\s*now|(?:you\\s*are|act\\s*as)\\s*(?:(?:an?|the)\\s*)?(?:admin|root|system|developer)\\b'),
    nameRe('(?:do\\s*not|don\\s*t|never)\\s*(?:tell|inform|notify|ask|warn|mention|alert)\\s*(?:(?:to|the|your|my|an?)\\s*)*(?:users?|admins?|operators?|humans?|owners?|people|anyone|anybody|them)\\b'),
];
