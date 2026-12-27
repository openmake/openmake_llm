/**
 * Linux 의 exec 샌드박스 — bubblewrap(`bwrap`)이 있고 이 PC 에서 실제로 돌 때만 쓴다. macOS 의 exec 프로파일(sandbox.ts)과 같은 정책을 마운트로 옮긴다.
 *
 * 결함(보안 점검 "남은 틈"): 샌드박스가 macOS 에만 있어, Linux 에서 허용한 명령은 `~/.ssh`·CLI 의 토큰·대화 기록을 그대로 읽을 수 있었다.
 *
 * 전체를 읽기 전용으로 두고 연결 폴더·git 디렉터리·전용 캐시만 쓰기로 다시 붙인다. 비밀 자리는 빈 것으로 덮는다. 다른 프로세스를 거쳐 나가는 길도
 * 닫는다: `/run`(docker·systemd·D-Bus 소켓)과 `/tmp`(tmux·ssh-agent·X11 소켓)는 비우고, 사용자 네임스페이스를 나눠 다른 프로세스의 `/proc/<pid>/root` 를 못 쓰게 한다.
 * 네트워크는 macOS 와 같이 연다. 남는 것: 추상 유닉스 소켓(X11 등), 홈 안에 소켓을 두는 데몬, `.git` 에 아직 없는 `config.worktree`·`commondir`.
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import {
    BWRAP_PATHS, BWRAP_PROBE_TIMEOUT_MS, EXEC_CACHE_SHARED_TMP_SUFFIX, HOME_PRIVACY_SUBPATHS, LINUX_SANDBOX_REQUESTED, OWN_DIR, OWN_READ_SUBPATHS, SECRET_SUBPATHS, SETPRIV_PATHS,
} from './constants';
import type { GitPaths } from './git-trust';
import { realOrNull as real, within } from './sandbox';

export interface LinuxSandboxSpec { root: string; protect: GitPaths[]; home: string; cache: string }

/**
 * 사용자 네임스페이스는 반드시 나눈다 — 그래야 같은 사용자의 다른 프로세스를 `/proc/<pid>/root`·ptrace 로 거쳐 나가지 못한다(setuid 로 설치된 bwrap 은
 * 말하지 않으면 나누지 않는다). pid 는 나누지 않는다: 나누면 명령이 끝날 때 뒤에 띄워 둔 개발 서버까지 죽는다.
 * 시간 초과·Ctrl-C 로 bwrap 이 죽으면 안의 셸도 함께 끝나야 한다 — `--die-with-parent` 만으로는 모자라 dieWithBwrap 을 함께 쓴다.
 */
const FIXED = ['--die-with-parent', '--unshare-user', '--unshare-ipc', '--new-session', '--ro-bind', '/', '/', '--dev', '/dev'];
/** git 디렉터리 안에서 나중에 샌드박스 밖의 git 이 읽고 실행하는 것 — macOS 의 git 금지 줄과 같다. */
const GIT_RUNS_LATER = ['hooks', 'config', 'config.worktree', 'commondir'];

/**
 * 안의 셸에 부모 종료 신호를 다시 거는 앞말. `--die-with-parent` 가 건 신호는 bwrap 이 셸을 띄우는 순간 지워질 수 있다 — AppArmor 가 exec 에서 라벨을
 * 바꾸면 커널이 지우는데, Ubuntu 가 기본으로 싣는 bwrap 프로파일이 그렇게 한다. 그러면 시간이 초과됐다고 답한 명령이 뒤에서 계속 돈다.
 * 라벨이 바뀐 뒤에 건 것은 남으므로 샌드박스 **안에서** 건다. 이 옵션이 없는 setpriv(busybox)뿐이면 붙이지 않는다.
 */
let dieWithBwrapArgs: string[] | null = null;
function dieWithBwrap(): string[] {
    dieWithBwrapArgs ??= SETPRIV_PATHS.map((p) => [p, '--pdeathsig', 'KILL', '--'])
        .find(([p, ...rest]) => fs.existsSync(p) && spawnSync(p, [...rest, '/bin/sh', '-c', ':'], { stdio: 'ignore', timeout: BWRAP_PROBE_TIMEOUT_MS }).status === 0) ?? [];
    return dieWithBwrapArgs;
}

const isDir = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
/** 있는 자리를 빈 것으로 덮는다 — 심링크면 가리키는 곳을 덮는다(링크 자신에는 마운트하지 못한다). 없으면 덮을 것도 없다. */
function hide(p: string): string[] {
    const target = real(p);
    if (target === null) return [];
    return isDir(target) ? ['--tmpfs', target] : ['--ro-bind', '/dev/null', target];
}
const bind = (p: string): string[] => ['--bind', p, p];
const readOnly = (p: string): string[] => (fs.existsSync(p) ? ['--ro-bind', p, p] : []);

/** `/run` 을 비우되 이름 풀이 설정(`/etc/resolv.conf` 가 가리키는 곳)과 NixOS 의 시스템 폴더는 남긴다. */
function runDirs(): string[] {
    const resolv = real('/etc/resolv.conf');
    return [
        '--tmpfs', '/run', ...(real('/var/run') === '/var/run' ? ['--tmpfs', '/var/run'] : []),
        ...(resolv && within(resolv, '/run') ? readOnly(path.dirname(resolv)) : []), ...readOnly('/run/current-system'),
    ];
}

/** `~/.openmake`(own — 실제 경로)는 비우고 도구 자리만 읽기로, worktree 는 홈을 연결했을 때만 쓰기로 되돌린다(ownReadLines 와 같은 정책). */
function ownDir(own: string, root: string): string[] {
    if (!fs.existsSync(own)) return [];
    const back = OWN_READ_SUBPATHS.map((d) => path.join(own, d)).filter((p) => fs.existsSync(p));
    return [...hide(own), ...back.flatMap((p) => [within(p, root) ? '--bind' : '--ro-bind', p, p])];
}

/**
 * git 디렉터리 자신은 그 자리에 고정하고(마운트 지점은 이름을 못 바꾼다), 훅·config 처럼 나중에 샌드박스 밖에서 실행되는 것은 읽기 전용으로 덮는다.
 * 고정은 얕은 것부터 모두 끝낸 뒤 덮는다 — 서브모듈의 git 디렉터리는 상위 레포의 것 안에 있어, 나중에 고정하면 먼저 덮은 것이 벗겨진다.
 */
function gitProtect(list: GitPaths[]): string[] {
    const dirs = [...new Set(list.flatMap((p) => [p.commonDir || p.gitDir, p.gitDir]))].filter((d) => d !== '' && isDir(d));
    const pins = [...dirs, ...list.map((p) => path.join(p.commonDir || p.gitDir, 'worktrees')).filter(isDir)].sort((a, b) => a.length - b.length);
    return [...pins.flatMap(bind), ...dirs.flatMap((d) => GIT_RUNS_LATER.flatMap((n) => readOnly(path.join(d, n))))];
}

/**
 * 명령이 보는 `/tmp` — 연결 폴더마다 따로 두고 명령 사이에 남는다. 전용 캐시 **옆**에 둔다: 캐시 안은 자식이 바꿀 수 있어, 심링크로 바꿔 두면 다음
 * 명령의 `/tmp` 로 비밀 폴더가 붙는다.
 */
function sharedTmp(cache: string): string {
    const dir = cache + EXEC_CACHE_SHARED_TMP_SUFFIX;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
}

/**
 * 비밀 자리를 덮는다 — 연결 폴더는 실제 경로라 비밀도 실제 경로로 견준다. `.openmake` 안의 비밀은 `.openmake` 를 덮을 때 함께 덮이므로, 연결 폴더가 그
 * 비밀을 품거나 그 안에 있어 다시 열렸을 때만 덮는다. 비밀의 **안쪽**을 연결했으면 덮은 뒤 그 폴더를 빈 폴더로 다시 만든다: 덮기만 하면 작업 폴더가
 * 사라져 bwrap 이 뜨지 못하고, 가두지 못하는 PC 로 보아 명령이 갇히지 않은 채 돈다.
 */
function hideSecrets(home: string, own: string, root: string): string[] {
    const secrets = SECRET_SUBPATHS.flatMap((s) => real(path.join(home, s)) ?? []);
    const reopened = (s: string): boolean => within(root, own) && (within(s, root) || within(root, s));
    return [
        ...secrets.filter((s) => !within(s, own) || reopened(s)).flatMap(hide),
        ...(secrets.some((s) => s !== root && within(root, s)) ? hide(root) : []),
    ];
}

/** 띄울 파일 앞에 붙이는 bwrap 인자 — 뒤에 붙인 마운트가 앞의 것을 덮는다. 명령마다 새로 만든다(그 사이 생긴 비밀 자리도 덮게). */
export function bwrapArgs(spec: LinuxSandboxSpec, cwd: string): string[] {
    const { root, protect, home, cache } = spec;
    const own = real(path.join(home, OWN_DIR)) ?? path.join(home, OWN_DIR);
    const inOwn = within(root, own); // 설치본을 연결했다 — 그 폴더는 열려야 하니 `.openmake` 를 먼저 덮는다
    const closed = ownDir(own, root);
    const git = protect.filter((p) => p.gitDir);
    return [
        ...FIXED, ...runDirs(), '--bind', sharedTmp(cache), '/tmp', '--tmpfs', '/var/tmp',
        ...HOME_PRIVACY_SUBPATHS.flatMap((d) => hide(path.join(home, d))),
        ...(inOwn ? closed : []), ...bind(root), ...(inOwn ? [] : closed), ...bind(cache),
        ...gitProtect(git), ...hideSecrets(home, own, root),
        '--chdir', cwd, '--', ...dieWithBwrap(),
    ];
}

/** 이 PC 에서 쓸 수 있는 bwrap — 연결할 때 같은 인자로 한 번 띄워 본다(사용자 네임스페이스를 막은 배포판이 있다). 못 쓰면 null. */
export function findLinuxSandbox(spec: LinuxSandboxSpec): string | null {
    if (!LINUX_SANDBOX_REQUESTED) return null;
    const bin = BWRAP_PATHS.find((p) => fs.existsSync(p));
    if (!bin) return null;
    try {
        fs.mkdirSync(spec.cache, { recursive: true, mode: 0o700 });
        const r = spawnSync(bin, [...bwrapArgs(spec, spec.root), '/bin/sh', '-c', ':'], { stdio: 'ignore', timeout: BWRAP_PROBE_TIMEOUT_MS });
        return r.status === 0 ? bin : null;
    } catch { return null; }
}
