/**
 * 원격 주소가 MCP 서버인가 — initialize 요청 한 번(SSRF 가드 경유, 자격증명 없음). 소개 페이지나 문서 주소를 서버로 설치하지 않게 한다.
 *
 * @module install/remote-probe
 */
import { readBodyCapped } from '../agents/git-ingest/capped-body';
import { APP_VERSION } from '../config/constants';
import { REMOTE_PROBE } from '../config/install-source';
import { safeFetch } from '../security/ssrf-guard';
import { createLogger } from '../utils/logger';

const logger = createLogger('RemoteProbe');

/** mcp = MCP 응답, sign_in = 로그인이 먼저 필요, other = MCP 서버가 아니다, unreachable = 연결하지 못했다 */
export type RemoteProbeResult = 'mcp' | 'sign_in' | 'other' | 'unreachable';
export type RemoteProbe = (url: string) => Promise<RemoteProbeResult>;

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
        if (res.status === 401 || res.status === 403) { await res.body?.cancel().catch(() => undefined); return 'sign_in'; }
        const type = res.headers.get('content-type') ?? '';
        if (/text\/event-stream/i.test(type)) { await res.body?.cancel().catch(() => undefined); return res.ok ? 'mcp' : 'other'; }
        const body = new TextDecoder().decode(await readBodyCapped(res, REMOTE_PROBE.MAX_BYTES, 'PROBE_TOO_LARGE:'));
        // 오류 응답이어도 JSON-RPC 면 MCP 서버다(세션·버전·헤더를 요구하는 서버)
        return /"jsonrpc"\s*:\s*"2\.0"/.test(body) ? 'mcp' : 'other';
    } catch (e) {
        logger.info(`원격 MCP 확인 실패: ${e instanceof Error ? e.message : String(e)}`);
        return e instanceof Error && e.message.startsWith('PROBE_TOO_LARGE') ? 'other' : 'unreachable';
    }
};
