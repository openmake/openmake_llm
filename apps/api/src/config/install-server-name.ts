/**
 * 설치할 MCP 서버의 이름 짓기(`install/launch-command` `serverKeyOfUrl`·`serverKeyOfServerInfo`) — 이름 붙은 값 (L2 config).
 *
 * 원격 주소로 설치하는 서버는 이름이 원본에 없다. 서버가 initialize 응답에 밝힌 이름(serverInfo.name)을 먼저 쓰고,
 * 그것이 없거나 쓸 수 없으면 주소의 호스트(등록 도메인의 이름 조각)에서, 그것도 없으면 경로에서 뽑는다.
 * 이름은 도구 이름공간(`이름::도구`)이자 채팅의 서버 언급 판정 키다.
 *
 * @module config/install-server-name
 */

/**
 * 국가 도메인의 2단계 공공 접미사 — 이 두 조각을 함께 떼야 그 앞이 등록 도메인이다(`www.law.go.kr` → `law`).
 * 공공 접미사 목록(PSL) 전체를 들이지 않고, 주소에서 이름을 뽑을 때 틀리기 쉬운 흔한 것만 둔다 — 여기 없는 접미사는
 * 마지막 한 조각만 뗀다(종전 규칙). 사설 호스팅 접미사(`workers.dev` 등)는 넣지 않는다.
 */
export const SECOND_LEVEL_PUBLIC_SUFFIXES: ReadonlySet<string> = new Set([
    // 한국
    'ac.kr', 'co.kr', 'es.kr', 'go.kr', 'hs.kr', 'kg.kr', 'mil.kr', 'ms.kr', 'ne.kr', 'or.kr', 'pe.kr', 're.kr', 'sc.kr',
    // 일본
    'ac.jp', 'ad.jp', 'co.jp', 'ed.jp', 'go.jp', 'gr.jp', 'lg.jp', 'ne.jp', 'or.jp',
    // 영국
    'ac.uk', 'co.uk', 'gov.uk', 'ltd.uk', 'me.uk', 'net.uk', 'nhs.uk', 'org.uk', 'plc.uk', 'sch.uk',
    // 호주·뉴질랜드
    'asn.au', 'com.au', 'edu.au', 'gov.au', 'id.au', 'net.au', 'org.au', 'ac.nz', 'co.nz', 'govt.nz', 'net.nz', 'org.nz',
    // 중국·대만·홍콩·싱가포르
    'ac.cn', 'com.cn', 'edu.cn', 'gov.cn', 'net.cn', 'org.cn', 'com.tw', 'edu.tw', 'gov.tw', 'idv.tw', 'net.tw', 'org.tw',
    'com.hk', 'edu.hk', 'gov.hk', 'net.hk', 'org.hk', 'com.sg', 'edu.sg', 'gov.sg', 'net.sg', 'org.sg',
    // 그 밖
    'ac.in', 'co.in', 'gov.in', 'net.in', 'org.in', 'ac.id', 'co.id', 'go.id', 'or.id', 'ac.th', 'co.th', 'go.th', 'or.th',
    'com.my', 'gov.my', 'com.ph', 'gov.ph', 'com.vn', 'gov.vn', 'com.br', 'gov.br', 'net.br', 'org.br', 'com.mx', 'gob.mx',
    'com.ar', 'gob.ar', 'ac.za', 'co.za', 'gov.za', 'org.za', 'com.tr', 'gov.tr', 'ac.il', 'co.il', 'gov.il', 'org.il',
]);

/** 호스트에서 건너뛰는 조각 — 서비스 이름이 아니라 용도를 나타낸다(`mcp.context7.com` → `context7`) */
export const GENERIC_HOST_LABELS: ReadonlySet<string> = new Set(['www', 'mcp', 'api', 'server']);

/**
 * 이름으로 쓰기에 너무 일반적인 낱말 — 서버가 밝힌 이름·경로 조각을 `-`·`_` 로 나눈 조각이 모두 이것(또는 번호)이면
 * 다음 후보로 넘어간다(`mcp-server`·`fastmcp`·`example-server-2`). 하나라도 아니면 그대로 쓴다(`law-mcp`).
 */
export const GENERIC_SERVER_NAME_TOKENS: ReadonlySet<string> = new Set([
    'api', 'app', 'basic', 'default', 'demo', 'example', 'fastmcp', 'http', 'https', 'js', 'local', 'localhost', 'mcp', 'my',
    'modelcontextprotocol', 'node', 'none', 'null', 'py', 'python', 'remote', 'sample', 'sdk', 'server', 'servers', 'service',
    'simple', 'sse', 'stdio', 'streamable', 'test', 'tool', 'tools', 'ts', 'typescript', 'undefined', 'unknown', 'unnamed', 'untitled',
]);

/** 번호 조각(`2`·`v1`) — 일반 낱말과 같이 본다 */
export const GENERIC_SERVER_NAME_NUMBER_RE = /^v?\d+$/;

export const SERVER_NAME_LIMITS = {
    /** 이보다 짧은 이름은 쓰지 않는다 */
    MIN_CHARS: 2,
} as const;

/**
 * 서버가 밝힌 판(serverInfo.version)을 확장 버전으로 쓰는 조건 — 매니페스트 버전 상한(40자)·글자. 넘으면 빌드 꼬리(`+…`)를
 * 떼 보고, 그래도 맞지 않으면 버전 없음(`UNVERSIONED`)으로 둔다. 업데이트 판정은 버전이 아니라 고정 커밋이라 표시용이다.
 */
export const SERVER_INFO_VERSION = {
    MAX_CHARS: 40,
    RE: /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/,
} as const;
