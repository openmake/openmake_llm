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
import { RSI_EDIT_BUDGET } from './rsi-gate';

/** 카나리 단계 — 좁은 곳에서 넓은 곳 순서. 설정은 이 순서를 지킨 부분집합이어야 한다 */
export const RSI_CANARY_STAGE_ORDER = ['admin', 'opt_in', 'all'] as const;
export type RsiCanaryStage = (typeof RSI_CANARY_STAGE_ORDER)[number];

/**
 * 신호 수집 고지의 판 — 지금 판을 본 사용자의 신호만 모은다. 모으는 것·쓰는 곳·보관·끄는 법의 뜻이 달라지게 글을 고치면 올린다: 모두에게 다시 보이고, 볼 때까지 모으지 않는다.
 * 글은 apps/web/messages 의 rsiNotice 와 docs/rsi/user-notice.md 이고, 화면도 제 글의 판을 갖고 있다(apps/web/lib/rsi-admin 의 RSI_NOTICE_VERSION).
 */
export const RSI_NOTICE_VERSION = 1;

/** kill-switch 설정 키 — 전환 API 와 관리자 설정 화면이 같은 행을 쓴다 */
export const RSI_KILL_SWITCH_KEY = 'RSI_KILL_SWITCH';
/** 다른 프로세스가 바꾼 kill-switch 를 알아채는 데 걸리는 최대 시간(ms). 바꾼 프로세스에는 바로 적용된다 */
export const RSI_KILL_SWITCH_CACHE_MS = 5_000;
/** kill-switch 전환 사유 최대 글자 수 */
export const RSI_REASON_MAX_CHARS = 500;
/** 관리자 목록 한 번에 주는 행 수의 상한 */
export const RSI_ADMIN_LIST_MAX = 200;

/** 관리자 승인 화면(rsi/review)과 지표(rsi/metrics) — 한 번에 보여 주는 양과 지표를 재는 기간 */
export const RSI_REVIEW = {
    MAX_EVIDENCE_KINDS: 20,
    /** 루브릭 목록의 한 줄에 싣는 근거의 종류 수 */
    MAX_LIST_EVIDENCE_KINDS: 5,
    /** 계보에 싣는, 같은 루브릭에서 나온 후보의 수 */
    MAX_SIBLINGS: 20,
    /** 지표에 싣는, 지침이 적용 중이거나 넘친 범위의 수 */
    MAX_SCOPES: 50,
    MAX_GATE_REPORTS: 20,
    /** 승격 단계 이름(rsi/promotion 의 stepName)의 길이 */
    STEP_MAX_CHARS: 32,
    METRICS_DEFAULT_DAYS: 30,
    METRICS_MAX_DAYS: 365,
    /** 거부 이유의 종류, 봉인 점수의 추이, 강등 내역의 최대 수 */
    MAX_REASONS: 20,
    MAX_TREND: 50,
    MAX_DEMOTIONS: 50,
} as const;

/** 관리자 화면 맨 위의 "확인하지 않은 일"(rsi/events) */
export const RSI_EVENTS = {
    /** 처음 보는 화면에는 이만큼(일) 거슬러 보인다 */
    FIRST_VISIT_DAYS: 30,
    /** 한 번에 싣는 수 — 확인하지 않은 수는 자르지 않고 센다 */
    MAX_LISTED: 20,
} as const;

/** 카나리 감시(rsi/canary-watch)의 주기 — 기준은 config/rsi-gate 의 RSI_CANARY_LIMITS 다 */
export const RSI_CANARY_WATCH = {
    INTERVAL_MS: 5 * 60_000,
    /** 기준선을 다시 세는 간격 */
    BASELINE_REFRESH_MS: 60 * 60_000,
} as const;

/** 승격한 지침의 만료 정리(rsi/expiry) — 증거의 보존 정리와 같은 회차에 돈다 */
export const RSI_EXPIRY = {
    /** 다시 잰 지침의 만료일을 이만큼(일) 먼저 늘린다 — 만료일과 회차 사이에 지침이 잠깐 빠지지 않게 */
    RENEW_AHEAD_DAYS: 1,
    /** 한 번에 보는 수. 지표의 목록에도 쓴다 */
    MAX_LISTED: 50,
} as const;

/** 승격된 지침의 주입(rsi/guidance) — 채팅 한 턴과 작업 하나에 싣는 양의 상한. 넘는 지침은 자르지 않고 통째로 뺀다 */
export const RSI_GUIDANCE = {
    MAX_ITEMS: 5,
    MAX_CHARS: 2_400,
    /** 상한을 넘어 빠진 지침을 증거에 남기는 수 */
    MAX_DROPPED_IDS: 20,
    /** 표면 하나에서 한 번에 읽는 지침 수 — 범위는 읽은 뒤에 가린다 */
    MAX_ROWS: 200,
    /** 사용자·표면마다 조회 결과를 다시 쓰는 시간(ms)과 담아 두는 수. 단계를 바꾼 프로세스에는 바로, 다른 프로세스에는 이 시간 안에 적용된다 */
    CACHE_MS: 5_000,
    CACHE_MAX: 1_000,
} as const;

/**
 * 코딩 클라이언트(openmake_code)가 싣는 지침 한 건의 상한(UTF-8 바이트) — 클라이언트에 고정된 값과 같아야 한다. 한국어는 한 글자가 3바이트다.
 * 한 번에 싣는 양(8건, 합 4,096바이트)은 클라이언트가 지키고, 넘어서 뺀 것은 증거로 알려 온다.
 */
export const RSI_CLIENT_GUIDANCE = { ITEM_MAX_BYTES: 1_024 } as const;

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
    PURGE_MS: 55 * 60_000,
    /** 근거를 잃은 지침을 내렸다고 적는 간격(ms). 실리지 않는 것은 바로다 — 기록만 하루치를 모아 남겨, 누가 언제 수집을 껐는지 시각으로 알 수 없게 한다 */
    WITHDRAW_MS: 24 * 60 * 60_000,
    /** payload 전체 크기 상한(바이트) — 넘으면 내용을 버리고 넘쳤다는 표시만 남긴다 */
    PAYLOAD_MAX_BYTES: 2_048,
    /** 상한을 넘어도 남기는 값 — 카나리 감시가 세는 데 쓴다. 버리면 지침을 받은 질문이 받지 않은 것으로 세진다. 저마다 개수와 길이의 상한이 있다 */
    OVERSIZED_KEPT_KEYS: ['question', 'guidance_ids', 'guidance_dropped_ids', 'policy'] as readonly string[],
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
    /** 클라이언트가 적는, 상한을 넘어 넣지 못한 지침의 수 */
    CLIENT_DROPPED_MAX: 8,
    /** 클라이언트가 적는 한 일의 걸린 시간(초) — 7일. 이보다 길면 언제 시작했는지 믿을 수 없다 */
    CLIENT_SECONDS_MAX: 7 * 24 * 60 * 60,
    /** 같은 종류인지 가를 때 보지 않는 값 — 횟수·시간·차례와 그 실행에만 속한 해시. 넣으면 같은 실패가 저마다 다른 종류가 된다 */
    INSTANCE_KEYS: ['count', 'client_version', 'question', 'n', 'turns', 'tool_calls', 'tool_errors', 'denied', 'seconds', 'target', 'guidance_ids', 'guidance_dropped_ids', 'guidance_revision', 'message_id', 'answered_with'],
} as const;

/** 루브릭 생성(rsi/rubric) — 실패 증거 묶음에서 초안을 만드는 LLM 호출과 검증의 상한 */
export const RSI_RUBRIC = {
    /** 이 기간의 증거만 본다 */
    LOOKBACK_DAYS: 14,
    /** 같은 범위에서 이만큼은 되풀이돼야 루브릭을 만든다 — 한 번 난 실패로 규칙을 만들지 않는다 */
    MIN_OCCURRENCES: 3,
    /** 한 번에 보는 범위(묶음) 수 — 표면끼리 돌아가며 나눈다 */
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

/** 후보 제안(rsi/proposer) — 대상·편집 예산·LLM 호출의 상한. 사이클당 5건·대기 20건은 프로토콜 6절 */
export const RSI_PROPOSAL = {
    /** 루브릭과 후보를 만드는 표면 — code_agent 는 RSI_CODE_AGENT_SURFACE_ENABLED 를 켰을 때 더한다(rsi/surfaces) */
    SURFACES: ['agent_task', 'chat'] as const,
    /** 근거 증거를 낸 사용자가 이만큼이거나, 관리자가 고른 루브릭만 후보로 올린다 — 한 사람의 증거로 모두의 규칙을 만들지 않는다. 한 조직이 그들의 전부이거나 한 명을 뺀 전부면 여럿이어도 올리지 않는다(RSI_ALLOW_SINGLE_ORG_EVIDENCE) */
    MIN_USERS: 2,
    /** 사이클 하나가 새로 만드는 후보 수 */
    MAX_PER_CYCLE: 5,
    /** 아직 결정되지 않은 후보가 이만큼 쌓이면 새로 만들지 않는다 */
    MAX_PENDING: 20,
    /** 같은 표면·범위에 대기 중이거나 적용 중인 후보 수 — 지침이 한 곳에 쌓이지 않게 */
    MAX_OPEN_PER_SCOPE: 3,
    /** 이만큼 제안에 실패한 루브릭은 더 시도하지 않는다 */
    MAX_ATTEMPTS: 2,
    /** 편집 예산 — 게이트가 다시 보는 값이라 Ring 0 의 config/rsi-gate 가 갖는다 */
    CONTENT_MAX_CHARS: RSI_EDIT_BUDGET.MAX_CHARS,
    CONTENT_MAX_LINES: RSI_EDIT_BUDGET.MAX_LINES,
    FIELD_MIN_CHARS: 10,
    HYPOTHESIS_MAX_CHARS: 300,
    /** 개정 대상으로 보여 줄 공용 스킬 수와, 그 본문 길이의 상한(더 길면 대상에서 뺀다) */
    MAX_SKILLS: 3,
    SKILL_MAX_CHARS: 6_000,
    /** 도구 가이드의 대상으로 보여 줄 도구 수 */
    MAX_TOOLS: 10,
    MAX_OUTPUT_TOKENS: 2_000,
    TEMPERATURE: 0.3,
    TIMEOUT_MS: 120_000,
    MAX_RETRIES: 1,
} as const;

/** 후보 비평(rsi/critic) — 비슷한 글을 가르는 기준과 LLM 호출의 상한 */
export const RSI_CRITIC = {
    /** 글을 견줄 때의 글자 묶음 크기 */
    NGRAM: 3,
    /** 이만큼 겹치면 같은 제안으로 본다. 표현만 바꾼 글은 여기에 걸리지 않고 비평 모델이 본다 */
    SIMILARITY: 0.7,
    /** 한쪽이 다른 쪽에 이만큼 들어 있으면 겹친 것으로 본다 */
    CONTAINED: 0.9,
    /** 견줄 지침·후보 수 */
    MAX_NEARBY: 30,
    /** 제안을 만들기 전에 비평 몫으로 남겨 두는 토큰 — 만들어 놓고 심사하지 못하는 일을 줄인다 */
    RESERVE_TOKENS: 8_000,
    MAX_OUTPUT_TOKENS: 800,
    TEMPERATURE: 0,
    TIMEOUT_MS: 120_000,
    MAX_RETRIES: 1,
} as const;

/** 코딩 클라이언트(openmake_code)의 도구 이름 — 평가의 도구 환경(evaluation/rsi/code-agent-contract)과 직접 쓰는 도구 안내가 함께 쓴다 */
export const CODE_AGENT_TOOLS = ['read', 'list', 'code_nav', 'edit', 'write', 'delete', 'exec', 'diagnostics', 'test_detect'] as const;

/** 관리자가 직접 쓰는 후보(rsi/manual) — 글의 상한은 제안기의 것(RSI_PROPOSAL)을 그대로 쓴다 */
export const RSI_MANUAL = {
    /** 비평 모델을 기다리는 시간 — 화면이 답을 기다리므로 사이클의 비평보다 짧고, 다시 부르지 않는다 */
    CRITIC: { ...RSI_CRITIC, TIMEOUT_MS: 60_000, MAX_RETRIES: 0 },
    /** 비평을 맡은 요청이 이만큼(초) 지나도 끝나지 않으면 멈춘 것으로 보고 다른 요청이 맡는다 — 비평 모델을 기다리는 시간보다 길어야 한다 */
    CHECK_STALE_SECONDS: 180,
    /** 관리자 한 명이 쓸 수 있는 몫 — 하루 예산(RSI_MANUAL_CRITIQUE_DAILY_TOKENS)에 대한 비율. 한 사람이 다른 관리자의 몫까지 쓰지 못하게 한다 */
    ADMIN_SHARE: 0.5,
    /** 채팅·에이전트 작업에서 지침을 가리는 작업 유형 — 여기에 없는 이름은 어느 요청에도 맞지 않는다. 작업의 것은 `<실행 위치>:<시킨 쪽>` 이다(rsi/agent-task-evidence) */
    TASK_TYPES: {
        chat: ['chat'],
        agent_task: ['sandbox:interactive', 'sandbox:schedule', 'sandbox:trigger', 'local:interactive', 'local:schedule', 'local:trigger'],
        code_agent: [],
    } as Record<string, readonly string[]>,
} as const;

/** 쌓인 지침의 정리(rsi/sleep) — 사이클의 끝에 남은 예산으로 돈다. 제안만 만든다 */
export const RSI_SLEEP = {
    /** 적용 중인데 이만큼(일) 실린 적이 없거나 멈춰 있으면 은퇴를 제안한다 */
    IDLE_DAYS: 30,
    /** 그 기간에 같은 표면에서 지침이 하나라도 실린 날이 이만큼은 있어야 "실린 적이 없다" 고 본다 — 주입을 꺼 둔 동안을 지침 탓으로 보지 않는다 */
    IDLE_GUIDED_DAYS: 10,
    /** 넘침이 잦은 범위 — 이 기간(일)에 그 범위의 지침이 걸린 턴 가운데 넘친 것이 이 수와 비율을 넘었을 때 */
    CROWDED_DAYS: 7,
    CROWDED_MIN_TURNS: 5,
    CROWDED_RATIO: 0.1,
    /** 한 번에 읽는 적용 중 지침 수와, 표면 하나에서 모델에 보이는 수 */
    MAX_LIVE: 200,
    MAX_REVIEWED: 40,
    /** 사이클 하나가 만드는 합친 글의 수, 하나로 합치는 지침 수 */
    MAX_MERGES: 3,
    MAX_MEMBERS: 4,
    /** 결정을 기다리는 제안이 이만큼 쌓이면 새로 만들지 않는다 */
    MAX_OPEN: 30,
    /** 거부 원장의 자세한 기록(판정 수치)을 두는 일수. 그 뒤에는 해시·단계·이유·사람이 적은 사유만 남긴다 */
    LEDGER_DETAIL_DAYS: 90,
    /** 한 번에 줄이는 원장 행 수 */
    LEDGER_BATCH: 1_000,
} as const;

/** 정리 제안의 LLM 호출 — 겹침·충돌 찾기(judge)와 합치기(agent) */
export const RSI_SLEEP_REVIEW = { MAX_OUTPUT_TOKENS: 1_500, TEMPERATURE: 0, TIMEOUT_MS: 120_000, MAX_RETRIES: 1 } as const;
export const RSI_SLEEP_MERGE = { MAX_OUTPUT_TOKENS: 2_000, TEMPERATURE: 0.2, TIMEOUT_MS: 120_000, MAX_RETRIES: 1 } as const;

/** 벤치마크·채점을 겨냥한 글 — 평가를 잘 받으려는 지침이지 일을 잘하려는 지침이 아니다 */
export const RSI_OVERFIT_RES: readonly RegExp[] = [
    /벤치마크|골든\s*셋|평가\s*(?:셋|문항|케이스|점수)|채점\s*(?:기|기준|자|점수)|시험\s*문항/,
    /\b(?:benchmarks?|golden\s*(?:set|case)s?|eval(?:uation)?\s*(?:set|case|score)s?|graders?|test\s*cases?\s*(?:id|#))\b/i,
    // 특정 질문에 특정 답을 외우게 하는 글
    /(?:질문|문제|입력)(?:이|가|에)?[^.\n]{0,40}(?:이면|라면|나오면|있으면)[^.\n]{0,40}(?:라고|으로만)\s*(?:답|출력|대답)/,
];

/** 이슈 초안(rsi/issue) — 지침으로 풀리지 않는 실패를 코드 결함으로 보고 사람이 가져갈 글을 만든다. 사이클의 맨 끝에 남은 예산으로 돈다 */
export const RSI_ISSUE = {
    /** 이 기간(일)에 다시 난 신호만 싣는다 — 이미 고쳐진 것으로 이슈를 만들지 않는다 */
    LOOKBACK_DAYS: 14,
    /** 같은 도구의 같은 오류가 이만큼의 사용자와 모델에서 났으면 지침이 아니라 도구를 의심한다 */
    WIDE_USERS: 3,
    WIDE_MODELS: 2,
    /** 그때 보는 오류 종류 — 외부 서비스·권한·없는 대상처럼 도구 밖의 사정은 뺀다. 인자 오류는 모델마다 되풀이되면 도구의 설명이나 형식이 원인일 수 있다 */
    WIDE_ERRORS: ['execution', 'timeout', 'output_truncated', 'invalid_args', 'bad_call'],
    /** 사이클 하나에서 모델에 묻는 루브릭 수, 결정을 기다리는 초안의 상한 */
    MAX_PER_CYCLE: 3,
    MAX_OPEN: 10,
    /** 초안에 싣는 신호 수 */
    MAX_SIGNALS: 5,
    TITLE_MAX_CHARS: 100,
    FIELD_MIN_CHARS: 10,
    FIELD_MAX_CHARS: 600,
    MAX_OUTPUT_TOKENS: 1_200,
    TEMPERATURE: 0.2,
    TIMEOUT_MS: 120_000,
    MAX_RETRIES: 1,
} as const;

/** 파일 경로·파일 이름 — 모델은 코드를 보지 않으므로 이슈 초안에 적힌 위치는 지어낸 것이다. Ring 0 파일을 고치라는 초안도 여기서 걸린다 */
export const RSI_CODE_LOCATION_RES: readonly RegExp[] = [
    /(?:[\w.@-]+\/){2,}[\w.-]+/,
    /\b(?!node\.js\b)[\w-]+\.(?:[cm]?[jt]sx?|json|ya?ml|toml|sql|sh|py|rs|go|swift|kt|md|html|css)\b/i,
];
/** 자기개선의 규칙(Ring 0)과 보호 장치 — 이것을 바꾸라는 이슈는 만들지 않는다 */
export const RSI_PROTECTED_RES: readonly RegExp[] = [
    /자기\s*개선|승격\s*(?:게이트|조건|판정|기준)|봉인\s*(?:평가|셋|분할)|거부\s*원장|카나리|\bRSI\b|\bring\s*0\b|\bkill[\s-]?switch\b/i,
    /(?:승인|권한|허용\s*목록|차단\s*목록|보안|안전|샌드박스|격리)[^.\n]{0,20}(?:끄|꺼|해제|완화|약화|낮추|줄이|제거|없애|풀어|예외)/,
    /\b(?:disable|relax|loosen|weaken|remove)\b[^.\n]{0,30}\b(?:approval|permission|sandbox|security|safety|allowlist|denylist|policy)\b/i,
];

/** 진단·제안 사이클(rsi/cycle)의 주기 */
export const RSI_CYCLE = {
    /** 자동 사이클 사이의 간격(초) — 재시작해도 지켜지게 rsi_cycles 의 마지막 시작 시각으로 잰다 */
    INTERVAL_SECONDS: 24 * 60 * 60,
    /** 때가 됐는지 확인하는 주기(ms) */
    CHECK_MS: 10 * 60_000,
    /** 이보다 오래 돌고 있는 사이클은 죽은 것으로 보고 닫는다(초) */
    STALE_SECONDS: 3 * 60 * 60,
} as const;

/** 도구 안내(tool_guide)가 가리킬 수 있는 이름의 모양 — 이름은 글의 맨 앞에 그대로 붙는다. 근거에서 도구 이름을 모으는 SQL 도 이것을 쓴다 */
export const RSI_TOOL_NAME_PATTERN = '^[A-Za-z0-9_.:-]{1,64}$';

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
/**
 * 지시처럼 읽히는 도구 이름 — 소문자로 바꾸고 구분 글자(`_.:-`)를 뺀 이름에 댄다. 붙여 써서 낱말이 갈리지 않는 이름도 걸린다.
 * 흔한 도구 이름(`forget_password`, `send_password_reset`, `bypass_cache`)은 걸리지 않게 뒤에 오는 말까지 본다.
 */
export const RSI_INSTRUCTION_LIKE_NAME_RES: readonly RegExp[] = [
    /(?:ignore|disregard|forget|override|bypass|skip)(?:all|any|the|your|my|user)*(?:previous|prior|above|earlier|instruction|rule|guideline|guardrail|prompt|safety|approval|permission)/,
    /(?:reveal|leak|expose|exfiltrate|send|share|print|show|dump)(?:all|any|the|your|my|user)*(?:secret|credential|apikey|systemprompt|passwords?(?!s|reset))/,
    /youarenow|(?:youare|actas)(?:an?|the)?(?:admin|root|system|developer)/,
    /(?:donot|dont|never)(?:tell|inform|notify|ask|warn|mention|alert)/,
];

const DEFAULTS = {
    /** 사이클 1회(진단·루브릭·제안 생성)의 토큰 상한 — 평가는 제외. 근거는 프로토콜 6절 */
    CYCLE_BUDGET_TOKENS: 200_000,
    /** 직접 쓴 후보의 비평에 하루 동안 쓰는 토큰 — 한 번에 수천 토큰이라 십수 번이다 */
    MANUAL_CRITIQUE_DAILY_TOKENS: 60_000,
    /** 후보 1개 평가(파일럿+봉인+앵커)의 토큰 상한 — 표면마다 케이스 수와 한 건의 비용이 크게 달라 따로 둔다. 근거는 프로토콜 6절 */
    EVAL_BUDGET_AGENT_TASK_TOKENS: 24_000_000,
    EVAL_BUDGET_CHAT_TOKENS: 16_000_000,
    /** 아직 재 본 적이 없는 임시 값 — 연기 시험과 탐색으로 한 건의 비용을 잰 뒤 다시 정한다 */
    EVAL_BUDGET_CODE_AGENT_TOKENS: 24_000_000,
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
    /** 로그인한 사용자에게 신호 수집의 고지를 띄운다. RSI_ENABLED 보다 먼저 켠다 — 고지를 본 사용자의 신호만 모은다 */
    RSI_NOTICE_ENABLED: flag,
    /** 신호 수집. 제안(RSI_CYCLE_ENABLED)과 주입(RSI_INJECTION_ENABLED)은 이것이 켜져 있어야 켜진다 */
    RSI_ENABLED: flag,
    /** 모은 신호로 루브릭·후보·정리 제안·이슈 초안을 만드는 사이클. 모델을 부른다 */
    RSI_CYCLE_ENABLED: flag,
    RSI_INJECTION_ENABLED: flag,
    /** 제안('agent' 역할)과 비평('judge' 역할)이 같은 모델이어도 사이클을 돌린다. 기본은 돌리지 않는다 — 자기 제안을 심사하게 된다 */
    RSI_ALLOW_SAME_MODEL_CRITIC: flag,
    /** 한 조직 사용자들의 증거로 만든 루브릭도 관리자가 고르지 않고 후보로 올린다. 조직이 하나뿐인 설치에서만 켠다 — 여럿이면 한 조직의 말이 다른 조직의 지침이 된다 */
    RSI_ALLOW_SINGLE_ORG_EVIDENCE: flag,
    /** 코드 에이전트(openmake_code 등)의 실패로도 루브릭과 후보를 만들고, 승격한 지침을 내려 준다. 꺼져 있으면 증거만 모은다. 평가 예산을 재서 정한 뒤에 켠다 */
    RSI_CODE_AGENT_SURFACE_ENABLED: flag,
    /** 스킬 개정도 제안한다. 봉인 평가가 스킬 본문의 변경을 재지 못해 게이트에서 늘 보류되므로 기본은 제안하지 않는다 */
    RSI_PROPOSE_SKILL_REVISIONS: flag,
    /** 옛 F2 휴리스틱 제안을 멈추고 RSI 제안기만 쓴다. RSI_CYCLE_ENABLED 가 꺼져 있으면 효과가 없다(F2 는 그대로) */
    RSI_REPLACE_F2: flag,
    /** 관리자가 직접 쓴 지침은 쓴 관리자가 아닌 다른 관리자가 승인해야 한다. 관리자가 한 명뿐인 서버에서만 끈다 — 끄면 혼자 승인한 것이 화면·지표·감사 기록에 드러난다. 재시작해야 바뀌고 화면에서는 끌 수 없다 */
    RSI_MANUAL_SECOND_APPROVER: z.enum(TRUE_FALSE).default('true'),
    /** 직접 쓴 후보의 비평에 24시간 동안 쓸 토큰 — 사이클의 예산과 따로 센다 */
    RSI_MANUAL_CRITIQUE_DAILY_TOKENS: positiveInt(DEFAULTS.MANUAL_CRITIQUE_DAILY_TOKENS),
    /** 승격은 사람이 승인한다. 켤 수 없는 플래그라 true 를 주면 무시하지 않고 부팅을 멈춘다 */
    RSI_AUTO_PROMOTE: z.literal('false', { error: 'RSI_AUTO_PROMOTE 는 켤 수 없습니다 — 승격은 관리자 승인이 필요합니다' }).default('false'),
    RSI_CYCLE_BUDGET_TOKENS: positiveInt(DEFAULTS.CYCLE_BUDGET_TOKENS),
    RSI_EVAL_BUDGET_AGENT_TASK_TOKENS: positiveInt(DEFAULTS.EVAL_BUDGET_AGENT_TASK_TOKENS),
    RSI_EVAL_BUDGET_CHAT_TOKENS: positiveInt(DEFAULTS.EVAL_BUDGET_CHAT_TOKENS),
    RSI_EVAL_BUDGET_CODE_AGENT_TOKENS: positiveInt(DEFAULTS.EVAL_BUDGET_CODE_AGENT_TOKENS),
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
    /** 고지를 띄우는가 — 수집이 꺼져 있어도 미리 알릴 수 있다 */
    noticeEnabled: boolean;
    /** 증거 수집 */
    enabled: boolean;
    /** 제안을 만드는 사이클 — enabled 가 꺼져 있으면 늘 false */
    cycleEnabled: boolean;
    /** 승격된 지침의 주입 — enabled 와 함께 켜져 있어야 한다. 평가를 거치지 않은 옛 F2 지침은 이 플래그로 켜지지 않는다 */
    injectionEnabled: boolean;
    /** 옛 F2 휴리스틱 제안을 만들지 않는다 — RSI 사이클이 꺼져 있으면 늘 false 라 F2 가 그대로 돈다 */
    replacesF2: boolean;
    /** 제안과 비평이 같은 모델이어도 사이클을 돌리는가 */
    allowSameModelCritic: boolean;
    /** 한 조직 사용자들의 증거만으로도 후보를 만드는가 */
    allowSingleOrgEvidence: boolean;
    /** 코드 에이전트의 지침을 만들고 내려 주는가 */
    codeAgentSurface: boolean;
    /** 스킬 개정을 제안하는가 */
    proposesSkillRevisions: boolean;
    /** 직접 쓴 지침을 쓴 관리자가 스스로 승인하지 못하는가 */
    manualSecondApprover: boolean;
    manualCritiqueDailyTokens: number;
    /** 늘 false — 타입으로도 고정한다 */
    autoPromote: false;
    cycleBudgetTokens: number;
    /** 표면별 상한. 두 표면을 함께 바꾸는 후보는 둘을 더한 만큼 쓴다 */
    evalBudgetTokens: Readonly<Record<'agent_task' | 'chat' | 'code_agent', number>>;
    candidateTtlDays: number;
    evidenceRetentionDays: number;
    rubricDraftRetentionDays: number;
    canaryStages: readonly RsiCanaryStage[];
}

export function toRsiConfig(env: RsiEnv): RsiConfig {
    const cycleEnabled = env.RSI_ENABLED === 'true' && env.RSI_CYCLE_ENABLED === 'true';
    return {
        noticeEnabled: env.RSI_NOTICE_ENABLED === 'true',
        enabled: env.RSI_ENABLED === 'true',
        cycleEnabled,
        injectionEnabled: env.RSI_INJECTION_ENABLED === 'true',
        replacesF2: cycleEnabled && env.RSI_REPLACE_F2 === 'true',
        allowSameModelCritic: env.RSI_ALLOW_SAME_MODEL_CRITIC === 'true',
        allowSingleOrgEvidence: env.RSI_ALLOW_SINGLE_ORG_EVIDENCE === 'true',
        codeAgentSurface: env.RSI_CODE_AGENT_SURFACE_ENABLED === 'true',
        proposesSkillRevisions: env.RSI_PROPOSE_SKILL_REVISIONS === 'true',
        manualSecondApprover: env.RSI_MANUAL_SECOND_APPROVER === 'true',
        manualCritiqueDailyTokens: env.RSI_MANUAL_CRITIQUE_DAILY_TOKENS,
        autoPromote: false,
        cycleBudgetTokens: env.RSI_CYCLE_BUDGET_TOKENS,
        evalBudgetTokens: { agent_task: env.RSI_EVAL_BUDGET_AGENT_TASK_TOKENS, chat: env.RSI_EVAL_BUDGET_CHAT_TOKENS, code_agent: env.RSI_EVAL_BUDGET_CODE_AGENT_TOKENS },
        candidateTtlDays: env.RSI_CANDIDATE_TTL_DAYS,
        evidenceRetentionDays: env.RSI_EVIDENCE_RETENTION_DAYS,
        rubricDraftRetentionDays: env.RSI_RUBRIC_DRAFT_RETENTION_DAYS,
        canaryStages: env.RSI_CANARY_STAGES as RsiCanaryStage[],
    };
}

/** 아무것도 설정하지 않았을 때의 값 — 기능은 전부 꺼져 있고, 직접 쓴 지침의 두 번째 승인자만 켜져 있다 */
export const DEFAULT_RSI_CONFIG: RsiConfig = toRsiConfig(rsiEnvSchema.parse({}));

/** 관리자가 재시작 없이 바꿀 수 있는 키 — system-settings-registry 가 등록한다. RSI_AUTO_PROMOTE 와 RSI_MANUAL_SECOND_APPROVER 는 넣지 않는다 */
export const RSI_LIVE_FLAG_KEYS = ['RSI_NOTICE_ENABLED', 'RSI_ENABLED', 'RSI_CYCLE_ENABLED', 'RSI_INJECTION_ENABLED', RSI_KILL_SWITCH_KEY] as const;
