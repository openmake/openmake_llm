/**
 * 연결된 MCP 서버 목록 — 메시지에 서버 이름이 없어도 모델이 스스로 골라 부를 수 있게, 사용자별 시스템 프롬프트에 싣는 짧은 목록(2026-12-21).
 *
 * 한 줄 = 서버 이름 + 한 줄 소개. 모델은 같은 턴에 메타 도구(서버 이름으로 조회 → 호출)로 고른다 — 앞단 LLM 판단·상시 도구 추가 없음.
 * prefix cache 를 깨지 않게 같은 사용자·같은 상태면 같은 글이다: 서버는 DB 기준(연결 상태와 무관), 줄은 설치 순,
 * 상한을 넘으면 가장 최근에 설치한 것부터 남긴다. 목록이 바뀌는 때는 설치·제거·켜고 끄기와 서버 소개가 처음(또는 달라져) 저장될 때뿐이다.
 *
 * 한 줄 소개는 이 서버를 위해 쓴 글부터: 카탈로그 설명 → 서버가 밝힌 설명 → 확장 설명 → 서버가 밝힌 제목(이름을 다시 적은 것이 아니면)
 * → instructions 첫 줄 → 도구 이름 몇 개. 지어내지 않는다(요약 호출 없음). 서버가 쓴 글은 한 줄 데이터로 다듬는다(`server-text`).
 *
 * @module addons/mcp-runtime/connected-servers
 */
import { MCP_CONNECTED_SERVERS, MCP_SERVER_TEXT } from '../../config/mcp-connected-servers';
import type { ConnectedServerRow, ConnectedServerSource } from './data/mcp-server-introduction-repository';
import { CONNECTED_SERVERS_PROMPT as P } from './connected-servers-prompt';
import { MCP_META_TOOL_NAMES } from './mcp-meta-tools';
import { oneLine } from './server-text';

type Limits = Record<'MAX_SERVERS' | 'MAX_CHARS' | 'INTRO_MAX_CHARS' | 'NAME_MAX_CHARS' | 'FALLBACK_TOOL_NAMES', number>;

const [LIST_TOOL, CALL_TOOL] = MCP_META_TOOL_NAMES;

let registeredSource: ConnectedServerSource | null = null;

/** 목록 조회처 — 런타임 부팅이 DB 저장소를 넣는다. 없으면 목록을 싣지 않는다 */
export function setConnectedServerSource(source: ConnectedServerSource | null): void {
    registeredSource = source;
}

/** PURE: 이 턴에 서버를 조회·호출하는 두 메타 도구가 모두 실리는가 — 아니면 부를 수 없는 것을 알려 주게 된다 */
export function canReachServers(toolNames: readonly string[]): boolean {
    return MCP_META_TOOL_NAMES.every((name) => toolNames.includes(name));
}

const fold = (s: string): string => s.toLowerCase().replace(MCP_SERVER_TEXT.NAME_FOLD_RE, '');

/** PURE: 한 서버의 한 줄 소개 — 없으면 null */
export function introductionOf(row: ConnectedServerRow, limits: Limits = MCP_CONNECTED_SERVERS): string | null {
    const max = limits.INTRO_MAX_CHARS;
    const title = oneLine(row.title, max);
    const candidates = [
        row.catalogDescription,
        row.serverDescription,
        row.extensionDescription,
        title && fold(title) !== fold(row.name) ? title : null,
        row.instructionsLine,
    ];
    for (const c of candidates) {
        const text = oneLine(c, max);
        if (text) return text;
    }
    const tools = row.toolNames.slice(0, limits.FALLBACK_TOOL_NAMES)
        .map((n) => oneLine(n, limits.NAME_MAX_CHARS))
        .filter((n): n is string => n !== null);
    return tools.length > 0 ? oneLine(`${P.toolsPrefix}${tools.join(', ')}`, max) : null;
}

/**
 * PURE: 목록 글 — rows 는 최근 설치 순(조회 순서), total 은 상한 전 전체 개수. 서버가 없으면 undefined.
 * 줄은 설치 순으로 되돌리고, 글자 상한을 넘으면 오래 전에 설치한 줄부터 뺀다(한 줄은 남긴다).
 */
export function formatConnectedServers(rows: readonly ConnectedServerRow[], total: number, limits: Limits = MCP_CONNECTED_SERVERS): string | undefined {
    const lines = [...rows].reverse()
        .map((row) => {
            const name = oneLine(row.name, limits.NAME_MAX_CHARS);
            return name ? P.line(name, introductionOf(row, limits)) : null;
        })
        .filter((l): l is string => l !== null);
    if (lines.length === 0) return undefined;
    let kept = lines;
    while (kept.length > 1 && kept.join('\n').length > limits.MAX_CHARS) kept = kept.slice(1);
    const omitted = Math.max(total, rows.length) - kept.length;
    return [
        P.header,
        P.guide(LIST_TOOL, CALL_TOOL),
        P.openTag,
        ...kept,
        P.closeTag,
        ...(omitted > 0 ? [P.more(omitted, LIST_TOOL)] : []),
    ].join('\n');
}

/** 사용자 한 명의 목록 글 — 조회처가 없거나 상한이 0 이면 undefined */
export async function connectedServersPrompt(userId: string, limits: Limits = MCP_CONNECTED_SERVERS, source = registeredSource): Promise<string | undefined> {
    if (!source || limits.MAX_SERVERS <= 0 || !userId || userId === 'guest') return undefined;
    const { rows, total } = await source.listConnectedServers(userId, limits.MAX_SERVERS);
    return formatConnectedServers(rows, total, limits);
}

/** 요청(Base 가 넘기는 요청 객체) → 그 요청의 목록 글 — 요청이 끝나면 함께 사라진다 */
const promptOfTurn = new WeakMap<object, Promise<string | undefined>>();

/** 한 요청 안에서는 목록을 한 번만 조회한다(계획 단계 문맥 → 시스템 프롬프트). 요청 객체가 없으면 그때그때 조회하고, 실패는 남기지 않는다 */
export function connectedServersPromptOfTurn(userId: string, turn: object | undefined): Promise<string | undefined> {
    if (!turn) return connectedServersPrompt(userId);
    const known = promptOfTurn.get(turn);
    if (known) return known;
    const prompt = connectedServersPrompt(userId);
    promptOfTurn.set(turn, prompt);
    prompt.catch(() => promptOfTurn.delete(turn));
    return prompt;
}
