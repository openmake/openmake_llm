/** 브라우저를 띄우는 MCP 서버(이미지의 Chrome · browser-use · Playwright 계열)만 자원 상한이 커진다(swap 은 계속 막는다). */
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

it('browser-use(uvx)는 패키지 자리에 있으면 버전·extra·--from 모양과 무관하게 큰 상한', () => {
    const big = ['1536m', '1536m', '512'];
    expect(limits('uvx', ['browser-use'])).toEqual(big);
    expect(limits('uvx', ['browser-use==1.0.12', '--cli-mcp'])).toEqual(big);
    expect(limits('uvx', ['browser-use@1.0.12', '--cli-mcp'])).toEqual(big);
    expect(limits('uvx', ['browser-use[cli]==1.0.12', '--cli-mcp'])).toEqual(big);
    expect(limits('uvx', ['--from', 'browser-use==1.0.12', 'browser-use', '--cli-mcp'])).toEqual(big);
    expect(limits('uvx', ['--from=browser-use[cli]==1.0.12', 'browser-use', '--cli-mcp'])).toEqual(big);
    expect(limits('uvx', ['--python', '3.12', 'browser-use==1.0.12', '--cli-mcp'])).toEqual(big);
});

it('browser-use 가 패키지 자리가 아니거나 다른 이름이면 기본 상한', () => {
    const base = ['512m', '512m', '256'];
    expect(limits('uvx', ['browser-use-other==1.0'])).toEqual(base);
    expect(limits('uvx', ['some-mcp', 'browser-use'])).toEqual(base);
    expect(limits('uvx', ['some-mcp', '--target', 'browser-use==1.0.12'])).toEqual(base);
    expect(limits('uvx', ['--with', 'browser-use', 'some-mcp'])).toEqual(base);
    expect(limits('uvx', ['--from', 'other-pkg', 'browser-use'])).toEqual(base);
    expect(limits('npx', ['-y', 'browser-use'])).toEqual(base);
});

it('browser-use 는 상한만 바뀐다 — Playwright 브라우저 설치 래핑 없이 원래 명령 그대로', () => {
    const args = ['browser-use==1.0.12', '--cli-mcp'];
    const a = buildDockerArgs({ command: 'uvx', args, serverId: 's', network: 'none' }, cfg);
    expect(a.slice(-3)).toEqual(['uvx', ...args]);
    expect(a.join(' ')).not.toContain('playwright install');
});

it('Playwright 브라우저를 받아 띄우는 서버도 큰 상한(창 모드 + 가상 화면이면 기본 512m 로는 모자라다)', () => {
    expect(limits('npx', ['-y', 'playwright-mcp@0.1.0'])).toEqual(['1536m', '1536m', '512']);
    expect(limits('npx', ['-y', '@playwright/mcp@0.0.79'])).toEqual(['1536m', '1536m', '512']);
    expect(limits('uvx', ['noapi-google-search-mcp==0.3.2'])).toEqual(['1536m', '1536m', '512']);
    // env opt-in 도 같은 판정(sandbox-playwright)을 따른다
    const a = buildDockerArgs({ command: 'npx', args: ['-y', 'x'], serverId: 's', network: 'none', env: { OMK_PLAYWRIGHT_BROWSERS: 'chromium' } }, cfg);
    expect(a[a.indexOf('--memory') + 1]).toBe('1536m');
});
