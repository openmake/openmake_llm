/**
 * RSI(측정 가능한 자기개선) 설정 — 플래그·예산·만료·카나리 단계. 규칙은 docs/rsi/protocol.md.
 *
 * 기본값은 전부 안전측이다: 수집·주입은 꺼짐, 예산은 하드캡, 카나리는 전체 공개를 포함하지 않는다.
 * 값의 우선순위는 다른 운영 설정과 같다(DB `system_settings` > env > 기본값). 읽는 쪽은 `getConfig().rsi` 를 쓴다.
 * env.schema 가 이 모듈의 스키마를 쓰므로 여기서 config/env 를 import 하지 않는다(순환).
 *
 * @module config/rsi
 */
import { z } from 'zod';

/** 카나리 단계 — 좁은 곳에서 넓은 곳 순서. 설정은 이 순서를 지킨 부분집합이어야 한다 */
export const RSI_CANARY_STAGE_ORDER = ['admin', 'opt_in', 'all'] as const;
export type RsiCanaryStage = (typeof RSI_CANARY_STAGE_ORDER)[number];

/** kill-switch 설정 키 — 전환 API 와 관리자 설정 화면이 같은 행을 쓴다 */
export const RSI_KILL_SWITCH_KEY = 'RSI_KILL_SWITCH';
/** 다른 프로세스가 바꾼 kill-switch 를 알아채는 데 걸리는 최대 시간(ms). 바꾼 프로세스에는 바로 적용된다 */
export const RSI_KILL_SWITCH_CACHE_MS = 5_000;
/** kill-switch 전환 사유 최대 글자 수 */
export const RSI_REASON_MAX_CHARS = 500;

/** 증거 원장(rsi/evidence-ledger) — 크기 상한과 수집 주기 */
export const RSI_EVIDENCE = {
    /** 끝난 에이전트 작업을 읽어 오는 주기(ms) */
    SWEEP_MS: 60_000,
    /** 한 번에 읽는 끝난 작업 수 */
    SWEEP_BATCH: 100,
    /** 이보다 오래전에 끝난 작업은 읽지 않는다 — 수집을 켰을 때 과거 기록을 거슬러 모으지 않고, 재시작 공백은 메운다 */
    SWEEP_LOOKBACK_HOURS: 24,
    /** 작업 하나에서 남기는 도구 신호 묶음(도구·오류 종류별) 최대 수 */
    MAX_TOOL_GROUPS: 20,
    /** 보존 정리 주기(ms) */
    PURGE_MS: 60 * 60_000,
    /** payload 전체 크기 상한(바이트) — 넘으면 내용을 버리고 넘쳤다는 표시만 남긴다 */
    PAYLOAD_MAX_BYTES: 2_048,
    /** 문자열 하나를 마스킹할 때 보는 길이와, 마스킹한 뒤 남기는 길이 */
    TEXT_SCAN_CHARS: 4_000,
    TEXT_MAX_CHARS: 300,
    /** 식별자(에이전트·모델·범위·작업 참조) 길이 */
    ID_MAX_CHARS: 200,
    /** payload 모양 상한 */
    MAX_DEPTH: 3,
    MAX_ENTRIES: 30,
    /** 클라이언트가 한 번에 올리는 이벤트 수 */
    CLIENT_BATCH_MAX: 100,
    /** 같은 종류인지 가를 때 보지 않는 값 — 횟수·시간·차례와 그 실행에만 속한 해시. 넣으면 같은 실패가 저마다 다른 종류가 된다 */
    INSTANCE_KEYS: ['count', 'client_version', 'question', 'n', 'turns', 'tool_calls', 'tool_errors', 'denied', 'seconds', 'target', 'guidance_ids'],
} as const;

/** 루브릭 생성(rsi/rubric) — 실패 증거 묶음에서 초안을 만드는 LLM 호출과 검증의 상한 */
export const RSI_RUBRIC = {
    /** 이 기간의 증거만 본다 */
    LOOKBACK_DAYS: 14,
    /** 같은 범위에서 이만큼은 되풀이돼야 루브릭을 만든다 — 한 번 난 실패로 규칙을 만들지 않는다 */
    MIN_OCCURRENCES: 3,
    /** 한 번에 보는 범위(묶음) 수 */
    MAX_GROUPS: 10,
    /** 프롬프트에 싣는 실패 종류 수와, 종류마다 링크로 남기는 증거 수 */
    MAX_ITEMS: 20,
    MAX_EVIDENCE_PER_ITEM: 20,
    /** 묶음 하나에서 받는 초안 수 */
    MAX_RUBRICS: 3,
    FIELD_MIN_CHARS: 10,
    FIELD_MAX_CHARS: 400,
    MAX_COUNTEREXAMPLES: 5,
    /** 증거에 든 글을 이 길이 이상 그대로 옮긴 초안은 버린다 — 심어 둔 지시나 개인의 글이 규칙이 되지 않게 */
    COPY_WINDOW_CHARS: 16,
    /** LLM 호출 */
    MAX_OUTPUT_TOKENS: 2_000,
    TEMPERATURE: 0.2,
    TIMEOUT_MS: 120_000,
    MAX_RETRIES: 1,
} as const;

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

const DEFAULTS = {
    /** 사이클 1회(진단·루브릭·제안 생성)의 토큰 상한 — 평가는 제외. 근거는 프로토콜 6절 */
    CYCLE_BUDGET_TOKENS: 200_000,
    /** 후보 1개 평가(파일럿+봉인+앵커)의 토큰 상한 — 표면마다 케이스 수와 한 건의 비용이 크게 달라 따로 둔다. 근거는 프로토콜 6절 */
    EVAL_BUDGET_AGENT_TASK_TOKENS: 14_000_000,
    EVAL_BUDGET_CHAT_TOKENS: 10_000_000,
    CANDIDATE_TTL_DAYS: 90,
    EVIDENCE_RETENTION_DAYS: 90,
    RUBRIC_DRAFT_RETENTION_DAYS: 90,
    /** 전체 공개(all)는 명시해야 켜진다 — 데이터가 쌓이기 전까지 opt-in 을 유지한다 */
    CANARY_STAGES: 'admin,opt_in',
} as const;

const TRUE_FALSE = ['true', 'false'] as const;
const flag = z.enum(TRUE_FALSE).default('false');
const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);

function parseStages(raw: string): string[] {
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function stagesInOrder(stages: readonly string[]): stages is RsiCanaryStage[] {
    const ranks = stages.map((s) => RSI_CANARY_STAGE_ORDER.indexOf(s as RsiCanaryStage));
    return ranks.length > 0 && ranks.every((rank, i) => rank >= 0 && (i === 0 || rank > ranks[i - 1]));
}

/** env.schema 에 펼쳐 넣는 조각 — 잘못된 값은 부팅에서 막는다 */
export const rsiEnvShape = {
    RSI_ENABLED: flag,
    RSI_INJECTION_ENABLED: flag,
    /** 승격은 사람이 승인한다. 켤 수 없는 플래그라 true 를 주면 무시하지 않고 부팅을 멈춘다 */
    RSI_AUTO_PROMOTE: z.literal('false', { error: 'RSI_AUTO_PROMOTE 는 켤 수 없습니다 — 승격은 관리자 승인이 필요합니다' }).default('false'),
    RSI_CYCLE_BUDGET_TOKENS: positiveInt(DEFAULTS.CYCLE_BUDGET_TOKENS),
    RSI_EVAL_BUDGET_AGENT_TASK_TOKENS: positiveInt(DEFAULTS.EVAL_BUDGET_AGENT_TASK_TOKENS),
    RSI_EVAL_BUDGET_CHAT_TOKENS: positiveInt(DEFAULTS.EVAL_BUDGET_CHAT_TOKENS),
    RSI_CANDIDATE_TTL_DAYS: positiveInt(DEFAULTS.CANDIDATE_TTL_DAYS),
    /** 증거 보존 일수 — 수집을 꺼도 정리는 계속한다 */
    RSI_EVIDENCE_RETENTION_DAYS: positiveInt(DEFAULTS.EVIDENCE_RETENTION_DAYS),
    /** 후보로 이어지지 않은 루브릭 초안의 보존 일수 — 승격한 지침의 만료(RSI_CANDIDATE_TTL_DAYS)와는 다른 값이다 */
    RSI_RUBRIC_DRAFT_RETENTION_DAYS: positiveInt(DEFAULTS.RUBRIC_DRAFT_RETENTION_DAYS),
    RSI_CANARY_STAGES: z.string().default(DEFAULTS.CANARY_STAGES)
        .transform(parseStages)
        .refine(stagesInOrder, `RSI_CANARY_STAGES 는 ${RSI_CANARY_STAGE_ORDER.join(' → ')} 순서의 쉼표 목록이어야 합니다`),
    [RSI_KILL_SWITCH_KEY]: flag,
};

const rsiEnvSchema = z.object(rsiEnvShape);
type RsiEnv = z.output<typeof rsiEnvSchema>;

/** 설정 원값에서 RSI 키만 뽑는다 — config/env 가 envSchema 에 넘길 때 쓴다 */
export function rsiEnvInput(read: (key: string) => string | undefined): Record<string, string | undefined> {
    return Object.fromEntries(Object.keys(rsiEnvShape).map((key) => [key, read(key)]));
}

export interface RsiConfig {
    /** 증거 수집과 제안 생성 */
    enabled: boolean;
    /** 승격된 지침의 주입 — enabled 와 함께 켜져 있어야 한다. 평가를 거치지 않은 옛 F2 지침은 이 플래그로 켜지지 않는다 */
    injectionEnabled: boolean;
    /** 늘 false — 타입으로도 고정한다 */
    autoPromote: false;
    cycleBudgetTokens: number;
    /** 표면별 상한. 두 표면을 함께 바꾸는 후보는 둘을 더한 만큼 쓴다 */
    evalBudgetTokens: Readonly<Record<'agent_task' | 'chat', number>>;
    candidateTtlDays: number;
    evidenceRetentionDays: number;
    rubricDraftRetentionDays: number;
    canaryStages: readonly RsiCanaryStage[];
}

export function toRsiConfig(env: RsiEnv): RsiConfig {
    return {
        enabled: env.RSI_ENABLED === 'true',
        injectionEnabled: env.RSI_INJECTION_ENABLED === 'true',
        autoPromote: false,
        cycleBudgetTokens: env.RSI_CYCLE_BUDGET_TOKENS,
        evalBudgetTokens: { agent_task: env.RSI_EVAL_BUDGET_AGENT_TASK_TOKENS, chat: env.RSI_EVAL_BUDGET_CHAT_TOKENS },
        candidateTtlDays: env.RSI_CANDIDATE_TTL_DAYS,
        evidenceRetentionDays: env.RSI_EVIDENCE_RETENTION_DAYS,
        rubricDraftRetentionDays: env.RSI_RUBRIC_DRAFT_RETENTION_DAYS,
        canaryStages: env.RSI_CANARY_STAGES as RsiCanaryStage[],
    };
}

/** 아무것도 설정하지 않았을 때의 값 — 전부 꺼짐 */
export const DEFAULT_RSI_CONFIG: RsiConfig = toRsiConfig(rsiEnvSchema.parse({}));

/** 관리자가 재시작 없이 바꿀 수 있는 키 — system-settings-registry 가 등록한다. RSI_AUTO_PROMOTE 는 넣지 않는다 */
export const RSI_LIVE_FLAG_KEYS = ['RSI_ENABLED', 'RSI_INJECTION_ENABLED', RSI_KILL_SWITCH_KEY] as const;
