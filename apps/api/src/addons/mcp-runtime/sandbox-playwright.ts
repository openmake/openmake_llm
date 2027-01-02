/**
 * ============================================================
 * MCP Sandbox — playwright 브라우저 사전 설치 래핑
 * ============================================================
 *
 * playwright 를 사용하는 uvx 서버(noapi-google-search-mcp 등)는 스폰할 때마다 최신 playwright 를
 * 받는데, 브라우저 본체는 서버별 캐시 볼륨(~/.cache/ms-playwright)에 옛 리비전만 남아 launch 가
 * "Executable doesn't exist" 로 죽는다(2026-10-15 운영 실측: 하루에 chromium v1243 → v1248).
 * 그래서 서버 실행 전에 같은 컨테이너·같은 venv 로 `python -m playwright install <브라우저>` 를 먼저
 * 돌린다. 이미 설치돼 있으면 playwright 가 곧바로 지나간다.
 *
 * npx 서버는 둘로 나뉜다.
 *  - 공식 `@playwright/mcp` — 자기 명령 `install-browser chrome-for-testing` 으로 설치한다.
 *  - playwright 를 의존성으로 싣고 오는 패키지(`playwright-mcp` 등) — 같은 npx 설치본의 `playwright`
 *    명령(`npx --package=<스펙> -- playwright install`)으로 설치한다. 의존성이 `^1.60.0` 처럼 열려 있어
 *    판이 바뀌므로 그 설치본의 playwright 가 찾는 리비전을 받아야 한다(2026-12-08 운영: playwright 1.65.2 →
 *    chromium-1255 가 볼륨에 없어 init-browser 가 매번 실패).
 *
 * 브라우저를 창 모드로만 띄우는 서버가 있다(`playwright-mcp` 는 `headless: false` 고정 — 화면이 없는
 * 컨테이너에서 "Missing X server or $DISPLAY" 로 죽는다). 이미지에 Xvfb 가 있으면 가상 화면을 먼저 띄우고
 * DISPLAY 를 준다(창 없이 도는 서버에는 영향 없다).
 *
 * ⚠️ stdout 은 MCP JSON-RPC 통로다 — 설치·Xvfb 출력은 stderr·/dev/null 로, stdin 은 /dev/null 로 막는다.
 *
 * @module mcp/sandbox-playwright
 */

/** 이름만으로 브라우저 사전 설치 대상으로 판정하는 패키지. */
export const PLAYWRIGHT_UVX_PACKAGES: readonly string[] = ['noapi-google-search-mcp'];
/** 자기 명령(`install-browser`)으로 브라우저를 설치하는 공식 npx 패키지. */
export const PLAYWRIGHT_NPX_PACKAGES: readonly string[] = ['@playwright/mcp'];
/** playwright 를 의존성으로 싣고 오는 npx 패키지 — 같은 설치본의 `playwright install` 로 설치한다. */
export const PLAYWRIGHT_NPX_BUNDLED_PACKAGES: readonly string[] = ['playwright-mcp'];

/** 서버 env opt-in 키 — 값은 설치할 브라우저 목록(쉼표/공백 구분, 예: `chromium`). uvx·npx 공통. */
export const PLAYWRIGHT_BROWSERS_ENV_KEY = 'OMK_PLAYWRIGHT_BROWSERS';

/** 가상 화면(Xvfb) — 컨테이너마다 /tmp 가 따로라 번호는 고정해도 겹치지 않는다. */
export const XVFB_DISPLAY_NUMBER = 99;
/** 가상 화면 크기·색 깊이 (Xvfb `-screen 0` 값). */
export const XVFB_SCREEN = '1280x800x24';
/** 가상 화면 소켓을 기다리는 횟수(0.1초 간격) — 넘으면 기다리지 않고 서버를 띄운다. */
export const XVFB_WAIT_TRIES = 50;

/** 값을 받는 uvx 옵션 — 이 뒤의 토큰은 패키지 스펙이 아니다. */
const UVX_VALUE_OPTIONS = new Set([
    '--with', '--with-editable', '--with-requirements', '--from', '--python', '-p', '-w',
    '--index', '--index-url', '-i', '--extra-index-url', '--default-index', '--find-links', '-f',
]);

/** 값을 받는 npx 옵션 — 이 뒤의 토큰은 패키지 스펙이 아니다(`--package`·`-p` 는 따로 모은다). */
const NPX_VALUE_OPTIONS = new Set([
    '--prefix', '--registry', '--cache', '--userconfig', '--call', '-c', '--node-options', '--shell', '--workspace', '-w',
]);

interface PlaywrightInput {
    command: string;
    args: string[];
    env?: Record<string, string>;
}

/** 패키지 스펙(`pkg==1.0`, `pkg[extra]>=1`)에서 이름만. */
function packageName(spec: string): string {
    return spec.split(/[=<>!~[;@ ]/)[0] ?? '';
}

/** npm 패키지 스펙(`pkg@1.0`, `@scope/pkg@^1`)에서 이름만. */
export function npmPackageName(spec: string): string {
    const at = spec.indexOf('@', spec.startsWith('@') ? 1 : 0);
    return at < 0 ? spec : spec.slice(0, at);
}

/** npx 인자에 목록의 패키지(버전 유무 무관)가 있는지. */
function hasNpxPackage(args: readonly unknown[], names: readonly string[]): boolean {
    return args.some((a) => names.includes(npmPackageName(String(a))));
}

/** uvx 인자를 옵션(값 포함)·`--from` 스펙·첫 위치 인자(패키지 스펙, `--from` 이 있으면 실행 이름)로 가른다. */
function splitUvxArgs(args: string[]): { opts: string[]; fromSpec?: string; positional?: string } {
    const opts: string[] = [];
    let fromSpec: string | undefined;
    for (let i = 0; i < args.length; i++) {
        const t = args[i];
        if (t === '--from') {
            fromSpec = args[++i];
        } else if (t.startsWith('--from=')) {
            fromSpec = t.slice('--from='.length);
        } else if (UVX_VALUE_OPTIONS.has(t)) {
            opts.push(t, String(args[++i]));
        } else if (t.startsWith('-')) {
            opts.push(t);
        } else {
            return { opts, fromSpec, positional: t };
        }
    }
    return { opts, fromSpec };
}

/** PURE: uvx 가 설치하는 패키지의 이름 — 패키지 자리(`--from` 스펙, 없으면 첫 위치 인자)만 본다. 버전·extra 는 뗀다. */
export function uvxPackageName(args: readonly unknown[]): string | undefined {
    const { fromSpec, positional } = splitUvxArgs(args.map(String));
    const spec = fromSpec ?? positional;
    return spec === undefined ? undefined : packageName(spec);
}

/** env opt-in 값 → 브라우저 이름 목록(안전한 이름만). */
export function playwrightBrowsersFromEnv(env?: Record<string, string>): string[] {
    const raw = env?.[PLAYWRIGHT_BROWSERS_ENV_KEY];
    if (!raw) return [];
    return String(raw).split(/[\s,]+/).filter((b) => /^[A-Za-z0-9_-]+$/.test(b));
}

/** PURE: 스폰 전 playwright 브라우저 설치가 필요한 MCP 서버인지. */
export function needsPlaywrightBrowser(input: PlaywrightInput): boolean {
    if (input.command !== 'npx' && input.command !== 'uvx') return false;
    if (playwrightBrowsersFromEnv(input.env).length > 0) return true;
    if (input.command === 'npx') {
        return hasNpxPackage(input.args, PLAYWRIGHT_NPX_PACKAGES) || hasNpxPackage(input.args, PLAYWRIGHT_NPX_BUNDLED_PACKAGES);
    }
    return input.args.some((a) => PLAYWRIGHT_UVX_PACKAGES.includes(packageName(String(a))));
}

/** PURE: POSIX sh 단일 인용 (`'` → `'\''`). */
export function shellQuote(s: string): string {
    return `'${s.replace(/'/g, `'\\''`)}'`;
}

const q = (xs: string[]): string => xs.map(shellQuote).join(' ');

/**
 * PURE: 가상 화면을 띄우는 sh 조각 — 이미지에 Xvfb 가 없거나 DISPLAY 가 이미 있으면 아무것도 하지 않는다.
 * 소켓이 생길 때까지 잠깐 기다린 뒤 DISPLAY 를 내보낸다(서버는 exec 로 이어받는다).
 */
export function xvfbStartScript(): string {
    const n = XVFB_DISPLAY_NUMBER;
    return `if [ -z "\${DISPLAY:-}" ] && command -v Xvfb >/dev/null 2>&1; then `
        + `Xvfb :${n} -screen 0 ${XVFB_SCREEN} -nolisten tcp </dev/null >/dev/null 2>&1 & `
        + `i=0; while [ ! -S /tmp/.X11-unix/X${n} ] && [ "$i" -lt ${XVFB_WAIT_TRIES} ]; do sleep 0.1; i=$((i+1)); done; `
        + `export DISPLAY=:${n}; fi`;
}

/** `--package`·`-p` 와 `=값` 표기 — npx 는 앞의 `-` 수를 가리지 않는다(npm 의 npx-cli.js). */
const NPX_PACKAGE_OPTION = /^-+(?:package|p)(?:=([\s\S]*))?$/;

/** npx 인자를 옵션·패키지 스펙(`--package`)·첫 위치 인자로 가른다. */
export function splitNpxArgs(args: string[]): { opts: string[]; packages: string[]; positional?: string } {
    const opts: string[] = [];
    const packages: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const t = args[i];
        if (t === '--') break;
        const pkg = NPX_PACKAGE_OPTION.exec(t);
        if (pkg) {
            if (pkg[1] !== undefined) packages.push(pkg[1]);
            else if (args[i + 1] !== undefined) packages.push(args[++i]);
        } else if (NPX_VALUE_OPTIONS.has(t)) {
            opts.push(t);
            if (args[i + 1] !== undefined) opts.push(args[++i]);
        } else if (t.startsWith('-')) {
            opts.push(t);
        } else {
            return { opts, packages, positional: t };
        }
    }
    return { opts, packages };
}

/** npx 서버의 브라우저 설치 명령 — 공식 패키지는 자기 명령, 그 밖은 같은 설치본의 `playwright install`. */
function npxInstallCommand(command: string, args: string[], browsers: string[]): string | undefined {
    const officialIndex = args.findIndex((a) => PLAYWRIGHT_NPX_PACKAGES.includes(npmPackageName(a)));
    if (officialIndex >= 0) {
        return `${q([command, ...args.slice(0, officialIndex + 1), 'install-browser', 'chrome-for-testing'])} </dev/null >&2 || true`;
    }
    const { opts, packages, positional } = splitNpxArgs(args);
    const specs = packages.length > 0 ? packages : positional ? [positional] : [];
    if (specs.length === 0) return undefined;
    const yes = opts.includes('-y') || opts.includes('--yes') ? [] : ['-y'];
    const pkgOpts = specs.map((s) => `--package=${s}`);
    return `${q([command, ...yes, ...opts, ...pkgOpts, '--', 'playwright', 'install', ...browsers])} </dev/null >&2 || true`;
}

/**
 * PURE: uvx/npx 호출을 브라우저 사전 설치 후 원래 MCP 서버 실행으로 감싼다.
 * 설치 실패는 서버 기동을 막지 않는다(종전처럼 도구 오류로 드러난다).
 */
export function wrapWithPlaywrightInstall(command: string, args: string[], browsers: string[] = ['chromium']): string[] {
    const strArgs = args.map(String);
    const xvfb = xvfbStartScript();
    if (command === 'npx') {
        const serverArgs = [...strArgs];
        if (hasNpxPackage(strArgs, PLAYWRIGHT_NPX_PACKAGES) && !serverArgs.includes('--isolated')) serverArgs.push('--isolated');
        const install = npxInstallCommand(command, strArgs, browsers);
        return ['sh', '-c', `${xvfb}; ${install ? `${install}; ` : ''}exec ${q([command, ...serverArgs])}`];
    }

    // uvx 옵션(값 포함)과 첫 위치 인자(패키지 스펙 또는 --from 이 있을 때의 실행 이름)를 가른다.
    const { opts, fromSpec, positional } = splitUvxArgs(strArgs);
    const spec = fromSpec ?? positional ?? '';
    const install = `${q([command, ...opts, '--from', spec])} python -m playwright install ${q(browsers)} </dev/null >&2 || true`;
    return ['sh', '-c', `${xvfb}; ${install}; exec ${q([command, ...strArgs])}`];
}
