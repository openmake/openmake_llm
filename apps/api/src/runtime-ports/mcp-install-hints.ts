/**
 * MCP 서버 설치 안내 포트 — 설치 계획이 MCP 서버 정의에 전송·인증 안내를 붙이는 길.
 *
 * 판정 규칙(전송 퇴역 일정·원격 인증 등)은 MCP 런타임 add-on 이 안다. Base 는 이 포트만 부르고(Base→add-on import 금지),
 * 등록이 없거나 판정이 실패하면 빈 목록(fail-open — 계획은 그 안내만 빠진다).
 *
 * @module runtime-ports/mcp-install-hints
 */
import { createLogger } from '../utils/logger';

const logger = createLogger('McpInstallHints');

/** 판정에 넘기는 MCP 서버 정의(연결 전 — 선언값만) */
export interface McpInstallHintInput {
    name: string;
    transportType: string;
    url?: string | null;
    command?: string | null;
}

/** 안내 한 건 — 화면은 code 로 문구를 고르고, 모르는 code 는 message 를 보인다. detail 은 날짜·대체 주소 등 */
export interface McpInstallHint {
    code: string;
    message: string;
    detail?: string;
}

export type McpInstallHintProvider = (entry: McpInstallHintInput) => McpInstallHint[];

let provider: McpInstallHintProvider | null = null;

/** add-on 이 부팅 때 등록한다. 해제 함수를 돌려준다(뒤에 등록한 것이 이긴다). */
export function registerMcpInstallHints(p: McpInstallHintProvider): () => void {
    provider = p;
    return () => { if (provider === p) provider = null; };
}

/** 등록된 판정으로 경고를 계산한다 — 등록 없음·실패면 빈 배열 */
export function getMcpInstallHints(entry: McpInstallHintInput): McpInstallHint[] {
    if (!provider) return [];
    try {
        return provider(entry);
    } catch (e) {
        logger.warn(`MCP 설치 안내 판정 실패(fail-open): ${e instanceof Error ? e.message : String(e)}`);
        return [];
    }
}
