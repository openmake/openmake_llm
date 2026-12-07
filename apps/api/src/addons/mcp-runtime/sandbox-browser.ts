/**
 * MCP Sandbox — 브라우저를 띄우는 서버의 자원 상한.
 *
 * 기본 상한(512m·pids 256)으로는 무거운 페이지에서 탭이 죽는다(2026-11-30 실측: 512m 는 OOM,
 * 탭 3개 + 성능 추적이면 pids 256 도달로 브라우저가 끊김, 메모리 최대 1.1~1.6GB).
 * 상한은 예약이 아니지만 Docker VM 이 작은 호스트가 있어(운영 3.8GB) 이 서버들에만 올린다:
 * 이미지의 Chrome 을 쓰는 서버와 Playwright 브라우저를 받아 띄우는 서버(sandbox-playwright).
 *
 * @module mcp/sandbox-browser
 */
import { needsPlaywrightBrowser } from './sandbox-playwright';

/** 이미지의 Chrome(/opt/google/chrome)을 실행하는 npx 패키지 */
const CHROME_NPX_PACKAGES: readonly string[] = ['chrome-devtools-mcp'];

interface BrowserInput { command: string; args: readonly unknown[]; env?: Record<string, string> }

/** PURE: 이미지의 Chrome 을 쓰는 MCP 서버인지. */
function usesSystemChrome(input: BrowserInput): boolean {
    if (input.command !== 'npx') return false;
    return input.args.map(String).some((a) => CHROME_NPX_PACKAGES.some((name) => a === name || a.startsWith(`${name}@`)));
}

/** PURE: 컨테이너 안에서 브라우저를 띄우는 MCP 서버인지. */
function launchesBrowser(input: BrowserInput): boolean {
    return usesSystemChrome(input) || needsPlaywrightBrowser({ command: input.command, args: input.args.map(String), env: input.env });
}

interface ResourceLimits { memory: string; pidsLimit: number }

/** 브라우저 서버의 상한 (No-Hardcoding — env override). 그 밖의 서버는 기본 상한 그대로. */
export function sandboxResourceLimits(input: BrowserInput, base: ResourceLimits): ResourceLimits {
    if (!launchesBrowser(input)) return { memory: base.memory, pidsLimit: base.pidsLimit };
    return {
        memory: process.env.MCP_SANDBOX_BROWSER_MEMORY || '1536m',
        pidsLimit: Number(process.env.MCP_SANDBOX_BROWSER_PIDS_LIMIT) || 512,
    };
}
