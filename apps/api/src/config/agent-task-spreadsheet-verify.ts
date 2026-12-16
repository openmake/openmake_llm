/**
 * 에이전트 작업 엑셀 결과 검증 설정 (2026-12-16).
 *
 * 완료 직전에 작업 공간의 .xlsx 를 계산 엔진(LibreOffice Calc, task-runtime 이미지)으로 다시 계산한 임시 사본에서 읽어
 * 수식 오류 칸·계산값·빈 칸·병합 범위를 본다(services/agent-task/spreadsheet-verify). openpyxl 로 만든 파일에는 계산값이 없어
 * 모델도 판정 모델도 수식 글자만 보고 "열면 같은 값" 이라고 믿었다(v1.185.4 운영 — 합계 수식이 첫 품목만 더해 1,522,500 인데
 * 답변은 4,439,000). 켜고 끄는 새 플래그는 없다 — 비상 끄기는 산출물 검증과 같은 AGENT_TASK_VERIFY_DELIVERABLE=false.
 *
 * @module config/agent-task-spreadsheet-verify
 */
function num(key: string, def: number, min = 1): number {
    const n = Number(process.env[key]);
    return Number.isFinite(n) && n >= min ? Math.floor(n) : def;
}

/** 엔진 실행 파일 이름 — 셸 탐지 명령에 들어가므로 이름·경로 글자만 받는다(아니면 기본값). */
const ENGINE_NAME = /^[A-Za-z0-9._/-]+$/;
function engineCommand(): string {
    const v = process.env.AGENT_TASK_SPREADSHEET_ENGINE?.trim();
    return v && ENGINE_NAME.test(v) ? v : 'soffice';
}

export const SPREADSHEET_VERIFY = {
    /** 계산 엔진 실행 파일(이미지 안 PATH 기준). */
    ENGINE_COMMAND: engineCommand(),
    /** 한 번에 검사할 파일 수 — 최근 바뀐 순. 넘는 파일은 건너뛰고(요약에 적는다) 답변 숫자 대조를 하지 않는다. */
    MAX_FILES: num('AGENT_TASK_SPREADSHEET_VERIFY_MAX_FILES', 5),
    /** 파일 크기 상한(바이트) — openpyxl 은 파일 크기의 수십 배 메모리를 쓴다(샌드박스 1g). */
    MAX_FILE_BYTES: num('AGENT_TASK_SPREADSHEET_VERIFY_MAX_BYTES', 5 * 1024 * 1024),
    /** 다시 계산·읽기 전체 제한 시간(ms). 샌드박스 exec 제한(TASK_SANDBOX_EXEC_TIMEOUT_MS, 기본 120초)보다 짧게. */
    TIMEOUT_MS: num('AGENT_TASK_SPREADSHEET_VERIFY_TIMEOUT_MS', 60_000),
    /** 되돌려 보내는 횟수(게이트별 수정 요청) — 남은 뒤에도 문제가 있으면 실패시키지 않고 inconclusive 로 남긴다. 0 이면 되돌려 보내지 않는다. */
    MAX_RETRIES: num('AGENT_TASK_SPREADSHEET_VERIFY_MAX_RETRIES', 1, 0),
    /** 파일마다 싣는 수식 계산값 수 — 합계 이름표·마지막 행이 먼저. */
    MAX_VALUE_CELLS: num('AGENT_TASK_SPREADSHEET_VERIFY_MAX_VALUES', 30),
    /** 파일마다 싣는 수식 오류 칸 수(전체 개수는 따로 센다). */
    MAX_ERROR_CELLS: num('AGENT_TASK_SPREADSHEET_VERIFY_MAX_ERRORS', 20),
    /** 파일마다 보는 시트 수. */
    MAX_SHEETS: num('AGENT_TASK_SPREADSHEET_VERIFY_MAX_SHEETS', 10),
    /** 시트마다 싣는 "빈 칸이 있는 열" 수. */
    MAX_BLANK_COLUMNS: num('AGENT_TASK_SPREADSHEET_VERIFY_MAX_BLANK_COLUMNS', 12),
    /** 파일마다 읽는 칸 수 상한 — 넘으면 거기서 멈추고 요약에 "일부" 로 적는다. */
    MAX_SCAN_CELLS: num('AGENT_TASK_SPREADSHEET_VERIFY_MAX_SCAN_CELLS', 200_000),
    /** 작업 공간을 훑는 항목 수 상한(컨테이너 안). */
    MAX_WALK_ENTRIES: num('AGENT_TASK_SPREADSHEET_VERIFY_MAX_WALK', 20_000),
    /** 답변에서 대조할 숫자 수 상한(앞에서부터). */
    MAX_ANSWER_NUMBERS: num('AGENT_TASK_SPREADSHEET_VERIFY_MAX_NUMBERS', 30),
    /** 되돌려 보내는 안내·판정 입력에 싣는 요약 글자 수 상한 — 줄 경계에서 자른다. */
    SUMMARY_MAX_CHARS: num('AGENT_TASK_SPREADSHEET_VERIFY_SUMMARY_MAX_CHARS', 3000),
    /** 요약에 싣는 칸 글자(이름표·문자열 값)·수식 글자 상한. */
    CELL_TEXT_MAX_CHARS: 40,
    FORMULA_TEXT_MAX_CHARS: 80,
    /** 이름표를 찾아 왼쪽·위로 훑는 칸 수. */
    LABEL_SCAN_CELLS: 12,
    /** 스텝 기록에 싣는 요약 글자 수. */
    STEP_SUMMARY_MAX_CHARS: 1500,
    /** 합계 칸으로 보는 이름표(소문자로 포함 비교) — 이 이름표가 붙은 수식 계산값을 먼저 싣는다. */
    TOTAL_LABELS: ['합계', '총계', '소계', '총액', '합산', '누계', 'total', 'subtotal', 'grand total', 'sum'] as readonly string[],
    /** 수식 오류 값(엔진이 다시 계산한 칸 값). LibreOffice 고유 오류는 `Err:` 로 시작한다(ERROR_PREFIXES). */
    ERROR_VALUES: ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#SPILL!', '#CALC!', '#GETTING_DATA'] as readonly string[],
    ERROR_PREFIXES: ['Err:'] as readonly string[],
} as const;

/**
 * 답변의 "큰 숫자" 규칙 — 계산된 칸 값과 대조할 숫자만 뽑는다. 오탐이 나도 손해는 한 턴이다(되돌려 보내기 1번).
 *   - 쉼표 묶음(1,234 · 4,439,000.5) — 쉼표가 있으면 4자리 이상이다.
 *   - 통화 기호·코드가 앞에 붙은 4자리 이상(₩12000 · USD 1500).
 *   - 통화·수량 단위가 뒤에 붙은 4자리 이상(12000원 · 3500개). 연·월·일·시각 단위는 넣지 않는다(날짜·연도 제외).
 *   - 쉼표도 단위도 없는 숫자(전화번호·식별 번호·연도)는 뽑지 않는다.
 *   - 숫자 뒤 배수 단위(천·만·억…)는 곱한 값도 같이 대조한다(4,439천원 = 4,439,000).
 */
export const SPREADSHEET_ANSWER_NUMBERS = {
    GROUPED: /(?<![\d.,])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!,?\d)/g,
    CURRENCY_PREFIXED: /(?:[₩$€£¥]|\b(?:KRW|USD|EUR|JPY|CNY)\b)\s?(\d{4,}(?:\.\d+)?)(?!,?\d)/g,
    UNIT_SUFFIXED: /(?<![\d.,\-/:])(\d{4,}(?:\.\d+)?)(?!,?\d)/g,
    /** 단위가 숫자 바로 뒤(공백 하나까지)에 와야 한다 — 배수 단위 뒤에 와도 된다(4439천원). */
    UNITS: ['원', '달러', '엔', '위안', '유로', '파운드', '개', '건', '명', '장', '권', '대', '회', '점', '병', '박스', '상자', 'KRW', 'USD', 'EUR', 'JPY', 'CNY', 'won', 'dollars'] as readonly string[],
    MULTIPLIERS: { 천: 1e3, 만: 1e4, 백만: 1e6, 천만: 1e7, 억: 1e8, 조: 1e12, thousand: 1e3, million: 1e6, billion: 1e9 } as Readonly<Record<string, number>>,
    /** 목표(GOAL)에 이미 있는 숫자 — 사용자가 준 값이라 파일 값과 대조하지 않는다. 쉼표 없는 4자리 이상도 모두 본다. */
    GOAL_NUMBERS: /(?<![\d.,])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!,?\d)|(?<![\d.,])\d{4,}(?:\.\d+)?(?!,?\d)/g,
    /** 비교 자릿수 상한(소수점 아래). */
    MAX_DECIMALS: 2,
} as const;
