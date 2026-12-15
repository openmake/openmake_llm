/**
 * 동봉 파일로 실행하는 MCP 서버(`node ${CLAUDE_PLUGIN_ROOT}/server.mjs`) — 실행 직전 DB 의 파일을 펼쳐 둘 호스트 폴더.
 * 컨테이너에 읽기 전용으로 마운트하므로 docker 데몬이 보는 경로여야 한다(macOS Colima 는 홈 아래만 공유한다).
 * MCP_SANDBOX_BUNDLE_ROOT, 없으면 작업 공간 폴더(TASK_SANDBOX_ROOT — 설치기가 Colima 공유 경로로 둔다) 옆의 `mcp-bundles`,
 * 그것도 없으면 /tmp 아래.
 *
 * @module config/mcp-sandbox-bundles
 */
export const MCP_SANDBOX_BUNDLES = {
    ROOT: process.env.MCP_SANDBOX_BUNDLE_ROOT
        || (process.env.TASK_SANDBOX_ROOT ? `${process.env.TASK_SANDBOX_ROOT.replace(/\/+$/, '').replace(/\/[^/]*$/, '')}/mcp-bundles` : '/tmp/openmake-mcp-bundles'),
    /** 컨테이너 안 플러그인 폴더(`${CLAUDE_PLUGIN_ROOT}`) */
    CONTAINER_DIR: '/plugin',
} as const;
