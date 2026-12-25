/** 연결조차 못 한 호출인지 — 요청이 서버에 닿지 않았으므로 처리도 청구도 없다 @module services/orchestrator/connect-failure */
import { ORCHESTRATOR_CONNECT_FAILURE_CODES } from '../../config/capabilities';

/** fetch 연결 단계 실패 — cause.code(한 단계) 또는 자체 code 가 연결 실패 코드 집합에 있을 때. 문구로 판정하지 않는다 */
export function isConnectFailure(err: unknown): boolean {
    const e = err as { code?: unknown; cause?: unknown } | null;
    const code = (e?.cause as { code?: unknown } | null | undefined)?.code ?? e?.code;
    return typeof code === 'string' && ORCHESTRATOR_CONNECT_FAILURE_CODES.has(code);
}
