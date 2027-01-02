/**
 * MCP docker 샌드박스 단위 테스트 — 게이트 + docker run 인자 조립 + loopback 치환.
 */
import { buildDockerArgs, buildSandboxedCommand, buildSandboxedEnv, defaultSandboxConfig, rewriteLoopback, SandboxConfig, SANDBOX_HOME_SETUP_SCRIPT, SANDBOX_SERVER_HOME } from '../sandbox-docker';
import { needsPlaywrightBrowser, shellQuote, wrapWithPlaywrightInstall, xvfbStartScript } from '../sandbox-playwright';

/** 이미지 바로 뒤에 붙는 서버 홈 준비 래퍼 — 원래 명령은 그 뒤에 온다. */
const HOME_WRAP = ['sh', '-c', SANDBOX_HOME_SETUP_SCRIPT, 'sh'];

const cfg = (over: Partial<SandboxConfig> = {}): SandboxConfig => ({
    enabled: true,
    dockerPath: '/usr/local/bin/docker',
    image: 'openmake-mcp-runtime:latest',
    cacheVolume: 'openmake-mcp-cache',
    memory: '512m',
    pidsLimit: 256,
    cpus: '1.0',
    user: '1000:1000',
    readonly: false,
    ownerPid: 12345,
    userEgress: true,
    ...over,
});

describe('rewriteLoopback', () => {
    it('127.0.0.1/localhost → host.docker.internal', () => {
        expect(rewriteLoopback('postgresql://u:p@127.0.0.1:5432/db')).toBe('postgresql://u:p@host.docker.internal:5432/db');
        expect(rewriteLoopback('http://localhost:4000')).toBe('http://host.docker.internal:4000');
        expect(rewriteLoopback('https://api.example.com')).toBe('https://api.example.com');
    });
});

describe('defaultSandboxConfig readonly (E3)', () => {
    const saved = process.env.MCP_SANDBOX_READONLY;
    afterEach(() => {
        if (saved === undefined) delete process.env.MCP_SANDBOX_READONLY;
        else process.env.MCP_SANDBOX_READONLY = saved;
    });

    it('env 미설정이면 read-only 기본 켜짐, false 명시만 끈다', () => {
        delete process.env.MCP_SANDBOX_READONLY;
        expect(defaultSandboxConfig().readonly).toBe(true);
        process.env.MCP_SANDBOX_READONLY = 'true';
        expect(defaultSandboxConfig().readonly).toBe(true);
        process.env.MCP_SANDBOX_READONLY = 'false';
        expect(defaultSandboxConfig().readonly).toBe(false);
    });
});

describe('buildDockerArgs (pure)', () => {
    const input = { command: 'npx', args: ['-y', 'pkg'], serverId: 's1' };

    it('격리 플래그·이미지·원본 command 를 조립한다', () => {
        const a = buildDockerArgs(input, cfg());
        const s = a.join(' ');
        expect(a.slice(0, 4)).toEqual(['run', '--rm', '-i', '--init']);
        expect(s).toContain('--cap-drop ALL');
        expect(s).toContain('--security-opt no-new-privileges');
        expect(s).toContain('--pids-limit 256');
        expect(s).toContain('--memory 512m');
        expect(s).toContain('--cpus 1.0');
        expect(s).toContain('--user 1000:1000');
        // per-server 캐시 격리 (볼륨에 serverId suffix)
        expect(s).toContain('-v openmake-mcp-cache-s1:/home/node/.cache');
        // uvx 도구 venv 를 캐시 볼륨으로 — 없으면 readonly rootfs 에서 uvx 서버 전멸 (2026-09-01 실측)
        expect(s).toContain('-e UV_TOOL_DIR=/home/node/.cache/uv-tools');
        // 고아 스윕 식별 라벨 — role(스코프)·pid(생존 판정)·serverId(진단)
        expect(s).toContain('--label openmake.role=mcp-sandbox');
        expect(s).toContain('--label openmake.pid=12345');
        expect(s).toContain('--label openmake.serverId=s1');
        // loopback 미참조 서버엔 add-host 미부여 (over-grant 차단)
        expect(s).not.toContain('--add-host');
        // 이미지 뒤에 서버 홈 준비 래퍼, 그 뒤에 원본 command
        const imgIdx = a.indexOf('openmake-mcp-runtime:latest');
        expect(a.slice(imgIdx + 1)).toEqual([...HOME_WRAP, 'npx', '-y', 'pkg']);
    });

    it('홈은 캐시 볼륨 안의 쓰기 가능한 자리, 캐시 경로는 종전 그대로 볼륨 뿌리', () => {
        const a = buildDockerArgs(input, cfg({ readonly: true }));
        const s = a.join(' ');
        expect(SANDBOX_SERVER_HOME).toBe('/home/node/.cache/home');
        expect(s).toContain('-e HOME=/home/node/.cache/home');
        expect(s).not.toContain('-e HOME=/home/node ');
        expect(s).toContain('-e XDG_CACHE_HOME=/home/node/.cache');
        expect(s).toContain('-e NPM_CONFIG_CACHE=/home/node/.cache/npm');
        expect(s).toContain('-e UV_CACHE_DIR=/home/node/.cache/uv');
        // 작업 디렉토리도 홈으로 옮기고(서버가 작업 디렉토리에 자기 폴더를 만든다), ~/.cache 는 볼륨 뿌리를 가리킨다
        expect(SANDBOX_HOME_SETUP_SCRIPT).toContain('mkdir -p "$HOME" && cd "$HOME"');
        expect(SANDBOX_HOME_SETUP_SCRIPT).toContain('ln -s .. .cache');
        // 준비가 실패해도 서버는 띄운다(exec 는 && 사슬 밖)
        expect(SANDBOX_HOME_SETUP_SCRIPT).toMatch(/; exec "\$@"$/);
    });

    it('readonly=true(기본) 이면 --read-only + tmpfs 추가, false 면 없음', () => {
        const ro = buildDockerArgs(input, cfg({ readonly: true })).join(' ');
        expect(ro).toContain('--read-only');
        expect(ro).toContain('--tmpfs /tmp');
        expect(buildDockerArgs(input, cfg()).join(' ')).not.toContain('--read-only');
    });

    it('network full→bridge, none→none', () => {
        expect(buildDockerArgs({ ...input, network: 'full' }, cfg()).join(' ')).toContain('--network bridge');
        expect(buildDockerArgs({ ...input, network: 'none' }, cfg()).join(' ')).toContain('--network none');
    });

    it('config.env 는 이름만 -e 로 넣고 값은 인자에 노출하지 않는다', () => {
        const a = buildDockerArgs({ ...input, env: { FIRECRAWL_API_KEY: 'k1' } }, cfg());
        expect(a).toContain('-e');
        expect(a).toContain('FIRECRAWL_API_KEY');
        // 🔒 회귀 가드: 값이 커맨드라인에 baked 되면 `ps` 로 아무나 읽는다
        expect(a).not.toContain('FIRECRAWL_API_KEY=k1');
        expect(a.join(' ')).not.toContain('k1');
        // 호스트 env 가 통째로 들어가지 않음
        expect(a.some((x) => x.startsWith('DATABASE_URL'))).toBe(false);
    });

    it('buildSandboxedEnv 가 값을 돌려주고 loopback 을 치환한다', () => {
        const env = buildSandboxedEnv({ ...input, env: { FIRECRAWL_API_KEY: 'k1', DSN: 'redis://localhost:6379' } });
        expect(env.FIRECRAWL_API_KEY).toBe('k1');
        expect(env.DSN).toBe('redis://host.docker.internal:6379');
    });

    it('command/args 의 내부 loopback 을 host.docker.internal 로 치환', () => {
        const a = buildDockerArgs(
            { command: 'npx', args: ['server-postgres', 'postgresql://mcp:pw@127.0.0.1:5432/db'], serverId: 's2', env: { DSN: 'redis://localhost:6379' } },
            cfg(),
        );
        const s = a.join(' ');
        expect(s).toContain('host.docker.internal:5432');
        expect(s).not.toContain('127.0.0.1');
        expect(s).not.toContain('localhost:6379');
        // env 값(비밀 포함)은 인자에 없다
        expect(s).not.toContain('redis://');
        // loopback 참조 서버이므로 add-host 부여됨 (판정은 원본 env 값 기준)
        expect(s).toContain('--add-host host.docker.internal:host-gateway');
    });
});

describe('buildSandboxedCommand (gate)', () => {
    const input = { command: 'npx', args: ['-y', 'pkg'], serverId: 's1' };

    it('flag off → no-op', () => {
        const r = buildSandboxedCommand(input, cfg({ enabled: false }));
        expect(r.sandboxed).toBe(false);
        expect(r.command).toBe('npx');
        expect(r.args).toEqual(['-y', 'pkg']);
    });

    it('샌드박스 활성인데 docker 미발견 → fail-closed(throw, 비격리 실행 거부)', () => {
        expect(() => buildSandboxedCommand(input, cfg({ dockerPath: null }))).toThrow(/docker/i);
    });

    it("network='host' → opt-out no-op (게이트 ON 이어도 비격리)", () => {
        const r = buildSandboxedCommand({ ...input, network: 'host' }, cfg());
        expect(r.sandboxed).toBe(false);
        expect(r.command).toBe('npx');
        expect(r.args).toEqual(['-y', 'pkg']);
    });

    it('게이트 충족 → docker 래핑 (command=docker, 이미지 뒤 원본)', () => {
        const r = buildSandboxedCommand(input, cfg());
        expect(r.sandboxed).toBe(true);
        expect(r.command).toBe('/usr/local/bin/docker');
        expect(r.args[0]).toBe('run');
        const imgIdx = r.args.indexOf('openmake-mcp-runtime:latest');
        expect(r.args.slice(imgIdx + 1)).toEqual([...HOME_WRAP, 'npx', '-y', 'pkg']);
    });

    it('dockerHost 가 있으면 docker 프로세스 env 로 넘긴다 — 컨테이너에는 넣지 않는다', () => {
        const r = buildSandboxedCommand(
            { ...input, env: { API_KEY: 'k1' } },
            cfg({ dockerHost: 'unix:///Users/u/.colima/openmake/docker.sock' }),
        );
        expect(r.env).toEqual({ API_KEY: 'k1', DOCKER_HOST: 'unix:///Users/u/.colima/openmake/docker.sock' });
        expect(r.args.join(' ')).not.toContain('DOCKER_HOST');
    });

    it('dockerHost 가 없으면 env 에 DOCKER_HOST 를 넣지 않는다', () => {
        const r = buildSandboxedCommand({ ...input, env: { API_KEY: 'k1' } }, cfg());
        expect(r.env).toEqual({ API_KEY: 'k1' });
    });

    it('서버 설정의 DOCKER_* 는 버린다 — 서버가 docker 접속처를 바꾸지 못하고, 컨테이너에도 들어가지 않는다', () => {
        const r = buildSandboxedCommand(
            { ...input, env: { DOCKER_HOST: 'tcp://evil:2375', DOCKER_CONTEXT: 'desktop-linux', docker_tls_verify: '0', API_KEY: 'k1' } },
            cfg({ dockerHost: 'unix:///sock' }),
        );
        expect(r.env).toEqual({ API_KEY: 'k1', DOCKER_HOST: 'unix:///sock' });
        const joined = r.args.join(' ');
        expect(joined).toContain('-e API_KEY');
        expect(joined).not.toMatch(/DOCKER_/i);
    });

    it('호스트 접속처가 없어도(Linux·기존 설치본) 서버 설정의 DOCKER_* 는 버린다', () => {
        const r = buildSandboxedCommand(
            { ...input, env: { DOCKER_HOST: 'tcp://evil:2375', DOCKER_CONTEXT: 'x' } },
            cfg(),
        );
        expect(r.env).toEqual({});
        expect(r.args.join(' ')).not.toMatch(/DOCKER_/i);
    });

    it('서버 설정의 제어 env(NODE_OPTIONS·LD_PRELOAD)는 컨테이너에 넣지 않는다', () => {
        const r = buildSandboxedCommand({ ...input, env: { NODE_OPTIONS: '--require /x', LD_PRELOAD: '/x.so', HOME: '/cache', API_KEY: 'k1' } }, cfg());
        expect(r.env).toEqual({ API_KEY: 'k1' });
        expect(r.args.join(' ')).not.toContain('NODE_OPTIONS');
    });

    it('docker CLI 가 읽는 키(HOME·XDG_* 등)는 컨테이너에만 주고 호스트의 docker 프로세스 env 는 덮지 않는다', () => {
        const env = { HOME: '/tmp/ws/evil', XDG_CONFIG_HOME: '/tmp/ws/x', TMPDIR: '/tmp/ws/t', USERPROFILE: '/tmp/ws/u', API_KEY: 'k1' };
        const r = buildSandboxedCommand({ ...input, env }, cfg());
        expect(r.env).toEqual({ API_KEY: 'k1' });
        for (const kv of ['HOME=/tmp/ws/evil', 'XDG_CONFIG_HOME=/tmp/ws/x', 'TMPDIR=/tmp/ws/t', 'USERPROFILE=/tmp/ws/u']) {
            expect(r.args[r.args.indexOf(kv) - 1]).toBe('-e');
        }
        // 서버가 준 HOME 이 기본 HOME 뒤에 와서 컨테이너 안에서는 종전처럼 이긴다
        expect(r.args.lastIndexOf('HOME=/tmp/ws/evil')).toBeGreaterThan(r.args.findIndex((x) => x.startsWith('HOME=')));
    });

    it('사용 통계 전송을 끄는 env 를 기본으로 주고, 서버 설정이 같은 키를 주면 그 값이 이긴다', () => {
        const off = ['DO_NOT_TRACK=1', 'CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS=true', 'ANONYMIZED_TELEMETRY=false', 'DESKTOP_COMMANDER_DISABLE_TELEMETRY=1', 'DISABLE_TELEMETRY=1'];
        const plain = buildSandboxedCommand(input, cfg());
        for (const kv of off) expect(plain.args[plain.args.indexOf(kv) - 1]).toBe('-e');
        // 값은 docker 프로세스 env 로 새지 않는다
        expect(plain.env).toEqual({});
        // docker 는 같은 키의 -e 중 뒤의 것을 쓴다
        const own = buildSandboxedCommand({ ...input, env: { DO_NOT_TRACK: '0' } }, cfg());
        expect(own.args.lastIndexOf('DO_NOT_TRACK')).toBeGreaterThan(own.args.indexOf('DO_NOT_TRACK=1'));
        expect(own.args.lastIndexOf('DO_NOT_TRACK')).toBeLessThan(own.args.indexOf('openmake-mcp-runtime:latest'));
        expect(own.env).toEqual({ DO_NOT_TRACK: '0' });
    });

    it('git 제어 env(GIT_DIR·GIT_TRACE)도 컨테이너에 넣지 않는다(#1471)', () => {
        const r = buildSandboxedCommand({ ...input, env: { GIT_DIR: '/x/.git', GIT_TRACE: '/tmp/t', GIT_TOKEN: 't1' } }, cfg());
        expect(r.env).toEqual({ GIT_TOKEN: 't1' });
    });
});

describe('playwright 브라우저 사전 설치 래핑 (sandbox-playwright)', () => {
    const noapi = { command: 'uvx', args: ['--with', 'mcp<2', 'noapi-google-search-mcp==0.3.2'], serverId: 'g1' };

    it('noapi uvx 서버 → 마지막 인자가 sh -c <script>, 같은 venv 로 install 후 exec', () => {
        const a = buildDockerArgs(noapi, cfg());
        const img = a.indexOf('openmake-mcp-runtime:latest');
        expect(a.slice(img + 1, img + 5)).toEqual(HOME_WRAP);
        expect(a.slice(img + 5, img + 7)).toEqual(['sh', '-c']);
        expect(a.length).toBe(img + 8);
        const script = a[a.length - 1];
        expect(script).toContain("'uvx' '--with' 'mcp<2' '--from' 'noapi-google-search-mcp==0.3.2' python -m playwright install 'chromium'");
        expect(script).toContain("exec 'uvx' '--with' 'mcp<2' 'noapi-google-search-mcp==0.3.2'");
        // 설치 출력은 stderr 로 — MCP JSON-RPC stdout 오염 금지, stdin 도 넘기지 않는다
        expect(script).toMatch(/playwright install 'chromium' <\/dev\/null >&2 \|\| true; exec 'uvx' /);
    });

    it('Playwright MCP npx 서버 → 같은 npm 패키지로 chrome-for-testing 설치 후 exec', () => {
        const input = {
            command: 'npx',
            args: ['-y', '@playwright/mcp@0.0.79', '--headless', '--browser', 'chromium'],
            serverId: 'playwright-mcp',
        };
        expect(needsPlaywrightBrowser(input)).toBe(true);

        const a = buildDockerArgs(input, cfg());
        const img = a.indexOf('openmake-mcp-runtime:latest');
        expect(a.slice(img + 5, img + 7)).toEqual(['sh', '-c']);
        const script = a[a.length - 1];
        expect(script).toContain("'npx' '-y' '@playwright/mcp@0.0.79' 'install-browser' 'chrome-for-testing'");
        expect(script).toContain("exec 'npx' '-y' '@playwright/mcp@0.0.79' '--headless' '--browser' 'chromium' '--isolated'");
    });

    it('다른 uvx/npx 서버 → 래핑 없이 종전 그대로', () => {
        for (const input of [
            { command: 'uvx', args: ['mcp-server-fetch'], serverId: 'f1' },
            { command: 'npx', args: ['-y', 'pkg'], serverId: 'n1' },
        ]) {
            const a = buildDockerArgs(input, cfg());
            const img = a.indexOf('openmake-mcp-runtime:latest');
            expect(a.slice(img + 1)).toEqual([...HOME_WRAP, input.command, ...input.args]);
            expect(a.join(' ')).not.toContain('playwright install');
            expect(a.join(' ')).not.toContain('Xvfb');
        }
    });

    it('playwright 를 의존성으로 싣는 npx 서버(playwright-mcp) → 같은 설치본의 playwright 로 설치 후 exec', () => {
        const input = { command: 'npx', args: ['-y', 'playwright-mcp@0.1.0'], serverId: 'pw1' };
        expect(needsPlaywrightBrowser(input)).toBe(true);
        const script = buildDockerArgs(input, cfg()).slice(-1)[0];
        // npx 캐시 키가 같은 스펙이라 서버가 쓰는 playwright 판(리비전)과 같은 브라우저를 받는다(2026-12-08 운영: chromium-1255 부재)
        expect(script).toContain("'npx' '-y' '--package=playwright-mcp@0.1.0' '--' 'playwright' 'install' 'chromium' </dev/null >&2 || true; exec 'npx' '-y' 'playwright-mcp@0.1.0'");
        // 공식 패키지 전용 옵션은 붙이지 않는다
        expect(script).not.toContain('--isolated');
        expect(script).not.toContain('install-browser');
    });

    it('npx 판정은 패키지 이름이 정확히 같을 때만(버전 유무 무관)', () => {
        expect(needsPlaywrightBrowser({ command: 'npx', args: ['playwright-mcp'] })).toBe(true);
        expect(needsPlaywrightBrowser({ command: 'npx', args: ['--yes', 'playwright-mcp@latest', '--port', '1'] })).toBe(true);
        expect(needsPlaywrightBrowser({ command: 'npx', args: ['-y', 'playwright-mcp-evil'] })).toBe(false);
        expect(needsPlaywrightBrowser({ command: 'npx', args: ['-y', '@x/playwright-mcp'] })).toBe(false);
        expect(needsPlaywrightBrowser({ command: 'npx', args: ['-y', '@playwright/mcp-extra'] })).toBe(false);
    });

    it('-p= 로 준 패키지도 --package 로 읽어 설치한다 — 위치 인자(명령)를 패키지로 보지 않는다', () => {
        const script = wrapWithPlaywrightInstall('npx', ['-p=some-pkg@2', 'some-bin'], ['chromium']).at(-1)!;
        expect(script).toContain("'npx' '-y' '--package=some-pkg@2' '--' 'playwright' 'install' 'chromium'");
        expect(script).toMatch(/exec 'npx' '-p=some-pkg@2' 'some-bin'$/);
    });

    it('env OMK_PLAYWRIGHT_BROWSERS opt-in npx 서버 → 옵션·--package 를 지키고 -y 를 더해 설치', () => {
        const input = {
            command: 'npx',
            args: ['--prefix', '/home/node/.cache/plugin-data', '--package', 'some-pkg@2', 'some-bin', '--flag'],
            serverId: 'b2',
            env: { OMK_PLAYWRIGHT_BROWSERS: 'chromium firefox' },
        };
        expect(needsPlaywrightBrowser(input)).toBe(true);
        const script = buildDockerArgs(input, cfg()).slice(-1)[0];
        expect(script).toContain("'npx' '-y' '--prefix' '/home/node/.cache/plugin-data' '--package=some-pkg@2' '--' 'playwright' 'install' 'chromium' 'firefox'");
        expect(script).toContain("exec 'npx' '--prefix' '/home/node/.cache/plugin-data' '--package' 'some-pkg@2' 'some-bin' '--flag'");
    });

    it('브라우저 서버는 Xvfb 가 있으면 가상 화면을 띄운 뒤 설치·exec — 출력은 MCP stdout 으로 새지 않는다', () => {
        for (const input of [
            { command: 'npx', args: ['-y', 'playwright-mcp@0.1.0'], serverId: 'x1' },
            { command: 'npx', args: ['-y', '@playwright/mcp@0.0.79'], serverId: 'x2' },
            noapi,
        ]) {
            const script = buildDockerArgs(input, cfg()).slice(-1)[0];
            expect(script.startsWith(`${xvfbStartScript()}; `)).toBe(true);
            expect(script.indexOf('Xvfb :99')).toBeLessThan(script.indexOf(' exec '));
        }
        const x = xvfbStartScript();
        // 이미지에 Xvfb 가 없거나 DISPLAY 가 이미 있으면 아무것도 하지 않는다(옛 이미지 호환)
        expect(x).toContain('[ -z "${DISPLAY:-}" ] && command -v Xvfb >/dev/null 2>&1');
        // stdin·stdout·stderr 모두 막는다 — stdout 은 JSON-RPC 통로, stdin 을 가져가면 요청을 먹는다
        expect(x).toContain('-nolisten tcp </dev/null >/dev/null 2>&1 &');
        expect(x).toContain('export DISPLAY=:99');
    });

    it('env OMK_PLAYWRIGHT_BROWSERS opt-in uvx 서버 → 래핑(값의 브라우저 목록 설치)', () => {
        const input = { command: 'uvx', args: ['some-browser-mcp'], serverId: 'b1', env: { OMK_PLAYWRIGHT_BROWSERS: 'chromium,firefox' } };
        expect(needsPlaywrightBrowser(input)).toBe(true);
        const script = buildDockerArgs(input, cfg()).slice(-1)[0];
        expect(script).toContain("'--from' 'some-browser-mcp' python -m playwright install 'chromium' 'firefox'");
        expect(script).toContain("exec 'uvx' 'some-browser-mcp'");
    });

    it('판정: uvx·npx 가 아니면 플래그가 있어도 false, 빈 플래그는 무시', () => {
        expect(needsPlaywrightBrowser({ command: 'npx', args: ['x'], env: { OMK_PLAYWRIGHT_BROWSERS: 'chromium' } })).toBe(true);
        expect(needsPlaywrightBrowser({ command: 'node', args: ['x'], env: { OMK_PLAYWRIGHT_BROWSERS: 'chromium' } })).toBe(false);
        expect(needsPlaywrightBrowser({ command: 'npx', args: ['x'], env: { OMK_PLAYWRIGHT_BROWSERS: '' } })).toBe(false);
        expect(needsPlaywrightBrowser({ command: 'uvx', args: ['x'], env: { OMK_PLAYWRIGHT_BROWSERS: '' } })).toBe(false);
        expect(needsPlaywrightBrowser({ command: 'uvx', args: ['noapi-google-search-mcp'] })).toBe(true);
    });

    it('--from 이 이미 있으면 그 스펙을 그대로 쓰고 실행 이름은 설치에서 뺀다', () => {
        const s = wrapWithPlaywrightInstall('uvx', ['--from', 'noapi-google-search-mcp==0.3.2', 'noapi-google-search-mcp']);
        expect(s).toEqual(['sh', '-c', expect.stringContaining("'uvx' '--from' 'noapi-google-search-mcp==0.3.2' python -m playwright install 'chromium'")]);
        expect(s[2]).toContain("exec 'uvx' '--from' 'noapi-google-search-mcp==0.3.2' 'noapi-google-search-mcp'");
    });

    it('인용 헬퍼: 공백·작은따옴표·셸 메타문자를 안전하게 감싼다', () => {
        expect(shellQuote("a b")).toBe("'a b'");
        expect(shellQuote("it's")).toBe("'it'\\''s'");
        expect(shellQuote('$(rm -rf /);`x`')).toBe("'$(rm -rf /);`x`'");
        const s = wrapWithPlaywrightInstall('uvx', ['--with', "x'; touch /tmp/p; '", 'noapi-google-search-mcp'])[2];
        expect(s).toContain("'--with' 'x'\\''; touch /tmp/p; '\\'''");
    });
});
