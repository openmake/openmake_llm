/**
 * 설치 계획용 MCP 서버 안내 — Base 포트 `runtime-ports/mcp-install-hints` 에 등록한다.
 *
 * 연결 전이라 서버 선언값(전송·주소)만 본다: 전송 퇴역·엔드포인트 이동은 MCP-3 규칙표(`transport-notices`)를 그대로 쓰고,
 * 원격(HTTP) 서버는 승인 뒤 OAuth 로그인이 필요할 수 있음을 알린다. 선언 확장은 연결해야 알 수 있어 여기서 내지 않는다.
 *
 * @module addons/mcp-runtime/install-hints
 */
import type { McpInstallHint, McpInstallHintInput } from '../../runtime-ports/mcp-install-hints';
import { computeTransportNotice, type TransportNoticeCode } from './transport-notices';

const TRANSPORT_HINTS: Readonly<Record<TransportNoticeCode, { code: string; message: string }>> = {
    'endpoint-moved': { code: 'ENDPOINT_MOVED', message: '이 주소는 다른 곳으로 옮겨집니다' },
    'endpoint-sunset': { code: 'ENDPOINT_SUNSET', message: '이 주소는 종료됩니다' },
    'deprecated-transport': { code: 'DEPRECATED_TRANSPORT', message: '더 쓰지 않는 연결 방식(SSE)입니다' },
};

export function mcpInstallHints(entry: McpInstallHintInput): McpInstallHint[] {
    const hints: McpInstallHint[] = [];
    const notice = computeTransportNotice({ transportType: entry.transportType, url: entry.url ?? null });
    if (notice) {
        const { code, message } = TRANSPORT_HINTS[notice.code];
        const detail = [notice.sunsetDate, notice.replacementUrl].filter((v) => v !== null).join(' → ');
        hints.push(detail ? { code, message: `${message} (${detail})`, detail } : { code, message });
    }
    if (entry.transportType !== 'stdio') hints.push({ code: 'REMOTE_AUTH_MAY_BE_REQUIRED', message: '설치한 뒤 로그인이 필요할 수 있습니다' });
    return hints;
}
