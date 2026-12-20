/**
 * 서버 소개 기록 — 연결이 끝난 뒤 서버가 스스로 밝힌 소개를 저장한다(2026-12-21).
 *
 * initialize 응답의 serverInfo.title·description 과 instructions 의 첫 줄, 앞쪽 도구 이름 몇 개. 채팅의 "연결된 MCP 서버" 목록이
 * 카탈로그·확장 설명이 없는 서버(원격 주소 설치 등)의 한 줄 소개로 쓴다. stdio·원격 모두 같은 연결 경로를 지나므로
 * 이미 설치된 서버도 다음 연결 때 채워진다.
 *
 * 연결 동작은 바꾸지 않는다 — 기록은 기다리지 않고 돌며 무엇이 실패해도 연결·도구 호출에 영향이 없다(fail-open).
 * 서버가 보낸 문자열은 한 줄·길이 상한으로 잘라 저장한다(`server-text`).
 *
 * @module addons/mcp-runtime/server-introduction
 */
import { createLogger } from '../../utils/logger';
import { MCP_SERVER_INTRODUCTION as LIMIT } from '../../config/mcp-connected-servers';
import { firstLine, oneLine } from './server-text';

const logger = createLogger('McpServerIntroduction');

export interface ServerIntroduction {
    serverId: string;
    title: string | null;
    description: string | null;
    instructionsLine: string | null;
    toolNames: string[];
}

/** 저장소 — 런타임 부팅이 DB 저장소를 넣는다. 없으면 기록하지 않는다 */
export interface IntroductionSink {
    upsertIntroduction(intro: ServerIntroduction): Promise<void>;
}

/** 소개를 읽는 연결(구조적으로 SDK Client 가 그대로 들어온다) */
export interface IntroductionSource {
    getServerVersion?: () => { title?: unknown; description?: unknown } | undefined;
    getInstructions?: () => string | undefined;
}

let registeredSink: IntroductionSink | null = null;

export function setIntroductionSink(sink: IntroductionSink | null): void {
    registeredSink = sink;
}

/** PURE: 연결에서 소개를 뽑는다 */
export function extractIntroduction(serverId: string, source: IntroductionSource, tools: readonly { name: string }[]): ServerIntroduction {
    const info = source.getServerVersion?.();
    return {
        serverId,
        title: oneLine(info?.title, LIMIT.TEXT_MAX_CHARS),
        description: oneLine(info?.description, LIMIT.TEXT_MAX_CHARS),
        instructionsLine: firstLine(source.getInstructions?.(), LIMIT.TEXT_MAX_CHARS),
        toolNames: tools.slice(0, LIMIT.TOOL_NAMES)
            .map((t) => oneLine(t.name, LIMIT.TOOL_NAME_MAX_CHARS))
            .filter((n): n is string => n !== null),
    };
}

/** 연결 직후 호출 — 반환 promise 는 reject 하지 않는다. 저장소가 없으면 즉시 끝난다 */
export async function recordIntroduction(
    config: { id: string; name: string },
    source: IntroductionSource,
    tools: readonly { name: string }[],
    sink?: IntroductionSink,
): Promise<void> {
    const target = sink ?? registeredSink;
    if (!target) return;
    try {
        await target.upsertIntroduction(extractIntroduction(config.id, source, tools));
    } catch (err) {
        logger.debug(`"${config.name}" 서버 소개 기록 실패(무시): ${err instanceof Error ? err.message : String(err)}`);
    }
}
