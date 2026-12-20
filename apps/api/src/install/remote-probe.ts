/**
 * 원격 주소가 MCP 서버인가 — initialize 요청 한 번(SSRF 가드 경유, 자격증명 없음). 소개 페이지나 문서 주소를 서버로 설치하지 않게 한다.
 *
 * 응답에 서버가 밝힌 자기 소개(serverInfo 의 이름·판)가 있으면 함께 돌려준다 — 이름이 없는 원격 설치의 이름 후보다.
 * 계획을 만들 때 이미 하던 요청의 응답을 읽는 것이라 새 접속을 더하지 않는다. 믿을 수 없는 입력이라 길이만 자르고
 * 쓰는 쪽(`install/launch-command` `serverKeyOfServerInfo`)이 허용 글자로 바꾼다.
 *
 * @module install/remote-probe
 */
import { readBodyCapped } from '../agents/git-ingest/capped-body';
import { APP_VERSION } from '../config/constants';
import { REMOTE_PROBE } from '../config/install-source';
import { safeFetch } from '../security/ssrf-guard';
import { declObject, declText } from '../utils/mcp-server-declaration';
import { createLogger } from '../utils/logger';

const logger = createLogger('RemoteProbe');

/** mcp = MCP 응답, sign_in = 로그인이 먼저 필요, other = MCP 서버가 아니다, unreachable = 연결하지 못했다 */
export type RemoteProbeState = 'mcp' | 'sign_in' | 'other' | 'unreachable';
/** 서버가 initialize 응답에 밝힌 것 — 믿을 수 없는 입력(길이만 잘랐다) */
export interface RemoteServerInfo { name?: string; version?: string }
export interface RemoteProbeResult { state: RemoteProbeState; serverInfo?: RemoteServerInfo }
export type RemoteProbe = (url: string) => Promise<RemoteProbeResult>;

/** JSON-RPC 응답의 result.serverInfo — 없거나 모양이 다르면 undefined */
function serverInfoOf(message: unknown): RemoteServerInfo | undefined {
    const info = declObject(declObject(declObject(message)?.result)?.serverInfo);
    const name = declText(info?.name, REMOTE_PROBE.INFO_MAX_CHARS);
    const version = declText(info?.version, REMOTE_PROBE.INFO_MAX_CHARS);
    return name || version ? { ...(name ? { name } : {}), ...(version ? { version } : {}) } : undefined;
}

function parseJson(text: string): unknown {
    try { return JSON.parse(text); } catch { return undefined; }
}

/** 스트림(SSE) 글에서 끝난 이벤트들의 첫 JSON-RPC 응답 — `ended` 면 마지막 조각도 끝난 이벤트로 본다 */
function firstEventMessage(text: string, ended: boolean): unknown {
    const events = text.split(/\r?\n\r?\n/);
    for (const event of ended ? events : events.slice(0, -1)) {
        const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
        const message = data ? declObject(parseJson(data)) : null;
        if (message && 'result' in message) return message;
    }
    return undefined;
}

/**
 * 스트림 응답의 첫 JSON-RPC 응답 — 크기 상한과 짧은 시간(`STREAM_READ_MS`) 안에서만 읽고 끊는다. 응답을 보낸 뒤 스트림을
 * 열어 두는 서버가 있어 끝까지 기다리지 않는다. 못 읽으면 undefined(MCP 서버라는 판정은 그대로).
 */
async function firstStreamMessage(res: Response): Promise<unknown> {
    const reader = res.body?.getReader();
    if (!reader) return undefined;
    const decoder = new TextDecoder();
    let text = '';
    let total = 0;
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), REMOTE_PROBE.STREAM_READ_MS); });
    try {
        while (total < REMOTE_PROBE.MAX_BYTES) {
            const chunk = await Promise.race([reader.read(), expired]);
            if (!chunk) return undefined;
            if (chunk.done) return firstEventMessage(text + decoder.decode(), true);
            total += chunk.value.byteLength;
            text += decoder.decode(chunk.value, { stream: true });
            const found = firstEventMessage(text, false);
            if (found !== undefined) return found;
        }
        return undefined;
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
        await reader.cancel().catch(() => undefined);
    }
}

export const probeRemoteMcp: RemoteProbe = async (url) => {
    try {
        const res = await safeFetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': REMOTE_PROBE.PROTOCOL_VERSION },
            body: JSON.stringify({
                jsonrpc: '2.0', id: 1, method: 'initialize',
                params: { protocolVersion: REMOTE_PROBE.PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'openmake', version: APP_VERSION } },
            }),
            signal: AbortSignal.timeout(REMOTE_PROBE.TIMEOUT_MS),
        });
        if (res.status === 401 || res.status === 403) { await res.body?.cancel().catch(() => undefined); return { state: 'sign_in' }; }
        const type = res.headers.get('content-type') ?? '';
        if (/text\/event-stream/i.test(type)) {
            if (!res.ok) { await res.body?.cancel().catch(() => undefined); return { state: 'other' }; }
            const serverInfo = serverInfoOf(await firstStreamMessage(res));
            return { state: 'mcp', ...(serverInfo ? { serverInfo } : {}) };
        }
        const body = new TextDecoder().decode(await readBodyCapped(res, REMOTE_PROBE.MAX_BYTES, 'PROBE_TOO_LARGE:'));
        // 오류 응답이어도 JSON-RPC 면 MCP 서버다(세션·버전·헤더를 요구하는 서버)
        if (!/"jsonrpc"\s*:\s*"2\.0"/.test(body)) return { state: 'other' };
        const serverInfo = serverInfoOf(parseJson(body));
        return { state: 'mcp', ...(serverInfo ? { serverInfo } : {}) };
    } catch (e) {
        logger.info(`원격 MCP 확인 실패: ${e instanceof Error ? e.message : String(e)}`);
        return { state: e instanceof Error && e.message.startsWith('PROBE_TOO_LARGE') ? 'other' : 'unreachable' };
    }
};
