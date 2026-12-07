/** 이미지의 Chrome 을 쓰는 MCP 서버만 자원 상한이 커진다(swap 은 계속 막는다). */
import { buildDockerArgs, type SandboxConfig } from '../sandbox-docker';

const cfg: SandboxConfig = {
    enabled: true, dockerPath: 'docker', image: 'img', cacheVolume: 'c', memory: '512m', pidsLimit: 256,
    cpus: '1.0', user: '1000:1000', readonly: true, ownerPid: 1, userEgress: true,
};
const limits = (command: string, args: string[]) => {
    const a = buildDockerArgs({ command, args, serverId: 's', network: 'none' }, cfg);
    const of = (k: string) => a[a.indexOf(k) + 1];
    return [of('--memory'), of('--memory-swap'), of('--pids-limit')];
};

afterEach(() => { delete process.env.MCP_SANDBOX_BROWSER_MEMORY; delete process.env.MCP_SANDBOX_BROWSER_PIDS_LIMIT; });

it('chrome-devtools-mcp 는 버전·앞 옵션과 무관하게 큰 상한, swap 은 메모리와 같은 값', () => {
    expect(limits('npx', ['-y', 'chrome-devtools-mcp@latest'])).toEqual(['1536m', '1536m', '512']);
    expect(limits('npx', ['--prefix', '/x', 'chrome-devtools-mcp'])).toEqual(['1536m', '1536m', '512']);
});

it('그 밖의 서버는 기본 상한', () => {
    expect(limits('npx', ['-y', 'chrome-devtools-mcp-evil'])).toEqual(['512m', '512m', '256']);
    expect(limits('uvx', ['chrome-devtools-mcp'])).toEqual(['512m', '512m', '256']);
});

it('env 로 조정한다', () => {
    process.env.MCP_SANDBOX_BROWSER_MEMORY = '2g';
    process.env.MCP_SANDBOX_BROWSER_PIDS_LIMIT = '1024';
    expect(limits('npx', ['chrome-devtools-mcp'])).toEqual(['2g', '2g', '1024']);
});

it('Playwright 브라우저를 받아 띄우는 서버도 큰 상한(창 모드 + 가상 화면이면 기본 512m 로는 모자라다)', () => {
    expect(limits('npx', ['-y', 'playwright-mcp@0.1.0'])).toEqual(['1536m', '1536m', '512']);
    expect(limits('npx', ['-y', '@playwright/mcp@0.0.79'])).toEqual(['1536m', '1536m', '512']);
    expect(limits('uvx', ['noapi-google-search-mcp==0.3.2'])).toEqual(['1536m', '1536m', '512']);
    // env opt-in 도 같은 판정(sandbox-playwright)을 따른다
    const a = buildDockerArgs({ command: 'npx', args: ['-y', 'x'], serverId: 's', network: 'none', env: { OMK_PLAYWRIGHT_BROWSERS: 'chromium' } }, cfg);
    expect(a[a.indexOf('--memory') + 1]).toBe('1536m');
});
