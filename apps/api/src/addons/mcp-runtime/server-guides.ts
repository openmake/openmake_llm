/**
 * 서버별 산출물 안내 — 특정 MCP 서버를 산출물 작성에 쓰는 안내(`server-guides-prompt`)를, 그 서버를 이 턴에 부를 수 있을 때만 싣는다(2026-12-21).
 *
 * 종전에는 Base 산출물 안내(정적 블록)가 이 글을 모든 사용자·모든 턴에 고정으로 실어, 그 서버가 없는 사용자의 산출물 턴에서도
 * 모델이 메타 도구로 없는 서버를 조회했다(앞 묶음 실측: 서버 목록 없이 3/4, 목록 있으면 4/4). 이제 이 add-on 이 사용자별 조각
 * (`userSystemPromptPart` — 동적 경계 뒤, 같은 사용자·같은 상태면 같은 글)으로 싣는다. 사용자 사이 공유 정적 prefix 는 그대로다.
 *
 * 부를 수 있다(둘 중 하나):
 *  - 이 턴의 도구에 그 서버 도구(`서버::도구`)가 직접 실렸다 — 메시지에 서버 이름이 있는 턴 등(전역·공유 서버 포함).
 *  - 사용자의 연결된 서버(연결된 서버 목록과 같은 조건 — 본인·켜짐·자동 실행·승인됨, DB 기준)에 그 서버가 있고 두 메타 도구가
 *    이 턴에 실렸다 — 산출물 턴 규칙(다른 곳의 자료를 쓰라는 말이 있을 때만 — `chat-integration`)·내부 전용 턴·도구를 못 쓰는
 *    모델에서 메타 도구가 빠지면 안내도 빠진다.
 * 그리고 이 턴에 Base 산출물 안내가 실렸을 때만 — 산출물을 끈 사용자·보고서 턴에는 종전에도 없었다.
 * 서버 이름은 별칭 규칙으로 맞춘다 — 안내의 `<키>::<도구>` 호출이 그 서버로 이어지는 규칙(`tool-name-alias`)과 같다.
 *
 * @module addons/mcp-runtime/server-guides
 */
import type { ConnectedServerNameSource } from './data/mcp-server-introduction-repository';
import { canReachServers } from './connected-servers';
import { serverOfToolName } from './mcp-meta-tools';
import { SERVER_ARTIFACT_GUIDES, type ServerGuideText } from './server-guides-prompt';
import { serverMatchesAliasKey } from './tool-name-alias';

let registeredSource: ConnectedServerNameSource | null = null;

/** 연결된 서버 이름 조회처 — 런타임 부팅이 DB 저장소를 넣는다. 없으면 직접 실린 서버 도구로만 판정한다 */
export function setServerGuideSource(source: ConnectedServerNameSource | null): void {
    registeredSource = source;
}

export interface ServerGuideInput {
    userId: string;
    /** 이 턴에 모델에게 실리는 도구 이름 */
    toolNames: readonly string[];
    /** 응답 언어 판정값 — 'ko' 면 한국어 글, 그 밖은 영어 글(산출물 안내와 같은 규칙) */
    language?: string;
    /** 이 턴에 Base 산출물 안내가 실렸는가 */
    artifactGuide?: boolean;
}

/** PURE: 이 턴에 직접 실린 서버 도구들의 서버 이름 */
const directServers = (toolNames: readonly string[]): string[] =>
    toolNames.map(serverOfToolName).filter((server): server is string => server !== null);

const refersTo = (servers: readonly string[], key: string): boolean => servers.some((server) => serverMatchesAliasKey(server, key));

/**
 * 이 턴에 실을 서버별 산출물 안내 — 없으면 undefined. 여러 서버면 안내 표의 순서대로 잇는다.
 * DB 는 직접 실린 도구만으로 정해지지 않고 두 메타 도구가 실린 턴에만 묻는다(이름만, 상한 없음).
 */
export async function serverGuidesPrompt(
    input: ServerGuideInput,
    guides: Readonly<Record<string, ServerGuideText>> = SERVER_ARTIFACT_GUIDES,
    source: ConnectedServerNameSource | null = registeredSource,
): Promise<string | undefined> {
    const { userId, toolNames, language, artifactGuide } = input;
    const keys = Object.keys(guides);
    if (!artifactGuide || keys.length === 0 || !userId || userId === 'guest') return undefined;
    const direct = directServers(toolNames);
    let usable = keys.filter((key) => refersTo(direct, key));
    if (usable.length < keys.length && source && canReachServers(toolNames)) {
        const connected = await source.listConnectedServerNames(userId);
        usable = keys.filter((key) => refersTo(direct, key) || refersTo(connected, key));
    }
    if (usable.length === 0) return undefined;
    const lang: keyof ServerGuideText = language === 'ko' ? 'ko' : 'en';
    return usable.map((key) => guides[key][lang]).join('\n\n');
}
