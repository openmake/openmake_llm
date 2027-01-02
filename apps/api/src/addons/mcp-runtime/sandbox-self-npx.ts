/**
 * MCP Sandbox — 도구 안에서 자기 패키지를 `npx` 로 다시 부르는 서버.
 *
 * agentic-flow 는 도구마다 `npx --yes agentic-flow …`·`npx agentdb …` 를 자식으로 띄운다. 버전이 없는 이름은 서버를 띄운
 * 설치본(`agentic-flow@3.4.0`)과 npx 캐시 자리가 달라, 고정한 판이 아닌 최신판을 통째로 다시 설치한다. 그 설치가 상한 512m 에
 * 걸려 죽고 도구 호출 제한 시간도 넘긴다. 의존성이 커서(설치본 350여 개) 빈 캐시에서는 서버의 첫 설치도 512m 에서 죽는다 —
 * 그래서 상한도 따로 둔다(격리 실측: 512m 는 첫 설치에서 OOM, 768m 이상은 없음. 설치 뒤 실제 사용은 210MB 안팎).
 *
 * npx 는 설치하기 전에 작업 디렉토리의 `node_modules/.bin`, 그다음 전역 `<prefix>/bin` 에서 같은 이름의 명령을 찾는다. 새 임시
 * 폴더를 전역 prefix 로 주고 그 `bin` 에 설치본의 명령을 이어 두면 다시 설치하지 않고 고정한 판이 돈다. 띄울 때마다 새 폴더라 옛 판이
 * 남지 않고, 볼륨에 있는 것은 지우거나 바꾸지 않는다(작업 디렉토리에 같은 명령이 있으면 그것이 먼저다).
 * 잇지 못하면 prefix 도 주지 않고 종전대로 띄운다.
 *
 * ⚠️ stdout 은 MCP JSON-RPC 통로다 — 찾은 경로는 변수로 받고, 설치 출력은 stderr 로만 나간다.
 *
 * @module mcp/sandbox-self-npx
 */
import { npmPackageName, shellQuote, splitNpxArgs } from './sandbox-playwright';

/** 도구 안에서 버전 없이 자기 이름을 `npx` 로 부르는 패키지 — 패키지 이름과 같은 명령을 싣고 있어야 한다 */
const SELF_NPX_PACKAGES: readonly string[] = ['agentic-flow'];

/** `--package` 말고 대상으로 볼 때 허용하는 npx 옵션 — 그 밖의 옵션은 다음 인자를 값으로 가져갈 수 있어 어느 것이 패키지인지 확정하지 못한다 */
const YES_OPTIONS: readonly string[] = ['-y', '--yes'];

/** 설치본의 명령을 이어 두는 임시 폴더(mktemp 틀) — 컨테이너의 `/tmp`(tmpfs)라 쓸 수 있고 컨테이너와 함께 사라진다 */
const LINK_DIR_TEMPLATE = '/tmp/omk-self-npx.XXXXXX';

/**
 * 서버를 띄우는 패키지 스펙이 목록에 있으면 그 스펙. `--package` 를 주면 위치 인자는 실행할 명령이므로, 패키지가 하나이고 같은 이름의
 * 명령을 띄울 때만 본다 — 여러 패키지나 다른 명령, `--` 뒤의 명령, 다른 npx 옵션이 있으면 이 패키지의 서버인지 알 수 없어 종전대로 둔다.
 */
function selfNpxSpec(command: string, args: string[]): string | undefined {
    if (command !== 'npx') return undefined;
    const { opts, packages, positional } = splitNpxArgs(args);
    if (opts.some((o) => !YES_OPTIONS.includes(o))) return undefined;
    const spec = packages.length === 0 ? positional : packages[0];
    if (!spec || !SELF_NPX_PACKAGES.includes(npmPackageName(spec))) return undefined;
    return packages.length === 0 || (packages.length === 1 && positional === npmPackageName(spec)) ? spec : undefined;
}

/** docker 메모리 표기(`512m`·`1.5g`·`1024MB`) → 바이트. 읽지 못하거나 상한 없음(`0`)이면 0 */
function memoryBytes(s: string): number {
    const m = /^(\d+(?:\.\d+)?)\s*(?:([kmgt])(?:i?b)?|b)?$/i.exec(s.trim());
    return m ? Number(m[1]) * 1024 ** ' kmgt'.indexOf(m[2]?.toLowerCase() ?? ' ') : 0;
}

const DEFAULT_MEMORY = '1g';

/** PURE: 기본 상한을 `set`(읽지 못하면 `fallback`)까지 올린다 — 기본 상한이 그 이상이거나 없으면(`0`) 기본 그대로 */
export function raiseMemory(base: string, set: string | undefined, fallback: string): string {
    const wanted = (set ?? '').trim();
    const own = memoryBytes(wanted) > 0 ? wanted : fallback;
    const baseBytes = memoryBytes(base);
    return baseBytes === 0 || baseBytes >= memoryBytes(own) ? base : own;
}

/** PURE: 이 서버의 메모리 상한 — 대상이 아니면 undefined (No-Hardcoding — env override) */
export function selfNpxMemory(command: string, args: readonly unknown[], base: string): string | undefined {
    return selfNpxSpec(command, args.map(String)) ? raiseMemory(base, process.env.MCP_SANDBOX_SELF_NPX_MEMORY, DEFAULT_MEMORY) : undefined;
}

/** PURE: 자기 패키지를 `npx` 로 다시 부르는 서버면 설치본을 이어 준 뒤 원래 명령을 exec 하는 명령, 아니면 undefined */
export function wrapWithSelfNpxLink(command: string, args: string[]): string[] | undefined {
    const spec = selfNpxSpec(command, args);
    if (!spec) return undefined;
    const q = (xs: string[]): string => xs.map(shellQuote).join(' ');
    const find = q([command, '-y', `--package=${spec}`, '-c', `command -v ${npmPackageName(spec)}`]);
    // 서버 설정이 prefix 를 정했으면 그 값을 따른다. 찾은 것이 실행 파일 하나일 때만 잇는다(여러 줄 출력은 파일이 아니다).
    const link = `[ -z "\${npm_config_prefix:-}\${NPM_CONFIG_PREFIX:-}" ] && omk_bin=$(${find} </dev/null) && [ -f "$omk_bin" ] && [ -x "$omk_bin" ]`
        + ` && omk_dir=$(mktemp -d ${LINK_DIR_TEMPLATE}) && mkdir "$omk_dir/bin" && ln -s "$(dirname "$omk_bin")"/* "$omk_dir/bin/" && export npm_config_prefix="$omk_dir"`;
    return ['sh', '-c', `${link}; exec ${q([command, ...args])}`];
}
