/**
 * 매니페스트(plugin.json·marketplace.json)가 없는 저장소의 설치 원본 판정 — 이름 붙은 값 (L2 config).
 * @module config/extension-source
 */

/** server.json `$schema` — 공식 주소의 날짜판만. 모르는 형식을 추측해서 읽지 않는다 */
export const SERVER_JSON_SCHEMA_RE = /^https:\/\/static\.modelcontextprotocol\.io\/schemas\/\d{4}-\d{2}-\d{2}\/server\.schema\.json$/;

/** 선언 이름이 이것뿐이면 어느 서버인지 알 수 없다 — 저장소 이름을 쓴다 */
export const GENERIC_SERVER_NAMES: ReadonlySet<string> = new Set(['mcp', 'server', 'mcp-server']);

/** 명령 인자에 넣어도 되는 값 — 공백·제어문자·셸 문자가 없어야 한다 */
export const PACKAGE_ARG_SAFE_RE = /^[^\s;&|`$<>\\"'(){}\x00-\x1f]{1,500}$/;

/** 옮기지 않아도 동작이 같은 실행기 인자(이미 붙인다) */
export const IGNORABLE_RUNTIME_ARGS: ReadonlySet<string> = new Set(['-y', '--yes']);

export const EXTENSION_SOURCE_LIMITS = {
    /** 후보 목록에 싣는 하위 server.json 수 */
    MAX_NESTED_SERVERS: 30,
    MAX_PACKAGE_ARGS: 40,
} as const;
