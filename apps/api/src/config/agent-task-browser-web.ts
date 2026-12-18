/**
 * 브라우저·웹·MCP 영역 설정 — No-Hardcoding L1/L2.
 *
 * 영역 전용 파일이다 — 공용 설정 파일(runtime-limits·task-sandbox)에 줄을 더하지 않으려고 따로 둔다.
 *
 * @module config/agent-task-browser-web
 */

import { createHash } from 'crypto';
import { BROWSER_URL_GUARD_ENABLED } from './task-sandbox';

function intEnv(raw: string | undefined, def: number): number {
    const n = parseInt(raw ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : def;
}

/** 공유 브라우저의 호출 실행 흐름(services/task-sandbox/browser-call-runner). */
export const BROWSER_CALL = {
    /** 이 서버가 동시에 띄우는 데몬 수 — 넘으면 에이전트 제어 중 가장 오래 쉰 것을 내리고, 없으면 기다린다 */
    MAX_DAEMONS: intEnv(process.env.TASK_SANDBOX_BROWSER_MAX, 4),
    /** 자리가 나기를 기다리는 상한(ms) — 넘으면 실행하지 않는다(capacity). 다른 방식으로 몰래 실행하지 않는다 */
    CAPACITY_WAIT_MS: 60_000,
    /** 사용자가 조작 중일 때 돌려받기를 기다리는 상한(ms) — 기다린 시간은 작업 시간 예산에서 뺀다 */
    CONTROL_WAIT_MS: 60_000,
    /** 호출 하나 전체의 상한(ms) — 넘으면 cancel 로 현재 액션 뒤에 멈춘다. env 이름은 종전 일회성 러너의 상한을 잇는다 */
    CALL_TIMEOUT_MS: intEnv(process.env.TASK_SANDBOX_BROWSER_MIN_TIMEOUT_MS, 90_000),
    /** cancel 뒤 결과를 더 기다리는 상한(ms) — 진행 중 액션 하나(상한 20초)와 전송 여유 */
    CANCEL_GRACE_MS: 45_000,
    /** 자리·돌려받기 확인 간격(ms) */
    POLL_MS: 1000,
    /** 넘겨받기 요청 한 번이 진행 중 액션이 끝나기를 기다리는 시간(ms) — 넘으면 handing_over 로 두고 웹이 다시 확인한다 */
    TAKEOVER_PAUSE_WAIT_MS: 2000,
    /** 넘겨받은 사용자 입력 응답의 전송 여유(ms) — 데몬의 입력 상한(BROWSER_DAEMON.INPUT_TIMEOUT_MS)에 더한다 */
    INPUT_REPLY_MARGIN_MS: 2000,
} as const;

/**
 * 작업마다 하나인 공유 샌드박스 브라우저 데몬(infra/task-runtime/browser-daemon.mjs) — 컨테이너 시작·명령 전송.
 * 명령은 `docker exec -i … curl` 로 컨테이너 안 루프백에만 보낸다(호스트로 포트를 열지 않는다).
 */
export const BROWSER_DAEMON = {
    /** 데몬과 맞춰야 하는 규약 버전 — 컨테이너 라벨에도 싣고, 다르면 다시 쓰지 않고 새로 띄운다 */
    PROTOCOL: 1,
    /** 컨테이너 이름 접두 — 뒤에 작업 id. 영속 샌드박스(omk-task-)의 이름 필터에 걸리지 않아야 한다 */
    CONTAINER_PREFIX: 'omk-browser-',
    /** 이미지 안 데몬 경로 */
    SCRIPT_PATH: '/opt/browser/browser-daemon.mjs',
    /** 컨테이너 안 루프백 포트 */
    PORT: 9334,
    /** 명령 하나의 전송 상한(ms) — 넘으면 실패가 아니라 "모름"으로 돌려준다. result·pause 의 대기(WAIT_MAX_MS)보다 길어야 한다 */
    COMMAND_TIMEOUT_MS: intEnv(process.env.TASK_SANDBOX_BROWSER_COMMAND_TIMEOUT_MS, 30_000),
    /** result·pause 가 데몬 안에서 한 번에 기다리는 상한(ms) */
    WAIT_MAX_MS: 15_000,
    /** 데몬이 뜨기를 기다리는 상한(ms) */
    READY_TIMEOUT_MS: intEnv(process.env.TASK_SANDBOX_BROWSER_READY_TIMEOUT_MS, 30_000),
    /** 명령이 이만큼 없으면 데몬이 스스로 끝난다 — 서버가 사라졌을 때의 안전장치(유휴 정리는 서버의 점검이 맡는다) */
    IDLE_EXIT_MS: intEnv(process.env.TASK_SANDBOX_BROWSER_DAEMON_IDLE_EXIT_MS, 40 * 60_000),
    /**
     * 사용자 입력(클릭·키·스크롤) 하나의 상한(ms) — 멈춘 페이지에서도 넘으면 실패로 답한다. 글자 입력은 글자당
     * INPUT_TYPE_PER_CHAR_MS 를 더하고, 이동(goto·back)은 INPUT_NAV_TIMEOUT_MS 를 쓴다. 입력 라우트는 들어온 때부터
     * 이 상한 + 전송 여유 안에 답하고, 데몬에는 남은 시간을 넘겨 그 안에서 끝내게 한다(browserInputLimitMs)
     */
    INPUT_TIMEOUT_MS: intEnv(process.env.TASK_SANDBOX_BROWSER_INPUT_TIMEOUT_MS, 5000),
    /** 사용자의 주소 이동·뒤로 하나의 상한(ms) — 데몬의 이동 상한(20초)을 넘지 않는다 */
    INPUT_NAV_TIMEOUT_MS: 20_000,
    /** 사용자 글자 입력의 글자당 추가 상한(ms) — 데몬과 같은 값 */
    INPUT_TYPE_PER_CHAR_MS: 10,
    /** 응답 글자 수 상한(UTF-16 단위, runProcess outputCap) — result 에 스크린샷(base64)이 실린다 */
    OUTPUT_CAP: 16 * 1024 * 1024,
    /** 한 호출의 스크린샷 총량(base64 글자) — 넘는 스크린샷은 실패로 돌려 응답이 OUTPUT_CAP 을 넘지 않게 한다 */
    SCREENSHOT_BUDGET_CHARS: 6 * 1024 * 1024,
    /**
     * 컨테이너 라벨 키. EGRESS 는 시작 때의 외부 연결 설정(프록시 주소·망) 지문 — 서버를 다시 띄우며 설정이 바뀌면
     * 옛 주소를 쥔 데몬의 연결이 모두 실패하므로 다시 쓰지 않고 새로 띄운다
     */
    LABEL: { ROLE: 'omk.role', TASK: 'omk.task', ENV: 'omk.env', PROTOCOL: 'omk.browser-protocol', EGRESS: 'omk.egress' },
    /** omk.role 값 */
    ROLE: 'browser',
} as const;

/**
 * 컨테이너 라벨 omk.env 의 값 — 같은 docker 호스트를 쓰는 다른 설치의 브라우저를 정리 대상으로 삼지 않으려는 구분.
 * TASK_SANDBOX_BROWSER_ENV_LABEL 이 없으면 작업 공간 루트에서 정한다(설치마다 다르고, 재시작해도 같다).
 */
export function browserDaemonEnvLabel(workspaceRoot: string, env: NodeJS.ProcessEnv = process.env): string {
    const set = (env.TASK_SANDBOX_BROWSER_ENV_LABEL ?? '').trim();
    if (set) return set.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 63);
    return `ws-${createHash('sha256').update(workspaceRoot).digest('hex').slice(0, 12)}`;
}

/** 공유 브라우저의 유휴 종료·반환과 주인 없는 컨테이너 정리(services/task-sandbox/browser-lifecycle). */
export const BROWSER_LIFECYCLE = {
    /** 에이전트 제어인 브라우저를 로그인 상태 저장 뒤 내리는 무활동 시간(ms) */
    AGENT_IDLE_MS: intEnv(process.env.TASK_SANDBOX_BROWSER_AGENT_IDLE_MS, 10 * 60_000),
    /** 넘겨받은 사용자의 조작이 없으면 답 없이 에이전트에게 돌려주는 시간(ms) */
    USER_IDLE_MS: intEnv(process.env.TASK_SANDBOX_BROWSER_SESSION_IDLE_MS, 10 * 60_000),
    /** 사용자에게 브라우저 조작을 부탁한 질문이 답을 기다리는 동안의 무활동 시간(ms) — 위 둘 대신 쓴다 */
    HANDOFF_IDLE_MS: intEnv(process.env.TASK_SANDBOX_BROWSER_HANDOFF_IDLE_MS, 30 * 60_000),
    /** 유휴·사라진 브라우저 점검 주기(ms) */
    CHECK_INTERVAL_MS: 60_000,
    /** 끝난 작업의 브라우저 컨테이너를 찾는 주기(ms) */
    ORPHAN_SWEEP_INTERVAL_MS: 10 * 60_000,
    /** 자리가 모자랄 때 이만큼 쉰 에이전트 브라우저만 내린다(ms) — 호출과 호출 사이에 빼앗지 않는다 */
    EVICT_MIN_IDLE_MS: 30_000,
    /** 로그인 상태 파일 하나의 크기 상한(byte) — 넘으면 저장하지 않는다 */
    LOGIN_STATE_MAX_BYTES: 8 * 1024 * 1024,
} as const;

/** 로그인 상태를 두는 비공개 폴더 — 작업 폴더 밖이라 에이전트의 셸이 보지 못한다. 기본은 작업 공간 루트 옆 */
export function browserLoginStateRoot(workspaceRoot: string, env: NodeJS.ProcessEnv = process.env): string {
    return (env.TASK_SANDBOX_BROWSER_STATE_ROOT ?? '').trim() || `${workspaceRoot.replace(/\/+$/, '')}-browser-state`;
}

/** 브라우저 실행 결과 검사(services/task-sandbox/browser-result-guard). */
export const BROWSER_RESULT_GUARD = {
    /**
     * 도착한 주소(리다이렉트 뒤)를 목적지 가드로 다시 검사해, 막힌 주소면 결과 본문을 모델에 주지 않는다.
     * 실행 전 검사(TASK_SANDBOX_BROWSER_URL_GUARD)가 꺼져 있으면 같이 꺼진다.
     * TASK_SANDBOX_BROWSER_REDIRECT_GUARD=false 로 이것만 끈다.
     */
    REDIRECT_GUARD_ENABLED: BROWSER_URL_GUARD_ENABLED && process.env.TASK_SANDBOX_BROWSER_REDIRECT_GUARD !== 'false',
} as const;

/**
 * 봇 차단·캡차 확인 화면 감지(browser-result-guard.looksBotBlocked) — 결정적 패턴.
 * 러너는 페이지 제목을 돌려주지 않으므로 추출된 본문(extractText·extractHtml)에서 본다.
 */
export const BROWSER_BOT_BLOCK = {
    /** 감지되면 결과 뒤에 경고를 붙인다. TASK_SANDBOX_BROWSER_BOT_NOTICE=false 로 끈다. */
    NOTICE_ENABLED: process.env.TASK_SANDBOX_BROWSER_BOT_NOTICE !== 'false',
    /** 본문 텍스트는 이 길이 이하일 때만 본다 — 차단 화면은 짧고, 긴 글에 같은 문구가 있는 경우를 거른다. */
    SHORT_TEXT_MAX_CHARS: intEnv(process.env.TASK_SANDBOX_BROWSER_BOT_TEXT_MAX_CHARS, 1500),
    /** 첫 줄(제목 자리) 문구로 판정할 때의 본문 길이 상한 — 제목만으로는 약한 근거라 더 짧은 본문에만 쓴다. */
    HEADING_TEXT_MAX_CHARS: intEnv(process.env.TASK_SANDBOX_BROWSER_BOT_HEADING_MAX_CHARS, 400),
    /**
     * 차단·확인 화면에만 나오는 문구 — 짧은 본문 어디에 있든, HTML 제목에 있든 차단으로 본다.
     * captcha·access denied 같은 낱말 하나는 넣지 않는다(캡차 설명 글·오류 안내 문서·로그인 폼이 걸린다).
     */
    TEXT_PATTERNS: [
        /checking your browser/i,
        /verify(ing)? (that )?you are (a )?human/i,
        /are you a robot\?/i,
        // "unusual traffic" 만으로는 그 메시지를 설명하는 고객센터 글의 제목이 걸린다(2026-10-04 실측) — 확인 화면의 문장으로 좁힌다
        /detected unusual traffic/i,
        /access to this page has been denied/i,
        /press (&|and) hold/i,
        /complete the security check to access/i,
        /ddos protection by/i,
        /incapsula incident id/i,
        // Akamai 차단 화면의 참조 번호
        /access denied[\s\S]{0,300}reference\s*#\s*[0-9a-f]+\.[0-9a-f]+\./i,
        /비정상적인 (접근|트래픽)(이|을)? ?감지/,
        // DataDome 확인 화면의 본문(2026-10-04 실측)
        /please enable js and disable any ad blocker/i,
    ] as readonly RegExp[],
    /**
     * 제목 자리의 문구 — HTML 제목이거나, 본문의 첫 줄이면서 본문이 HEADING_TEXT_MAX_CHARS 이하일 때만 차단으로 본다.
     * 영문은 줄 전체가 맞아야 한다("Access Denied errors explained" 같은 문서 제목을 거른다).
     */
    HEADING_PATTERNS: [
        /^just a moment[.…]*$/i,
        /^attention required!?(\s*\|\s*cloudflare)?$/i,
        /^access denied[.!]?$/i,
        /^one more step$/i,
        /^bot detected[.!]?$/i,
        /^로봇이 아닙니다/,
        /^(보안 ?문자|자동 ?입력 ?방지)/,
    ] as readonly RegExp[],
    /** 차단 서비스가 확인 화면에 넣는 표지(HTML 어디에 있든) — 일반 로그인 폼의 캡차 위젯(g-recaptcha 등)은 넣지 않는다. */
    HTML_MARKERS: [
        /cf-chl-/,
        // 확인 화면의 스크립트 경로만 — 같은 폴더의 scripts/jsd/main.js 는 Cloudflare 뒤의 정상 페이지에도 붙는다(2026-10-04 실측)
        /\/cdn-cgi\/challenge-platform\/h\/[a-z]\/orchestrate\//,
        /px-captcha/,
        /captcha-delivery\.com/,
        /_Incapsula_Resource/,
    ] as readonly RegExp[],
} as const;

/** 외부 MCP 도구 스키마 정규화(addons/mcp-runtime/tool-schema). */
export const MCP_TOOL_SCHEMA = {
    /**
     * 스키마의 로컬 `$ref` 를 최상위 정의(`$defs`·`definitions`) 내용으로 풀어 넣는다 — 내부 스키마는 최상위 정의를
     * 싣지 않아, 풀지 않으면 참조가 끊긴다. MCP_SCHEMA_INLINE_REFS=false 로 끈다(종전 동작).
     */
    INLINE_REFS_ENABLED: process.env.MCP_SCHEMA_INLINE_REFS !== 'false',
    /** 참조 안의 참조를 따라가는 깊이 상한 — 넘으면 그 참조는 풀지 않는다(스키마가 부풀지 않게). */
    REF_MAX_DEPTH: intEnv(process.env.MCP_SCHEMA_REF_MAX_DEPTH, 8),
} as const;

/** MCP 결과의 이미지·오디오 블록 처리(addons/mcp-runtime/media-content). */
export const MCP_MEDIA = {
    /**
     * 이미지·오디오 블록의 base64 를 도구 결과 본문에 싣지 않는다 — 작업 공간이 있으면 파일로 저장해 경로를 적고,
     * 없으면 건수·종류·크기만 적는다. MCP_MEDIA_OFFLOAD_ENABLED=false 로 끈다(종전 동작).
     */
    OFFLOAD_ENABLED: process.env.MCP_MEDIA_OFFLOAD_ENABLED !== 'false',
    /** 저장하는 작업 공간 하위 디렉터리 — 숨김이 아니라 산출물 목록에 나온다(도구가 만든 이미지는 결과물이다). */
    DIR: 'mcp-media',
    /** 파일 하나의 저장 상한(byte) — 넘으면 저장하지 않고 생략 안내만 적는다(작업 공간 쿼터 보호). */
    MAX_SAVE_BYTES: intEnv(process.env.MCP_MEDIA_MAX_SAVE_BYTES, 20 * 1024 * 1024),
    /** MIME → 확장자. 표에 없으면 bin. */
    EXT_BY_MIME: {
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/gif': 'gif',
        'image/webp': 'webp',
        'image/svg+xml': 'svg',
        'audio/wav': 'wav',
        'audio/x-wav': 'wav',
        'audio/mpeg': 'mp3',
        'audio/mp3': 'mp3',
        'audio/ogg': 'ogg',
        'audio/flac': 'flac',
        'audio/webm': 'webm',
        'audio/mp4': 'm4a',
    } as Readonly<Record<string, string>>,
} as const;

/** web_search 결과 메모(tools/web-search/search-memo) — 프로세스 메모리, 사용자·조직 범위. */
export const WEB_SEARCH_MEMO = {
    /** 같은 사용자·같은 질의를 기억하고 동시 호출을 합친다. WEB_SEARCH_MEMO_ENABLED=false 로 끈다. */
    ENABLED: process.env.WEB_SEARCH_MEMO_ENABLED !== 'false',
    /** 기억하는 시간(ms) — 기본 20분. 길수록 뉴스·시세 같은 질의가 낡은 결과를 받는다. */
    TTL_MS: intEnv(process.env.WEB_SEARCH_MEMO_TTL_MS, 20 * 60_000),
    /** 기억하는 질의 수 상한 — 넘으면 오래된 것부터 버린다. */
    MAX_ENTRIES: intEnv(process.env.WEB_SEARCH_MEMO_MAX_ENTRIES, 200),
} as const;
