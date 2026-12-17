/**
 * MCP 런타임이 Base 레지스트리에 얹는 기여 — CLI 명령과 첫 실행 셋업 훅 (2026-09-19).
 * 순수 데이터여야 한다(부팅 초기에 읽힌다) — 실제 코드는 `entry` 참조로 늦게 로드된다.
 *
 * @module addons/mcp-runtime/contributions
 */
import type { AddonContribution } from '../../addon-host/contributions';
import { MCP_META_TOOL_NAMES } from './mcp-meta-tools';

const [MCP_LIST_TOOLS_NAME, MCP_CALL_NAME] = MCP_META_TOOL_NAMES;

export const mcpRuntimeContributions: AddonContribution = {
    // 목록 조회 결과는 "mcp_call 로 호출하라"는 도구 목록뿐이라, mcp_call 이 막힌 실행(정책 none 등)에서는 받아 놓고 쓸 수 없다.
    // resources·prompts 메타 도구는 그 자체로 읽기가 끝나므로 선언하지 않는다.
    toolRequires: { [MCP_LIST_TOOLS_NAME]: [MCP_CALL_NAME] },
    cliCommands: [
        { name: 'mcp', description: 'MCP 서버 모드로 실행', entry: 'cli-mcp-server#runMcpServerMode' },
    ],
    firstRunHooks: ['first-run#applySandboxDefault'],
    settings: [
        // MCP-2 협상 방식(기본 legacy) — auto 면 새 방식(server/discover)을 먼저 시도하고 안 되면 구 방식으로 폴백한다.
        { key: 'MCP_PROTOCOL_NEGOTIATION', group: 'agent', secret: false, requiresRestart: false, validate: 'oneOf', allowedValues: ['legacy', 'auto'] },
        // MCP-2 탐지 타임아웃(ms, 기본 5000·범위 500~60000) — stdio 서버가 이 안에 답하지 않으면 구 방식으로 본다.
        { key: 'MCP_NEGOTIATION_PROBE_TIMEOUT_MS', group: 'agent', secret: false, requiresRestart: false, validate: 'nonNegativeInt' },
    ],
};
