/**
 * MCP Sandbox — 도구 안에서 자기 패키지를 `npx` 로 다시 부르는 서버.
 *
 * agentic-flow 는 도구마다 `npx --yes agentic-flow …`·`npx agentdb …` 를 자식으로 띄운다. 버전이 없는 이름은 서버를 띄운
 * 설치본(`agentic-flow@3.4.0`)과 npx 캐시 자리가 달라, 고정한 판이 아닌 최신판을 통째로 다시 설치한다. 그 설치가 상한 512m 에
 * 걸려 죽고(운영 2027-01-02: oom_kill 5, 목록 조회 도구가 모두 실패) 30초 제한도 넘긴다.
 * 이 패키지는 의존성이 커서(설치본 350여 개) 빈 캐시에서는 서버의 첫 설치도 512m 에서 죽는다 — 그래서 상한도 따로 둔다
 * (2027-01-02 격리 실측: 512m 는 첫 설치에서 OOM, 768m·1g·1536m 는 oom_kill 0. 설치 뒤 실제 사용은 210MB 안팎).
 *
 * npx 는 설치하기 전에 작업 디렉토리의 `node_modules/.bin` 에서 같은 이름의 명령을 찾는다. 서버를 띄우기 전에 그 자리를
 * 같은 설치본의 `.bin` 으로 이어 두면 다시 설치하지 않고 고정한 판이 돈다. 잇지 못해도 서버는 띄운다(종전과 같다).
 *
 * ⚠️ stdout 은 MCP JSON-RPC 통로다 — 찾은 경로는 변수로 받고, 설치 출력은 stderr 로만 나간다.
 *
 * @module mcp/sandbox-self-npx
 */
import { npmPackageName, shellQuote, splitNpxArgs } from './sandbox-playwright';

/** 도구 안에서 버전 없이 자기 이름을 `npx` 로 부르는 패키지 — 패키지 이름과 같은 명령을 싣고 있어야 한다 */
const SELF_NPX_PACKAGES: readonly string[] = ['agentic-flow'];

/** 서버를 띄우는 패키지 스펙(`--package`, 없으면 첫 위치 인자) 중 목록에 있는 것 */
function selfNpxSpec(command: string, args: string[]): string | undefined {
    if (command !== 'npx') return undefined;
    const { packages, positional } = splitNpxArgs(args);
    const specs = packages.length > 0 ? packages : positional ? [positional] : [];
    return specs.find((s) => SELF_NPX_PACKAGES.includes(npmPackageName(s)));
}

/** docker 메모리 표기(`512m`·`1g`) → 바이트. 읽지 못하면 0 */
function memoryBytes(s: string): number {
    const m = /^(\d+)([bkmg]?)$/i.exec(s.trim());
    return m ? Number(m[1]) * 1024 ** Math.max(0, 'bkmg'.indexOf(m[2].toLowerCase() || 'b')) : 0;
}

/** PURE: 이 서버의 메모리 상한 — 기본 상한이 더 크면 기본 그대로, 대상이 아니면 undefined (No-Hardcoding — env override) */
export function selfNpxMemory(command: string, args: readonly unknown[], base: string): string | undefined {
    if (!selfNpxSpec(command, args.map(String))) return undefined;
    const own = process.env.MCP_SANDBOX_SELF_NPX_MEMORY || '1g';
    return memoryBytes(base) > memoryBytes(own) ? base : own;
}

/** PURE: 자기 패키지를 `npx` 로 다시 부르는 서버면 설치본을 이어 준 뒤 원래 명령을 exec 하는 명령, 아니면 undefined */
export function wrapWithSelfNpxLink(command: string, args: string[]): string[] | undefined {
    const spec = selfNpxSpec(command, args);
    if (!spec) return undefined;
    const q = (xs: string[]): string => xs.map(shellQuote).join(' ');
    const { opts } = splitNpxArgs(args);
    const yes = opts.includes('-y') || opts.includes('--yes') ? [] : ['-y'];
    const find = q([command, ...yes, ...opts, `--package=${spec}`, '-c', `command -v ${npmPackageName(spec)}`]);
    const link = `bin=$(${find} </dev/null) && [ -n "$bin" ] && mkdir -p node_modules && rm -f node_modules/.bin`
        + ' && ln -s "$(dirname "$bin")" node_modules/.bin || true';
    return ['sh', '-c', `${link}; exec ${q([command, ...args])}`];
}
