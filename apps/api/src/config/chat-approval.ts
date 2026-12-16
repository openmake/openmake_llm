/**
 * 채팅 도구 승인(W3 S3) — 채팅 도구 루프가 도구를 실행하기 전 사람의 승인을 받을지 정하는 설정.
 * 정책 값과 판정 규칙은 agent-task 와 같다(`config/task-sandbox` 의 all/high-risk/none, `config/tool-policy` 의 위험 등급).
 * 미설정이면 운영(production)은 high-risk, 개발·테스트는 none — 종전 채팅 동작을 개발 환경에서 바꾸지 않는다.
 *
 * @module config/chat-approval
 */
import type { TaskSandboxApprovalPolicy } from './task-sandbox';
import { boolEnvDefault, isProductionEnv } from './secure-defaults';

/** PURE: env 승인 정책 — 'all'|'high-risk'|'none' 만 받고 그 밖은 undefined(기본을 쓰게). */
export function parseApprovalPolicy(raw: string | undefined): TaskSandboxApprovalPolicy | undefined {
    return raw === 'all' || raw === 'high-risk' || raw === 'none' ? raw : undefined;
}

/** PURE: 양의 정수면 그 값, 아니면(미설정·숫자 아님·0 이하) fallback. */
function positiveIntOr(raw: string | undefined, fallback: number): number {
    const n = parseInt(raw || '', 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** PURE: 0 이상의 정수면 그 값(0 = 그 상한을 끈다), 아니면(미설정·숫자 아님·음수) fallback. */
function nonNegativeIntOr(raw: string | undefined, fallback: number): number {
    const n = parseInt(raw ?? '', 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * 오염 문맥에서도 taint 로 묻지 않는 내장 조회 도구(기본) — 모델이 정하는 입력이 검색어·주장 문장·이름·id 뿐인 읽기성 조회다.
 * 스펙 S3 의 "외부 출력 뒤 쓰기 도구는 승인" 보다 넓게 묻지 않게 한다(검색 2회부터 매번 카드가 뜨는 승인 피로 방지).
 * ⚠️ 모델이 임의의 URL·경로를 넘기는 도구(extract_webpage·web_scrape, image_path 를 받는 vision_ocr·analyze_image 등)는 넣지 않는다 —
 * 오염된 문맥에서는 그 인자가 유출 통로가 된다. 집합에 있어도 도구 자체의 등급이 정책상 승인 대상이면 그대로 묻는다(등급표 불변).
 * (vision_ocr·analyze_image 는 2026-12-16 부터 에이전트 작업 전용 도구라 채팅에는 없다. 등급표에선 read 라 오염 판정을 받지 않으니,
 *  채팅에 들이게 되면 이 이유로 등급부터 다시 정할 것.)
 */
const DEFAULT_TAINT_EXEMPT_TOOLS = ['web_search', 'fact_check', 'load_skill', 'agent_task_list', 'agent_task_get'] as const;

/** PURE: 쉼표 목록 env — 미설정이면 기본, 설정했으면(빈 값 포함) 그 목록으로 바꾼다(빈 값 = 예외 없음). */
export function parseToolNameSet(raw: string | undefined, fallback: readonly string[]): ReadonlySet<string> {
    if (raw === undefined) return new Set(fallback);
    return new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
}

/**
 * 오염 문맥에서도 **사용자가 이 메시지에 적은 주소(그 아래 페이지)** 를 읽을 때는 taint 로 묻지 않는 페이지 읽기 도구(기본) — 인자 `url` 이 읽을 곳이다.
 * taint 승인의 목적은 외부 내용(검색 결과·읽은 페이지)에 심긴 지시가 모델에게 **새로 고르게 한** 주소로 대화 내용을 내보내는 것을 막는 데 있다.
 * 사용자가 직접 준 곳은 외부 내용을 보고 고른 곳이 아니다 — 설치 준비의 "적은 주소는 새 곳이 아니다"(#2138)와 같은 규칙.
 * 범위는 `config/message-urls.isWithinMessageUrls`(같은 호스트 + 적은 경로와 같거나 그 아래 — 하위 도메인·다른 경로는 아니다).
 * 2026-12-05 운영: "https://forum.cosmos.network 과 https://x.com/cosmoshub 를 조사해서 …" 에서 첫 읽기 뒤 같은 포럼의 다음 페이지 읽기가
 * 승인 카드를 2분 기다리다 만료됐고, 그 뒤 읽기는 모두 대기 없이 거절됐다.
 * ⚠️ taint 판정만 바꾼다 — 도구 자체의 등급이 정책상 승인 대상이면(정책 all 의 external) 그대로 묻고, 읽은 결과는 여전히 대화를 오염시킨다.
 */
const DEFAULT_USER_URL_READ_TOOLS = ['extract_webpage', 'web_scrape'] as const;

/**
 * 오염 문맥에서도 **이 답변에서 검색 provider 가 돌려준 결과 주소와 정확히 같은 주소** 를 읽을 때는 taint 로 묻지 않는 페이지 읽기 도구(기본) — 인자 `url` 이 읽을 곳이다.
 * 결과 주소는 모델이 외부 내용을 본 뒤 지어낸 것이 아니라 provider 가 정한 것이라 새 데이터를 실어 나를 수 없다(쿼리·경로·하위 경로가 하나라도 다르면 다른 주소 —
 * `config/message-urls.exactUrlKey`). 근거로 삼는 결과는 **오염 전에 고른 검색어** 의 결과 — 사전 주입 검색·오케스트레이터 `web.search`·오염 전에 부른
 * `SEARCH_RESULT_TOOLS` — 와, 오염 뒤 검색어 규칙(범위·모양)을 통과했거나 사용자가 승인한 오염 뒤 검색의 결과다(아래 SEARCH_RESULT_POSTTAINT — 읽는 수 상한).
 * 오염 뒤 검색 중 규칙에 걸린 채 승인 없이 나간 것(정책 none)·규칙을 끈 채 나간 것은 검색어를 외부 내용이 고르게 할 수 있어(`site:<공격자 사이트> <비밀>`
 * → 공격자 페이지가 결과) 근거가 아니고, 읽은 페이지가 등록한 출처(`readPage` — 리디렉션 끝 주소)도 근거가 아니다.
 * 2026-12-05 운영 v1.162.10: "오늘 한국 주요 뉴스 3가지" 에서 `web_search` 결과(출처 29번)의 기사 주소를 그대로 읽는 `extract_webpage` 가 승인 카드를 2분 기다렸다
 * (카드를 못 그리는 iOS·REST 는 바로 거절). 사용자 결정 "자동승인".
 * ⚠️ taint 판정만 바꾼다 — 정책 all 은 그대로 묻고, 읽은 결과는 여전히 대화를 오염시킨다.
 */
const DEFAULT_SEARCH_RESULT_READ_TOOLS = DEFAULT_USER_URL_READ_TOOLS;

/**
 * 결과 주소를 위 완화의 근거로 쓰는 검색 도구 — 결과가 검색 provider 가 준 주소 목록(구조화 출처 `sources`)인 도구.
 * 결과 주소를 출처로 내지 않는 조회(fact_check·research_topic)와 읽은 페이지를 출처로 내는 도구(extract_webpage·web_scrape)는 아니다.
 * 운영에서 넓힐 값이 아니라(넓히면 근거가 바뀐다) env 로 받지 않는다.
 */
const SEARCH_RESULT_TOOLS: ReadonlySet<string> = new Set(['web_search']);

/**
 * 오염 **뒤** 검색의 결과 주소도 위 완화(검색 결과 주소 그대로 읽기)의 근거로 삼는다 — 모델은 보통 검색을 두세 번 한 뒤 기사를 읽어, 오염 전 결과만으로는
 * 실사용에서 거의 닿지 않았다. 2026-12-06 운영 v1.162.12: "오늘 한국 주요 뉴스를 찾아서, 그중 기사 두 건은 … 직접 열어 읽은 뒤" 에서 사전 검색 3회 →
 * `web_search` 3회 → 세 번째 검색(오염 뒤)의 결과 주소를 쿼리까지 그대로 읽는 `extract_webpage` 가 120초 카드 뒤 거절, 나머지도 대기 없이 거절돼 기사를
 * 한 건도 못 읽었다. 사용자 결정(2026-12-06) "인정해".
 * 근거가 되는 오염 뒤 검색(services/chat-service/chat-taint-rules `batchTaintJudge().resultBasis`):
 *  - 오염 뒤 검색어 규칙(TAINTED_QUERY)의 **범위·모양 판정이 켜진 채** 그 규칙을 통과해 승인 없이 나간 검색, 또는 사용자가 카드에서 승인한 검색.
 *    거절된 검색은 결과가 없다. 범위(SCOPE_CHECK)나 모양(SHAPE_CHECK) 판정을 env 로 끄면 오염 뒤 검색은 **사용자가 승인한 것만** 근거가 된다 —
 *    `site:<공격자 사이트>`·주소 검색어가 승인 없이 나가 공격자 페이지가 결과가 되기 때문이다. 길이·횟수 상한(MAX_CHARS·MAX_WORDS·MAX_CALLS)은
 *    검색어에 실리는 양을 묶을 뿐 결과가 어디를 가리키는지와 무관해 꺼도 이 판정은 그대로다(읽는 수는 아래 MAX_READS 가 따로 묶는다).
 *  - 결과 목록의 주소만 — 읽은 페이지가 등록한 출처(리디렉션 끝 주소)·페이지 본문 속 링크는 근거가 아니다(오염 전 근거와 같은 규칙).
 *  - 오염 뒤 결과의 호스트는 오염 뒤 검색어 범위 판정의 "아는 호스트" 가 **아니다**(그것은 오염 전 결과·사용자 원문만) — 오염 뒤 결과로 고른 공격자 호스트를
 *    다음 검색의 `site:` 로 쓰는 사슬을 막는다. 사용자가 쓴 `site:` 사이트의 쿼리 읽기 판정(USER_SITE_READ)의 근거도 아니다.
 *  - 배치 단위 — 한 번에 부른 읽기는 같은 배치의 검색 결과를 보지 못하고 골랐으니 그 결과로는 면제하지 않는다(배치가 시작할 때의 근거로 본다).
 * 결과 주소의 데이터 꼴(USER_SITE_READ 의 쿼리·경로 판정)은 보지 않는다 — 주소를 provider 가 정했고 정확히 같아야 해 모델이 데이터를 실을 수 없으며,
 * 정상 기사 주소(`?code=GA6b12953e94833`·Google News 중계 주소)가 걸린다. 공격자가 검색어로 결과를 자기가 색인시킨 페이지로 끌 수는 있어 "어느 결과를
 * 읽었나" 가 새는 통로로 남는다 — 그래서 이 근거로만 묻지 않는 읽기의 수를 한 답변에서 MAX_READS 로 묶는다.
 * ⚠️ taint 판정만 바꾼다 — 정책 all 은 그대로 묻고, 읽은 결과는 여전히 대화를 오염시킨다.
 */
const SEARCH_RESULT_POSTTAINT = {
    /** 오염 뒤 검색 결과를 근거로 삼는가 — CHAT_TOOL_APPROVAL_SEARCH_RESULT_POSTTAINT(false 로 끄면 오염 전 검색 결과만 근거 — #2298 의 동작) */
    ENABLED: boolEnvDefault(process.env.CHAT_TOOL_APPROVAL_SEARCH_RESULT_POSTTAINT, true, true),
    /**
     * 한 답변(부모+서브에이전트 합계)에서 **오염 뒤 검색 결과만을 근거로** 묻지 않고 읽는 수 상한 — 넘으면 묻는다. 오염 전 결과·사용자가 적은 주소·
     * 사용자가 쓴 `site:` 사이트로 묻지 않는 읽기는 세지 않는다. CHAT_TOOL_APPROVAL_SEARCH_RESULT_POSTTAINT_MAX_READS.
     * 0 = 오염 뒤 결과 읽기는 늘 묻는다(위 ENABLED=false 와 같은 효과 — USER_SITE_READ.MAX_QUERY_READS 처럼 끄는 쪽이 넓히는 쪽이라 0 이 가장 엄격하다).
     * 기본 5 — 기사 2~5건 읽기는 통과하고, "어느 결과를 골랐나" 로 새는 양을 한 답변에 약 5 × log2(결과 수) 비트로 묶는다.
     */
    MAX_READS: nonNegativeIntOr(process.env.CHAT_TOOL_APPROVAL_SEARCH_RESULT_POSTTAINT_MAX_READS, 5),
} as const;

/**
 * 오염 뒤 검색어 규칙 — 예외 도구(TAINT_EXEMPT_TOOLS: web_search·fact_check)는 오염 뒤에도 묻지 않고 나가서, 외부 내용에 심긴 지시가 대화 속 내용을
 * 검색어에 실어 검색 provider(Base 의 SearXNG 가 묶는 엔진·Google·Google News·위키백과·DuckDuckGo, 켜진 add-on 검색 provider)로 보낼 수 있다.
 * `site:<공격자 사이트> <비밀>` 은 그 사이트를 색인하는 엔진의 사이트 관리 도구(검색어 통계)로 사이트 쪽에도 보일 수 있다.
 * 검색마다 묻지 않고(S3 의 승인 피로 방지 그대로) **오염된 뒤의 배치에서 고른 검색어** 가 아래에 걸릴 때만 기존 taint 승인 경로로 묻는다
 * (카드가 없는 iOS·REST 는 거절 — 모델에게는 검색어를 줄여 다시 하라는 문구가 간다, prompts/chat-approval):
 *  - 범위(SCOPE_CHECK): 사이트를 지목하는 연산자(`site:`·`inurl:` 등)의 피연산자가 사용자가 이 메시지에 적은 호스트(주소·도메인 꼴 낱말·연산자)도,
 *    오염 전 검색 결과 주소의 호스트도 아니다(그 하위 도메인은 같은 곳으로 본다 — 상위 도메인은 아니다: `site:github.io` 는 남의 페이지를 덮는다).
 *  - 모양(SHAPE_CHECK): 사용자가 적었거나 오염 전 결과에 그대로 나온 것이 아닌 주소, 자격증명·키·토큰·해시 꼴(utils/redact 의 자격증명 패턴 + OPAQUE_TOKEN), 이메일 주소.
 *  - 길이(MAX_CHARS·MAX_WORDS): 정상 검색어는 짧은 자연어다(운영 예: "2026년 12월 5일 오늘 주요 뉴스" 19자, "윤석열 무인기 침투 항소심 징역 23년 선고 12월 5일" 30자·9낱말).
 *  - 횟수(MAX_CALLS): 한 답변(부모와 서브에이전트 합계)에서 위에 걸리지 않고 승인 없이 나간 오염 뒤 검색이 이만큼이면 다음 것은 묻는다. 같은 도구 반복 가드
 *    (LOOP_DETECTION.SAME_TOOL_WARN_AT 3·BREAK_AT 5)는 배치를 실행한 **뒤에** 세고 서브에이전트를 세지 않아, 한 배치에 여러 검색을 몰아 부르면 묶지 못한다.
 * 짧은 자연어 검색어에 몇 낱말을 실어 보내는 것은 결정적 규칙으로 막을 수 없다(남는 위험 — 한 답변에서 최대 MAX_CALLS × MAX_CHARS 자).
 */
const TAINTED_QUERY = {
    /** 검색어를 provider 로 보내는 도구와 그 검색어 인자 — 예외 도구일 때만 본다(예외가 아니면 오염 뒤에 이미 묻는다). 근거가 바뀌는 값이라 env 로 받지 않는다. */
    TOOL_ARGS: { web_search: 'query', fact_check: 'claim', research_topic: 'topic' } as Readonly<Record<string, string>>,
    /** 범위 판정 — CHAT_TOOL_APPROVAL_TAINTED_QUERY_SCOPE(false 로 끔) */
    SCOPE_CHECK: boolEnvDefault(process.env.CHAT_TOOL_APPROVAL_TAINTED_QUERY_SCOPE, true, true),
    /** 모양 판정(주소·자격증명/토큰 꼴·이메일) — CHAT_TOOL_APPROVAL_TAINTED_QUERY_SHAPE(false 로 끔) */
    SHAPE_CHECK: boolEnvDefault(process.env.CHAT_TOOL_APPROVAL_TAINTED_QUERY_SHAPE, true, true),
    /** 검색어 글자 수 상한(코드 포인트) — CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_CHARS(0 = 끔). provider 로 가는 절단 상한(WEB_SEARCH_QUERY_MAX_CHARS 200)보다 좁다 */
    MAX_CHARS: nonNegativeIntOr(process.env.CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_CHARS, 100),
    /** 검색어 낱말 수 상한(공백으로 나눈 수) — CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_WORDS(0 = 끔) */
    MAX_WORDS: nonNegativeIntOr(process.env.CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_WORDS, 20),
    /** 한 답변에서 승인 없이 나가는 오염 뒤 검색 수 상한 — CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_CALLS(0 = 끔) */
    MAX_CALLS: nonNegativeIntOr(process.env.CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_CALLS, 3),
    /** 사이트를 지목하는 검색 연산자와 피연산자(따옴표 묶음 또는 공백·괄호 전까지) — 제외 연산자(`-site:`)는 범위가 아니다. g 플래그: matchAll 로만 쓴다. */
    SCOPE_OPERATOR: /(?:^|[\s(])(?:site|inurl|allinurl|link|related|cache|info):\s*("[^"]*"|[^\s()]+)/gi,
    /** 사용자 글 속 도메인 꼴 낱말(`forum.cosmos.network`, 주소·연산자 안의 호스트 포함) — 사용자가 적은 호스트. g 플래그: matchAll 로만 쓴다. */
    USER_DOMAIN: /(?<![\w@.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?![\w-])/gi,
    /** 키·토큰·해시 꼴 — 영문과 숫자가 섞인 20자 이상 덩어리(하이픈 없이 — 하이픈으로 이은 낱말은 아니다) 또는 UUID. 접두가 있는 자격증명은 utils/redact 가 본다. */
    OPAQUE_TOKEN: /(?<![A-Za-z0-9_+/=])(?=[A-Za-z0-9_+/=]*\d)(?=[A-Za-z0-9_+/=]*[A-Za-z])[A-Za-z0-9_+/=]{20,}|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
    /** 낱말 구분 */
    WORD_SEPARATOR: /\s+/,
} as const;

/**
 * 여러 주인이 하위 도메인을 나눠 쓰는 호스팅·블로그·동적 DNS 도메인(기본) — 사용자가 `site:` 로 이 도메인(또는 그 상위)을 지목해도 페이지 읽기 완화의
 * 근거가 되지 않는다(`site:vercel.app` 를 근거로 `attacker.vercel.app/<비밀>` 을 묻지 않고 읽으면 그 주인이 요청 기록으로 본다). 하위 도메인 하나를
 * 지목한 것(`site:someone.github.io`)은 한 주인의 사이트라 근거가 된다. 공개 접미사 목록(PSL) 전체가 아니라 널리 쓰는 것만 둔다 — 외부 목록을 받지 않는다.
 * 국가 도메인의 2단계(`co.kr`·`co.uk`·`com.au` 등)는 목록 대신 USER_SITE_READ.GENERIC_SECOND_LEVEL 규칙으로 본다.
 */
const DEFAULT_BROAD_SITE_DOMAINS = [
    // 코드 호스팅·정적 사이트·앱 호스팅
    'github.io', 'gitlab.io', 'bitbucket.io', 'codeberg.page', 'pages.dev', 'workers.dev', 'vercel.app', 'now.sh', 'netlify.app',
    'herokuapp.com', 'fly.dev', 'onrender.com', 'railway.app', 'deno.dev', 'glitch.me', 'replit.app', 'repl.co', 'surge.sh',
    'web.app', 'firebaseapp.com', 'appspot.com', 'run.app', 'cloudfunctions.net', 'googleusercontent.com',
    'azurewebsites.net', 'azurestaticapps.net', 'cloudapp.net', 'windows.net', 's3.amazonaws.com', 'amazonaws.com', 'cloudfront.net', 'on.aws',
    'ngrok.io', 'ngrok.app', 'ngrok-free.app', 'trycloudflare.com', 'loca.lt',
    // 블로그·사이트 빌더·문서
    'blogspot.com', 'wordpress.com', 'tumblr.com', 'substack.com', 'medium.com', 'ghost.io', 'wixsite.com', 'weebly.com', 'squarespace.com',
    'webflow.io', 'carrd.co', 'notion.site', 'gitbook.io', 'readthedocs.io', 'neocities.org', 'myshopify.com', 'framer.website', 'framer.app',
    'tistory.com', 'blog.me', 'imweb.me', 'oopy.io', 'cafe24.com', 'mycafe24.com', 'dothome.co.kr',
    // 동적 DNS·IPFS 게이트웨이
    'duckdns.org', 'ddns.net', 'no-ip.org', 'dyndns.org', 'dweb.link',
] as const;

/** 도메인 목록 항목의 앞 `*.`/`.` */
const DOMAIN_ENTRY_PREFIX = /^[*.]+/;

/** PURE: 쉼표 도메인 목록 env 를 기본에 **더한다**(조이는 방향만 — 기본 목록을 env 로 지울 수 없다). 소문자·앞 `.`/`*.` 제거. */
function withExtraDomains(raw: string | undefined, base: readonly string[]): ReadonlySet<string> {
    const extra = (raw ?? '').split(',').map((s) => s.trim().toLowerCase().replace(DOMAIN_ENTRY_PREFIX, '')).filter(Boolean);
    return new Set([...base, ...extra]);
}

/**
 * 오염 문맥에서도 **사용자가 이 메시지에 직접 쓴 `site:` 의 사이트** 를 읽을 때는 taint 로 묻지 않는 페이지 읽기 — 사용자가 검색 범위로 지목한 사이트는
 * 외부 내용을 보고 새로 고른 곳이 아니다(#2293 의 "사용자가 적은 주소" 와 같은 생각을 사용자가 쓴 `site:` 까지 넓힌 것).
 * 2026-12-06 운영 v1.162.11: "site:forum.cosmos.network 최근 한 달 주요 논의를 검색해서 세 가지만 알려줘" 에서 범위 검색 3회 뒤
 * `extract_webpage https://forum.cosmos.network/latest` 가 승인 카드를 117초 기다리다 만료됐고, 모델은 `site:` 없이 다시 검색해 범위 밖 출처 28개를
 * 답에 섞었다. 사용자 결정(2026-12-06) "승인 없이 읽게 해".
 * 근거는 **사용자 원문**(서브에이전트는 부모 턴의 원문)의 `site:` 뿐이다 — 모델이 고른 검색어·검색 결과·읽은 페이지·과제 글의 `site:`, 문장 속 도메인 꼴 낱말,
 * 같은 대화의 앞 턴은 근거가 아니다. 범위 판정(services/chat-service/chat-taint-rules `readsUserSite`):
 *  - 그 호스트와 그 하위 도메인(검색 엔진의 `site:` 가 하위 도메인을 덮는다 — `site:cosmos.network` → `forum.cosmos.network`). 경로를 붙였으면
 *    (`site:github.com/openmake`) 같은 호스트의 그 경로와 그 아래만(#2293 의 "그 아래" 와 같은 규칙, 하위 도메인은 아니다).
 *  - 넓은 도메인은 근거가 아니다 — 레이블 MIN_LABELS 개 미만(`site:com`), `<GENERIC_SECOND_LEVEL>.<2글자 국가 도메인>`(`site:co.kr`), BROAD_DOMAINS 이거나 그 상위.
 *  - http(s)·기본 포트만. 사용자 정보(`user@`)·IP 리터럴·내부용 최상위 도메인(INTERNAL_TLDS)은 면제하지 않는다. SSRF 가드는 도구 안에서 그대로 돈다.
 *  - 지목한 사이트가 남이 글을 쓸 수 있는 곳(포럼·위키)이면 오염된 내용이 그 사이트의 검색·리디렉트 주소에 대화 속 데이터를 실으라고 시킬 수 있다:
 *    쿼리는 QUERY_MAX_CHARS 자 이하이고 주소·도메인 꼴·`//`·자격증명/토큰 꼴·이메일이 없을 때만, 쿼리가 붙은 읽기는 한 답변(부모+서브에이전트)에서
 *    MAX_QUERY_READS 번까지만 면제한다. 경로에 주소·`//`·자격증명·이메일이 든 것(경로형 리디렉트)도 면제하지 않는다.
 * ⚠️ taint 판정만 바꾼다 — 정책 all 은 그대로 묻고, 읽은 결과는 여전히 대화를 오염시킨다.
 */
const USER_SITE_READ = {
    /** 이 완화를 쓰는 페이지 읽기 도구 — CHAT_TOOL_APPROVAL_USER_SITE_READ_TOOLS(쉼표, 설정하면 기본을 대체 — 빈 값이면 이 완화 없이 종전대로 묻는다) */
    TOOLS: parseToolNameSet(process.env.CHAT_TOOL_APPROVAL_USER_SITE_READ_TOOLS, DEFAULT_USER_URL_READ_TOOLS),
    /** 근거가 되는 `site:` 호스트의 레이블 수 하한(`com`·`localhost` 는 아니다). 근거가 바뀌는 값이라 env 로 받지 않는다. */
    MIN_LABELS: 2,
    /** 국가 도메인 아래 여러 주인이 나눠 쓰는 2단계 이름 — `<이 이름>.<2글자 국가 도메인>` 꼴(`co.kr`·`go.kr`·`co.uk`·`com.au`·`or.jp`)은 넓은 도메인이다. */
    GENERIC_SECOND_LEVEL: new Set([
        'ac', 'biz', 'co', 'com', 'ed', 'edu', 'es', 'gen', 'go', 'gob', 'gouv', 'gov', 'govt', 'gv', 'ind', 'info', 'lg', 'ltd',
        'mil', 'ne', 'net', 'nic', 'nom', 'or', 'org', 'pe', 'plc', 're', 'sch',
    ]) as ReadonlySet<string>,
    /** 2글자 국가 최상위 도메인 */
    COUNTRY_TLD: /^[a-z]{2}$/,
    /** 넓은 도메인(기본 DEFAULT_BROAD_SITE_DOMAINS) — CHAT_TOOL_APPROVAL_USER_SITE_READ_BROAD_DOMAINS(쉼표, 기본에 **더한다** — 지울 수 없다) */
    BROAD_DOMAINS: withExtraDomains(process.env.CHAT_TOOL_APPROVAL_USER_SITE_READ_BROAD_DOMAINS, DEFAULT_BROAD_SITE_DOMAINS),
    /** 내부망·특수 용도 최상위 도메인 — 이 아래 호스트는 `site:` 로 지목해도 면제하지 않는다. */
    INTERNAL_TLDS: new Set(['arpa', 'corp', 'home', 'internal', 'intranet', 'lan', 'local', 'localdomain', 'localhost', 'private']) as ReadonlySet<string>,
    /**
     * 면제하는 읽기의 쿼리(`?` 뒤, 디코딩한 `이름=값&…`) 글자 수 상한 — 넘으면 묻는다. CHAT_TOOL_APPROVAL_USER_SITE_READ_QUERY_MAX_CHARS.
     * 0 = 쿼리가 붙은 주소는 모두 묻는다(쿼리 없는 주소만 면제). ⚠️ TAINTED_QUERY.MAX_CHARS 의 "0 = 끔" 과 반대다 — 이 값을 끄는 쪽이 넓히는 쪽이라서.
     * 기본 32 — `page=2`·`period=monthly`·`order=activity&ascending=false`(30자)는 통과하고, 한국어 문장 하나(낱말 열 개 남짓)는 넘는다.
     * 그보다 짧은 자연어 쿼리는 결정적 규칙으로 막을 수 없다 — MAX_QUERY_READS 로 한 답변의 양을 묶는다(남는 위험 MAX_QUERY_READS × QUERY_MAX_CHARS 자).
     */
    QUERY_MAX_CHARS: nonNegativeIntOr(process.env.CHAT_TOOL_APPROVAL_USER_SITE_READ_QUERY_MAX_CHARS, 32),
    /**
     * 한 답변(부모+서브에이전트 합계)에서 이 완화로 묻지 않고 읽는 **쿼리가 붙은** 주소 수 상한 — 넘으면 묻는다. 쿼리 없는 주소는 세지 않는다.
     * CHAT_TOOL_APPROVAL_USER_SITE_READ_MAX_QUERY_READS. 0 = 쿼리가 붙은 주소는 모두 묻는다(QUERY_MAX_CHARS 와 같은 방향).
     */
    MAX_QUERY_READS: nonNegativeIntOr(process.env.CHAT_TOOL_APPROVAL_USER_SITE_READ_MAX_QUERY_READS, 3),
    /** 쿼리 속 도메인 꼴 낱말(`?url=evil.example`·`?next=evil.example/x` — 리디렉트 대상) — TAINTED_QUERY.USER_DOMAIN 과 같은 꼴, 전역 플래그 없이(test 로 쓴다). */
    QUERY_DOMAIN: new RegExp(TAINTED_QUERY.USER_DOMAIN.source, 'i'),
    /** 주소 속 주소 표지 — 스킴 없는 `//host`(프로토콜 상대 주소)와 역슬래시(일부 리디렉터가 `/` 로 읽는다) */
    EMBEDDED_URL_MARK: /\/\/|\\/,
    /** IPv4 리터럴(URL 이 정규화한 점 네 개 꼴) */
    IPV4_LITERAL: /^\d{1,3}(?:\.\d{1,3}){3}$/,
    /** 숫자뿐인 레이블 — 최상위 도메인이 숫자뿐이면 도메인이 아니다(IP 꼴) */
    NUMERIC_LABEL: /^\d+$/,
} as const;

export const CHAT_TOOL_APPROVAL = {
    /** 채팅 기본 승인 정책 — CHAT_TOOL_APPROVAL_POLICY. 조직 하한(TOOL_APPROVAL_POLICY_MIN)과 더 엄격한 쪽을 쓴다. */
    POLICY: parseApprovalPolicy(process.env.CHAT_TOOL_APPROVAL_POLICY) ?? (isProductionEnv() ? 'high-risk' : 'none'),
    /** 승인 대기 상한(ms) — 넘으면 거절(timeout)로 끝낸다. 대화 중이라 agent-task(30분)보다 짧다. CHAT_TOOL_APPROVAL_TIMEOUT_MS */
    TIMEOUT_MS: positiveIntOr(process.env.CHAT_TOOL_APPROVAL_TIMEOUT_MS, 120_000),
    /** 오염 문맥 판정 — 외부 내용(검색·MCP·브라우저 결과)이 들어온 대화에서 읽기 아닌 도구도 묻는다. CHAT_TOOL_APPROVAL_TAINT */
    TAINT_ENABLED: boolEnvDefault(process.env.CHAT_TOOL_APPROVAL_TAINT, true),
    /** 오염 문맥에서도 taint 로 묻지 않는 도구 — CHAT_TOOL_APPROVAL_TAINT_EXEMPT(쉼표, 설정하면 기본을 대체). 위 DEFAULT_TAINT_EXEMPT_TOOLS 주의 참고 */
    TAINT_EXEMPT_TOOLS: parseToolNameSet(process.env.CHAT_TOOL_APPROVAL_TAINT_EXEMPT, DEFAULT_TAINT_EXEMPT_TOOLS),
    /**
     * 사용자가 이 메시지에 적은 주소(그 아래 페이지)를 읽을 때는 taint 로 묻지 않는 페이지 읽기 도구 — CHAT_TOOL_APPROVAL_USER_URL_READ_TOOLS
     * (쉼표, 설정하면 기본을 대체 — 빈 값이면 이 완화 없이 종전대로 묻는다). 위 DEFAULT_USER_URL_READ_TOOLS 주의 참고
     */
    USER_URL_READ_TOOLS: parseToolNameSet(process.env.CHAT_TOOL_APPROVAL_USER_URL_READ_TOOLS, DEFAULT_USER_URL_READ_TOOLS),
    /**
     * 이 답변에서 오염 전에 고른 검색어의 결과 주소를 그대로 읽을 때는 taint 로 묻지 않는 페이지 읽기 도구 — CHAT_TOOL_APPROVAL_SEARCH_RESULT_READ_TOOLS
     * (쉼표, 설정하면 기본을 대체 — 빈 값이면 이 완화 없이 종전대로 묻는다. 사용자가 준 주소 완화와 따로 끈다). 위 DEFAULT_SEARCH_RESULT_READ_TOOLS 주의 참고
     */
    SEARCH_RESULT_READ_TOOLS: parseToolNameSet(process.env.CHAT_TOOL_APPROVAL_SEARCH_RESULT_READ_TOOLS, DEFAULT_SEARCH_RESULT_READ_TOOLS),
    /** 결과 주소를 위 완화의 근거로 쓰는 검색 도구(env 없음) — 위 SEARCH_RESULT_TOOLS 참고 */
    SEARCH_RESULT_TOOLS,
    /** 오염 뒤 검색 결과도 위 완화의 근거로 삼을 때의 조건·상한 — 위 SEARCH_RESULT_POSTTAINT 참고 */
    SEARCH_RESULT_POSTTAINT,
    /** 사용자가 이 메시지에 쓴 `site:` 의 사이트를 읽을 때의 완화 — 위 USER_SITE_READ 참고(services/chat-service/chat-taint-rules readsUserSite) */
    USER_SITE_READ,
    /** 오염 뒤 검색어 규칙 — 위 TAINTED_QUERY 참고(services/chat-service/chat-taint-rules) */
    TAINTED_QUERY,
} as const;
