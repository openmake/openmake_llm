/**
 * 확장 이름 규칙 — 저장할 MCP 서버 이름.
 *
 * MCP 서버는 선언한 키 그대로 저장해 스킬 본문의 참조(`mcp__<키>__…`)가 그대로 이어진다.
 *
 * @module config/extension-naming
 */

/** PURE: 확장 MCP 서버 이름 후보 — 앞에서부터 비어 있는 첫 이름을 쓴다(호출측이 중복을 확인) */
export function mcpServerNameCandidates(extensionName: string, serverKey: string): string[] {
    const prefixed = `${extensionName}-${serverKey}`;
    return serverKey === prefixed ? [serverKey] : [serverKey, prefixed];
}
