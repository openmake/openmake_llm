/**
 * 같은 서버인가 — 이 값이 같을 때만 저장된 접속 값·로그인·허용을 이어 쓴다. 버전만 바뀐 것은 같은 서버다.
 *
 * 패키지 이름이 같아도 주소·실행 인자·선언된 환경변수가 바뀌면 저장된 값이 다른 곳으로 나갈 수 있다.
 *
 * @module install/mcp-target
 */
import { LAUNCHER_FLAGS } from '../config/install-address';
import { parsePackageSpec } from './launch-command';

export interface McpTarget {
    transport: string;
    command: string | null;
    args: readonly string[];
    url: string | null;
    /** 선언에 적힌 값 — 저장된 쪽은 사용자가 넣은 값까지 */
    env: Readonly<Record<string, string>>;
}

/** 실행기가 읽는 인자에서만 패키지 버전을 뺀다 — 뒤는 서버의 인자다(`user@host` 같은 값은 버전이 아니다) */
function withoutVersions(launcher: 'npx' | 'uvx', args: readonly string[]): string[] {
    let program = 0;
    while (args[program]?.startsWith('-')) program += LAUNCHER_FLAGS[launcher].value.has(args[program]) ? 2 : 1;
    const bare = (arg: string): string => arg.split(',').map((spec) => parsePackageSpec(spec, launcher)?.identifier ?? spec).join(',');
    return args.map((arg, i) => (i <= program ? bare(arg) : arg));
}

function launchOf({ transport, command, args, url }: Omit<McpTarget, 'env'>): string {
    if (transport !== 'stdio') return `${url}`;
    return JSON.stringify([command, ...(command === 'npx' || command === 'uvx' ? withoutVersions(command, args) : args)]);
}

/** 같은 곳을 띄우는가 — 원격은 주소, 그 밖은 실행 명령(패키지 버전 제외). 환경변수는 보지 않는다 */
export function isSameLaunch(stored: Omit<McpTarget, 'env'>, next: Omit<McpTarget, 'env'>): boolean {
    return launchOf(stored) === launchOf(next);
}

export function isSameTarget(stored: McpTarget, next: McpTarget): boolean {
    return isSameLaunch(stored, next) && Object.entries(next.env).every(([key, value]) => stored.env[key] === value);
}
