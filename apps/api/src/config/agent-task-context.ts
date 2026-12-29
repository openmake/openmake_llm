/**
 * 에이전트 작업의 컨텍스트 관리 설정 — 접힌 스텁, 접기 묶음, 창 초과 대응, 큰 결과 보관.
 * 전부 env 로 덮어쓴다(No-Hardcoding L1/L2). 접기 자체의 스위치·임계는 종전대로 AGENT_TASK_LIMITS.CONTEXT_FOLD_* 에 있다.
 *
 * @module config/agent-task-context
 */

function intEnv(key: string, def: number): number {
    const n = parseInt(process.env[key] ?? '', 10);
    return Number.isFinite(n) && n >= 0 ? n : def;
}

/** 접힌 스텁의 도구별 한 줄(무엇을 했고 결과가 어땠나) — services/agent-task/tool-digest. */
export const TOOL_DIGEST = {
    /** 끄면 종전 스텁(도구 이름·글자 수·앞부분)만 남긴다. AGENT_TASK_TOOL_DIGEST=false */
    ENABLED: process.env.AGENT_TASK_TOOL_DIGEST !== 'false',
    /** 한 줄에 싣는 명령·경로·질의의 최대 글자 수. AGENT_TASK_TOOL_DIGEST_SUBJECT_MAX_CHARS */
    SUBJECT_MAX_CHARS: intEnv('AGENT_TASK_TOOL_DIGEST_SUBJECT_MAX_CHARS', 120),
    /** 실패했을 때 싣는 오류 줄의 최대 글자 수. AGENT_TASK_TOOL_DIGEST_ERROR_MAX_CHARS */
    ERROR_MAX_CHARS: intEnv('AGENT_TASK_TOOL_DIGEST_ERROR_MAX_CHARS', 160),
    /** 브라우저 한 줄에 싣는 액션 수 상한 — 넘으면 앞에서부터 이만큼만. AGENT_TASK_TOOL_DIGEST_BROWSER_MAX_ACTIONS */
    BROWSER_MAX_ACTIONS: intEnv('AGENT_TASK_TOOL_DIGEST_BROWSER_MAX_ACTIONS', 6),
    /** 셸 계열 — 결과 끝의 `[exit=N ...]` 줄에서 종료 코드를 읽는다(task-sandbox/tools.ts 의 formatExec 형식). */
    SHELL_TOOLS: ['bash', 'python_execute'] as readonly string[],
    /** 파일 계열 — 인자의 command/op 와 path 를 싣는다. */
    FILE_TOOLS: ['str_replace_editor', 'file_ops'] as readonly string[],
    /** 검색 계열로 볼 질의 인자 이름(앞에서부터 먼저 있는 것). 도구 판별은 AGENT_TASK_LIMITS.SEARCH_TOOL_KEYWORDS 와 grep_code. */
    QUERY_ARG_KEYS: ['pattern', 'query', 'q', 'url', 'urls', 'topic'] as readonly string[],
    /**
     * 이미지 보기 계열(task-sandbox/tools-vision) — 파일 경로와 관찰 기록 앞부분을 싣는다. 종전에는 "호출 → 성공" 만 남아
     * 인계 뒤 같은 이미지를 다시 봤다(2026-12-16 운영 체인, 5구간 119번).
     */
    IMAGE_TOOLS: ['analyze_image', 'vision_ocr'] as readonly string[],
    /** 이미지 보기 계열의 파일 경로 인자 이름(앞에서부터 먼저 있는 것). */
    IMAGE_PATH_ARG_KEYS: ['image_path'] as readonly string[],
    /** 이미지 보기 한 줄에 싣는 관찰 기록 앞부분의 최대 글자 수(한 줄로 편다). AGENT_TASK_TOOL_DIGEST_IMAGE_RESULT_MAX_CHARS */
    IMAGE_RESULT_MAX_CHARS: intEnv('AGENT_TASK_TOOL_DIGEST_IMAGE_RESULT_MAX_CHARS', 120),
} as const;

/** 접기를 묶음으로 — services/agent-task/context-fold. */
export const CONTEXT_FOLD_BATCH = {
    /** 입력 예산 사용률이 이 값 이상이면 최근 턴만 원문으로 유지한다. 0이면 기존 정책. */
    PRESSURE_PERCENT: Math.min(100, intEnv('AGENT_TASK_FOLD_PRESSURE_PERCENT', 0)),
    PRESSURE_KEEP_TURNS: Math.max(1, intEnv('AGENT_TASK_FOLD_PRESSURE_KEEP_TURNS', 2)),
    /**
     * 한 번에 새로 접어 회수할 글자 수가 이보다 적으면 그 턴에는 과거 메시지를 고치지 않는다. 0 이면 접을 것이 생길 때마다 접는다.
     * 미뤄 둔 분량은 언제나 이 값 미만이고, 대화가 창을 넘게 되면 임계와 상관없이 접는다(turn-context).
     * AGENT_TASK_CONTEXT_FOLD_MIN_BATCH_CHARS
     *
     * 기본 8000 의 근거(2026-10-04 실측, retired-chat-model, 로컬 게이트웨이): 이 서버는 접두가 같으면 다시 계산하지 않는다 —
     * 약 1만9천 토큰 대화를 처음 보내면 9.9~13.3초, 그대로 다시 보내면 2.2~5.0초(6회 중 5회; 1회는 14초), 앞쪽 도구 결과
     * 하나를 접어 보내면 10.2~20.0초였다(6회). 즉 과거 메시지를 고치면 그 뒤 전부를 다시 계산한다.
     * 도구 결과 3~7천 자가 14턴 이어지는 대화를 실제 접기 함수로 접으며 턴마다 호출해(출력 8토큰) 14턴 응답 시간 합을 쟀다(임계마다 5회, 번갈아):
     *   0 → 평균 90.1초(접기 10번, 입력 13.3만 토큰) · 8000 → 71.9초(4번, 14.4만) · 16000 → 66.7초(2번, 16.2만) · 32000 → 61.1초(1번, 18.8만).
     * 다섯 번 모두 세 임계가 0 보다 빨랐다. 8000 은 시간 -20% 에 입력 토큰 +8%, 그 위는 시간이 5~11초 더 줄지만 토큰이 +22%·+41% 다
     * (다른 평가와 GPU 를 나눠 써 회차 간 편차가 47~106초로 크다 — 8000 과 16000 의 차이는 편차 안이다).
     * 토큰은 사용자 한도와 작업 토큰 상한에 잡히므로 덜 느는 쪽으로 정했다. 출력이 긴 턴에서는 줄어드는 비율이 이보다 작다.
     */
    MIN_SAVED_CHARS: intEnv('AGENT_TASK_CONTEXT_FOLD_MIN_BATCH_CHARS', 8000),
} as const;

/** 창 초과로 오래된 메시지를 버릴 때 남기는 인계 요약 — services/agent-task/context-handoff. */
export const CONTEXT_HANDOFF = {
    /**
     * 켜면 작업 루프가 호출 전에 창 초과를 판정해 오래된 메시지를 요약 하나로 바꾼다(LLM 없음).
     * 끄면 종전대로 LLMClient 의 안전망이 요청 사본에서 말없이 잘라낸다. AGENT_TASK_CONTEXT_HANDOFF=false
     */
    ENABLED: process.env.AGENT_TASK_CONTEXT_HANDOFF !== 'false',
    /** 요약 전체 글자 수 상한 — 예산 계산에서 이만큼을 요약 몫으로 떼어 둔다. AGENT_TASK_CONTEXT_HANDOFF_MAX_CHARS */
    SUMMARY_MAX_CHARS: intEnv('AGENT_TASK_CONTEXT_HANDOFF_MAX_CHARS', 6000),
    /** 원래 요청에서 싣는 글자 수. AGENT_TASK_CONTEXT_HANDOFF_REQUEST_MAX_CHARS */
    REQUEST_MAX_CHARS: intEnv('AGENT_TASK_CONTEXT_HANDOFF_REQUEST_MAX_CHARS', 600),
    /** 도구 호출 목록 상한(최근 것부터 남긴다). AGENT_TASK_CONTEXT_HANDOFF_MAX_CALLS */
    MAX_CALLS: intEnv('AGENT_TASK_CONTEXT_HANDOFF_MAX_CALLS', 40),
    /** 관련 파일 목록 상한. AGENT_TASK_CONTEXT_HANDOFF_MAX_FILES */
    MAX_FILES: intEnv('AGENT_TASK_CONTEXT_HANDOFF_MAX_FILES', 30),
    /** 오류 목록 상한. AGENT_TASK_CONTEXT_HANDOFF_MAX_ERRORS */
    MAX_ERRORS: intEnv('AGENT_TASK_CONTEXT_HANDOFF_MAX_ERRORS', 10),
    /**
     * 줄인 뒤의 목표 크기 — 입력 예산의 이 비율까지 줄인다(0~1). 예산에 딱 맞추면 다음 턴에 또 넘쳐
     * 매 턴 과거가 바뀐다. AGENT_TASK_CONTEXT_HANDOFF_TARGET_RATIO
     */
    TARGET_RATIO: Math.min(1, Math.max(0.1, parseFloat(process.env.AGENT_TASK_CONTEXT_HANDOFF_TARGET_RATIO || '') || 0.7)),
    /** 파일 경로로 볼 인자 이름. */
    PATH_ARG_KEYS: ['path', 'filename'] as readonly string[],
} as const;

/** 작업 루프의 토큰 추정 보정 — services/agent-task/context-estimate. */
export const CONTEXT_ESTIMATE = {
    /** 직전 호출의 실제 사용량(prompt_tokens)으로 다음 판정을 올려 잡는다. AGENT_TASK_CONTEXT_CALIBRATION=false 로 끈다. */
    CALIBRATION_ENABLED: process.env.AGENT_TASK_CONTEXT_CALIBRATION !== 'false',
    /**
     * 보정 계수 상한 — 실측상 문자 추정이 가장 낮게 나온 경우가 실제의 30%(hex)라 3.3배면 덮인다.
     * 그보다 큰 비율은 측정 이상으로 보고 묶는다. AGENT_TASK_CONTEXT_CALIBRATION_MAX_SCALE
     */
    MAX_SCALE: Math.max(1, parseFloat(process.env.AGENT_TASK_CONTEXT_CALIBRATION_MAX_SCALE || '') || 4),
} as const;

/** 창 초과 오류 뒤 복구 — services/agent-task/turn-context. */
export const CONTEXT_OVERFLOW_RETRY = {
    /** 모델 서버가 창 초과 4xx 를 돌려주면 대화를 줄여 같은 턴을 한 번 다시 호출한다. AGENT_TASK_CONTEXT_OVERFLOW_RETRY=false 로 끈다. */
    ENABLED: process.env.AGENT_TASK_CONTEXT_OVERFLOW_RETRY !== 'false',
    /** 복구 때 원문으로 남기는 최근 턴 수 — 평소 접기(CONTEXT_FOLD_KEEP_TURNS)보다 적게. AGENT_TASK_CONTEXT_OVERFLOW_KEEP_TURNS */
    FOLD_KEEP_TURNS: Math.max(1, intEnv('AGENT_TASK_CONTEXT_OVERFLOW_KEEP_TURNS', 1)),
    /**
     * 복구 때 목표 크기 — 실패한 요청 추정치의 이 비율까지 줄인다(0~1). 서버가 넘었다고 한 만큼 추정이
     * 낮았다는 뜻이라 넉넉히 줄인다. AGENT_TASK_CONTEXT_OVERFLOW_SHRINK_RATIO
     */
    SHRINK_RATIO: Math.min(0.95, Math.max(0.1, parseFloat(process.env.AGENT_TASK_CONTEXT_OVERFLOW_SHRINK_RATIO || '') || 0.6)),
    /**
     * 창 초과로 볼 오류 문구(4xx 일 때만 본다). vLLM "maximum context length", LiteLLM
     * "ContextWindowExceededError", OpenAI 계열 "context_length_exceeded", Anthropic "prompt is too long".
     */
    MESSAGE_PATTERNS: [
        /maximum context length/i,
        /context[ _]?(?:length|window)[ _]?exceeded/i,
        /contextwindowexceeded/i,
        /prompt is too long/i,
        /exceeds? (?:the )?(?:model'?s? )?(?:maximum )?context/i,
    ] as readonly RegExp[],
} as const;

/** 큰 도구 결과를 작업 공간 파일로 보관 — services/agent-task/tool-result-spill. */
export const TOOL_RESULT_SPILL = {
    /**
     * 상한(MAX_TOOL_RESULT_CHARS)을 넘는 도구 결과를 버리지 않고 작업 공간의 파일로 쓴다. 모델에는 앞·뒤 미리보기와
     * 경로를 준다. 서버 샌드박스 작업에서만 돈다(로컬 실행기는 사용자 폴더라 쓰지 않는다).
     * AGENT_TASK_TOOL_RESULT_SPILL=false 로 끈다(종전: 가운데를 버리고 앞·뒤만 남김).
     *
     * 기본 켜짐의 근거(2026-10-04 실측, retired-chat-model, 실제 Docker 샌드박스, 답이 긴 출력의 가운데에 있는 과제 2종 —
     * 6,000줄 중 3,100번째 줄 / 같은 모양에 실행 20초). 샌드박스 없이 돌았거나 다른 프로세스의 부팅 정리에 걸린 실행 4건은 뺐다.
     *   - 모델에 맡기면(과제 묶음 그대로) 긴 출력을 처음부터 걸러 받거나 파일로 돌려 받아 상한을 거의 넘기지 않는다:
     *     켬 8회 중 보관 1회, 끔 9회. 완료·정답은 켬 8/8, 끔 9/9, 평균 턴 3.1 / 3.1 — 차이가 없다(절단 발동률 2.2% 와 같은 그림).
     *   - 명령을 그대로 실행하게 하면(파이프·리다이렉션 금지를 목표에 적음) 켬 6회 중 5회 보관됐고, 5회 모두 모델이 보관
     *     파일을 열어 답을 찾았다(bash 의 grep 으로 5회, view 로는 0회). 켬 6/6·끔 7/7 정답. 가운데 답 과제의 평균은
     *     켬 4.0턴·6.9만 토큰(3회) / 끔 4.5턴·7.7만 토큰(4회) — 끔은 4회 중 2회가 같은 스크립트를 다시 실행했고 켬은 0회.
     *     느린 과제는 5.3턴으로 같았다. 표본이 작아 턴·토큰 차이는 결론이 아니다.
     *   - view 의 start_line 으로 보관 파일의 가운데(3,095번째 줄)가 열리는 것, 보관 파일이 변경분 diff 에 섞이지 않는 것을 확인했다.
     * 켜는 이유는 속도가 아니라 잃지 않는 것이다: 발동이 드물어 비용이 거의 없고, 발동하면 모델이 실제로 쓰며,
     * 다시 실행할 수 없는 명령의 가운데 출력을 남길 방법이 이것뿐이다.
     */
    ENABLED: process.env.AGENT_TASK_TOOL_RESULT_SPILL !== 'false',
    /** 보관 디렉터리(작업 공간 상대). '.' 으로 시작해 산출물 목록에 나오지 않는다. AGENT_TASK_TOOL_RESULT_SPILL_DIR */
    DIR: process.env.AGENT_TASK_TOOL_RESULT_SPILL_DIR || '.tool-results',
    /** 이보다 큰 결과는 보관하지 않고 종전대로 절단한다(작업 공간 디스크 보호). AGENT_TASK_TOOL_RESULT_SPILL_MAX_CHARS */
    MAX_FILE_CHARS: intEnv('AGENT_TASK_TOOL_RESULT_SPILL_MAX_CHARS', 2_000_000),
    /** 결과가 이미 작업 공간 파일의 내용인 도구 — 사본을 만들지 않는다(원본을 줄 구간으로 보면 된다). */
    SKIP_TOOLS: ['str_replace_editor', 'file_ops'] as readonly string[],
} as const;
