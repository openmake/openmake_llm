/**
 * 격리 컨테이너에서 실행하는 MCP 서버의 사용 통계 전송을 끄는 기본 env (L2 config).
 *
 * 여러 MCP 서버가 도구 이름·방문한 도메인·실행 환경 같은 사용 통계를 제작사로 보내고, 기본값이 켜짐이다.
 * 사용자가 알고 켠 것이 아니므로 끄고 시작한다. 서버 설정의 env 에 같은 키를 적으면 그 값이 이긴다.
 *
 * @module config/mcp-telemetry-opt-out
 */
export const MCP_TELEMETRY_OPT_OUT_ENV: Readonly<Record<string, string>> = {
    /** 여러 도구가 함께 쓰는 관례(playwright-mcp 등) */
    DO_NOT_TRACK: '1',
    /** chrome-devtools-mcp */
    CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: 'true',
    /** browser-use */
    ANONYMIZED_TELEMETRY: 'false',
    /** @wonderwhy-er/desktop-commander */
    DESKTOP_COMMANDER_DISABLE_TELEMETRY: '1',
    /** @anthropic-ai/claude-agent-sdk 를 품은 서버(ruflo·agentic-flow 등) */
    DISABLE_TELEMETRY: '1',
};
