/**
 * MCP Sandbox — 브라우저를 띄우는 서버의 자원 상한.
 *
 * 기본 상한(512m·pids 256)으로는 무거운 페이지에서 탭이 죽는다(2026-11-30 실측: 512m 는 OOM,
 * 탭 3개 + 성능 추적이면 pids 256 도달로 브라우저가 끊김, 메모리 최대 1.1~1.6GB).
 * 상한은 예약이 아니지만 Docker VM 이 작은 호스트가 있어(운영 3.8GB) 이 서버들에만 올린다:
 * 이미지의 Chrome 을 쓰는 서버, 브라우저를 띄우는 uvx 패키지(browser-use), Playwright 브라우저를 받아 띄우는 서버(sandbox-playwright).
 *
 * @module mcp/sandbox-browser
 */
import { needsPlaywrightBrowser, uvxPackageName } from './sandbox-playwright';
import { raiseMemory, selfNpxMemory } from './sandbox-self-npx';

/** 이미지의 Chrome(/opt/google/chrome)을 실행하는 npx 패키지 */
const CHROME_NPX_PACKAGES: readonly string[] = ['chrome-devtools-mcp'];

/**
 * 브라우저를 띄우는 uvx 패키지 — 패키지 자리(첫 위치 인자 또는 `--from`)의 이름으로만 판정한다.
 * browser-use(운영 `uvx browser-use==1.0.12 --cli-mcp`) 2026-12-16 격리 실측, 무거운 페이지 6번:
 * 512m/256 은 5번 크래시(oom_kill 7) · 1g/256 은 6/6 이나 oom_kill 3·pids 최고 252 · 1536m/512 는 6/6·oom_kill 0·최고 1.35GB.
 */
const BROWSER_UVX_PACKAGES: readonly string[] = ['browser-use'];

interface BrowserInput { command: string; args: readonly unknown[]; env?: Record<string, string> }

/** PURE: 이미지의 Chrome 을 쓰는 MCP 서버인지. */
function usesSystemChrome(input: BrowserInput): boolean {
    if (input.command !== 'npx') return false;
    return input.args.map(String).some((a) => CHROME_NPX_PACKAGES.some((name) => a === name || a.startsWith(`${name}@`)));
}

/** PURE: 브라우저를 띄우는 uvx 패키지인지(버전·extra 무관, 다른 이름·일반 인자는 아니다). */
function isBrowserUvxPackage(input: BrowserInput): boolean {
    if (input.command !== 'uvx') return false;
    const name = uvxPackageName(input.args);
    return name !== undefined && BROWSER_UVX_PACKAGES.includes(name);
}

/** PURE: 컨테이너 안에서 브라우저를 띄우는 MCP 서버인지. */
function launchesBrowser(input: BrowserInput): boolean {
    return usesSystemChrome(input) || isBrowserUvxPackage(input)
        || needsPlaywrightBrowser({ command: input.command, args: input.args.map(String), env: input.env });
}

interface ResourceLimits { memory: string; pidsLimit: number }

/** 설치를 마치려고 한 번 띄울 때의 메모리 상한 — 실측은 config/mcp-install-recovery */
const DEFAULT_INSTALL_MEMORY = '2g';

/** 이 서버의 상한 (No-Hardcoding — env override). `installing`(설치를 마치려고 한 번 띄우는 것)이면 메모리만 더 올린다. */
export function sandboxResourceLimits(input: BrowserInput & { installing?: boolean }, base: ResourceLimits): ResourceLimits {
    const limits = runningLimits(input, base);
    return input.installing ? { ...limits, memory: raiseMemory(limits.memory, process.env.MCP_SANDBOX_INSTALL_MEMORY, DEFAULT_INSTALL_MEMORY) } : limits;
}

/** 평소 상한. 브라우저 서버는 메모리·PID 를, 설치가 큰 서버(sandbox-self-npx)는 메모리만 올리고, 그 밖의 서버는 기본 상한 그대로. */
function runningLimits(input: BrowserInput, base: ResourceLimits): ResourceLimits {
    if (!launchesBrowser(input)) return { memory: selfNpxMemory(input.command, input.args, base.memory) ?? base.memory, pidsLimit: base.pidsLimit };
    return {
        memory: process.env.MCP_SANDBOX_BROWSER_MEMORY || '1536m',
        pidsLimit: Number(process.env.MCP_SANDBOX_BROWSER_PIDS_LIMIT) || 512,
    };
}
