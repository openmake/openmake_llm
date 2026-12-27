/**
 * Linux 의 exec 샌드박스 — bubblewrap(`bwrap`)이 있고 이 PC 에서 실제로 돌 때만 쓴다. macOS 의 exec 프로파일(sandbox.ts)과 같은 정책을 마운트로 옮긴다.
 *
 * 결함(보안 점검 "남은 틈"): 샌드박스가 macOS 에만 있어, Linux 에서 허용한 명령은 `~/.ssh`·CLI 의 토큰·대화 기록을 그대로 읽을 수 있었다.
 *
 * 전체를 읽기 전용으로 두고 연결 폴더·git 디렉터리·전용 캐시만 쓰기로 다시 붙인다. 비밀 자리는 빈 것으로 덮는다. 다른 프로세스를 거쳐 나가는 길도
 * 닫는다: `/run`(docker·systemd·D-Bus 소켓)과 `/tmp`(tmux·ssh-agent·X11 소켓)는 비우고, 사용자 네임스페이스를 나눠 다른 프로세스의 `/proc/<pid>/root` 를 못 쓰게 한다.
 * 네트워크는 macOS 와 같이 연다. 남는 것: 추상 유닉스 소켓(X11 등), 홈 안에 소켓을 두는 데몬. 마운트로 지키지 못하는 git 자리는 바뀌면 알리고 멈춘다(GitNames).
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import {
    BWRAP_PATHS, BWRAP_PROBE_TIMEOUT_MS, EXEC_CACHE_SHARED_TMP_SUFFIX, HOME_PRIVACY_SUBPATHS, LINUX_SANDBOX_REQUESTED, OWN_DIR, OWN_READ_SUBPATHS, SECRET_SUBPATHS, SETPRIV_PATHS,
} from './constants';
import type { GitPaths } from './git-trust';
import { realOrNull as real, within } from './sandbox';
import { Record, RECORD, Seen, clean, gitDirs } from './linux-seen';

export interface LinuxSandboxSpec { root: string; protect: GitPaths[]; home: string; cache: string }

/**
 * 사용자 네임스페이스는 반드시 나눈다 — 그래야 같은 사용자의 다른 프로세스를 `/proc/<pid>/root`·ptrace 로 거쳐 나가지 못한다(setuid 로 설치된 bwrap 은
 * 말하지 않으면 나누지 않는다). pid 는 나누지 않는다: 나누면 명령이 끝날 때 뒤에 띄워 둔 개발 서버까지 죽는다.
 * 시간 초과·Ctrl-C 로 bwrap 이 죽으면 안의 셸도 함께 끝나야 한다 — `--die-with-parent` 만으로는 모자라 dieWithBwrap 을 함께 쓴다.
 */
const FIXED = ['--die-with-parent', '--unshare-user', '--unshare-ipc', '--new-session', '--ro-bind', '/', '/', '--dev', '/dev'];
/** 비우되 쓸 수 있게 두는 자리 — 원래 임시인 곳이다. */
const SCRATCH = ['/run', '/var/run', '/tmp', '/var/tmp'];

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

/** 있는 폴더이고, 그리로 가는 길에 링크가 없는가 — 연결할 때 푼 경로도 그 뒤에 바뀌었을 수 있다. */
const inPlace = (d: string): boolean => isDir(d) && real(d) === d;

/** 붙이는 옵션과, 그 옵션이 받는 값의 수(마지막 값이 붙는 자리다). */
const MOUNTS: { [k: string]: number } = { '--tmpfs': 1, '--bind': 2, '--ro-bind': 2 };
interface Mount { how: string; at: string; /** 다음 인자의 자리 */ end: number }
/** 인자가 붙이는 자리와 그 방법을 차례대로. */
function mounted(args: string[]): Mount[] {
    const out: Mount[] = [];
    for (let i = 0; i < args.length; i++) {
        const values = MOUNTS[args[i]] ?? 0;
        if (values) out.push({ how: args[i], at: args[i + values], end: i + values + 1 });
        i += values;
    }
    return out;
}
/** 이 PC 의 그 자리를 쓰기로 연 것인가 — 임시 자리(SCRATCH)에 붙인 것은 이 PC 의 그 자리가 아니다. */
const writable = (m: Mount): boolean => m.how === '--bind' && !SCRATCH.includes(m.at);
/** 그 자리를 마지막으로 덮은 것의 차례 — 없으면 -1. */
const coveredBy = (mounts: Mount[], p: string): number => mounts.map((m) => within(p, m.at)).lastIndexOf(true);

/** 링크가 가리키는 `t` 를 그 자리에 읽기 전용으로 붙여도 되는가 — 쓰기로 열려 있고, 그 안에 먼저 붙인 것이 없어야 한다(붙이면 그것이 벗겨진다). */
function canCover(mounts: Mount[], t: string): boolean {
    const over = coveredBy(mounts, t);
    return over >= 0 && writable(mounts[over]) && !mounts.some((m) => m.at !== t && within(m.at, t));
}

/**
 * git 디렉터리 자신은 그 자리에 고정하고(마운트 지점은 이름을 못 바꾼다), 훅·config 처럼 나중에 샌드박스 밖에서 실행되는 것은 읽기 전용으로 덮는다.
 * 고정은 얕은 것부터(서브모듈의 git 디렉터리는 상위 레포의 것 안에 있어 나중에 고정하면 먼저 덮은 것이 벗겨진다). `.git/worktrees` 고정은 뺐다 —
 * holdParents 가 맡는다. 연결할 때 링크였던 이름은 붙여도 되는 곳을 가리킬 때만(canCover) 가리키는 곳을 덮는다.
 */
function gitProtect(before: string[], list: GitPaths[], seen: Seen): string[] {
    const out = gitDirs(list).sort((a, b) => a.length - b.length).flatMap(bind);
    for (const k of seen.keeps()) {
        const to = real(k.at); // 글자가 깨진 이름은 푼 경로가 없는 곳을 가리킨다
        if (to === null || !fs.existsSync(to)) continue;
        if ((k.link || to === k.at) && canCover(mounted([...before, ...out]), to)) out.push('--ro-bind', to, to);
    }
    return out;
}

/**
 * 붙인 자리의 상위 폴더 가운데 명령이 이름을 바꿀 수 있는 것을 그 자리에 고정한다 — 바뀌면 다음 명령은 옛 경로에서 덮을 것을 찾지 못한다. 고정하는 것은
 * 그 폴더를 연 바로 뒤에 넣는다: 나중에 붙이면 안에 붙인 것이 벗겨진다.
 */
function holdParents(args: string[]): string[] {
    const mounts = mounted(args);
    const held = mounts.map(() => new Set<string>());
    mounts.forEach((m, i) => {
        for (let up = path.dirname(m.at); ; up = path.dirname(up)) {
            const j = coveredBy(mounts.slice(0, i), up);
            if (j < 0 || !writable(mounts[j]) || mounts[j].at === up) return;
            held[j].add(up);
        }
    });
    const starts = [0, ...mounts.map((m) => m.end)];
    return starts.flatMap((from, i) => [...(i ? [...held[i - 1]].sort().flatMap(bind) : []), ...args.slice(from, starts[i + 1])]);
}

/**
 * 명령이 보는 `/tmp` — 연결 폴더마다 따로 두고 명령 사이에 남는다. 전용 캐시 **옆**에 둔다: 캐시 안은 자식이 바꿀 수 있어, 심링크로 바꿔 두면 다음
 * 명령의 `/tmp` 로 비밀 폴더가 붙는다.
 */
function sharedTmp(cache: string): string {
    const dir = cache + EXEC_CACHE_SHARED_TMP_SUFFIX;
    const check = (p: string): void => { if (!inPlace(p)) throw new Error(`전용 캐시 자리(${cache})가 바뀌었습니다`); };
    check(cache); // 캐시를 연결 폴더 안으로 옮긴 PC 에서는 두 자리 모두 명령이 바꿀 수 있다
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    check(dir);
    return dir;
}

/** `p`(푼 경로)가 이미 빈 것 아래에 있고, 그 뒤로 `p` 안에 다시 연 것(연결 폴더·git 디렉터리)도 없는가. */
function isShut(mounts: Mount[], p: string): boolean {
    const over = coveredBy(mounts, p);
    return over >= 0 && mounts[over].how === '--tmpfs' && !mounts.slice(over + 1).some((m) => m.how !== '--tmpfs' && within(m.at, p));
}

/** 폴더와 상관없는 앞부분. */
const baseArgs = (tmp: string[]): string[] => [...FIXED, ...runDirs(), ...tmp, '--tmpfs', '/var/tmp'];

/**
 * 덮은 폴더를 읽기 전용으로 잠근다 — 빈 tmpfs 는 쓸 수 있어, 쓴 명령은 성공했다고 답하는데 파일은 끝날 때 사라진다(macOS 처럼 실패해야 한다).
 * 안에 마운트 지점을 다 만든 뒤라야 하므로 맨 끝에 붙인다. 뒤에서 그 자리를 통째로 다시 연 것은 건너뛴다.
 */
function lockHidden(args: string[]): string[] {
    const mounts = mounted(args);
    const out: string[] = [];
    mounts.forEach((m, i) => {
        if (m.how === '--tmpfs' && !SCRATCH.includes(m.at) && !mounts.slice(i + 1).some((q) => within(m.at, q.at))) out.push('--remount-ro', m.at);
    });
    return out;
}

/** 명령마다 만드는 bwrap 인자 본문(`--chdir` 앞까지) — Seen 으로 덮을 곳을 정한다. 뒤에 붙인 마운트가 앞의 것을 덮는다. */
function allArgs(spec: LinuxSandboxSpec, seen: Seen, tmp: string[], secrets: readonly string[]): string[] {
    const { root, home, cache, protect } = spec;
    const out = baseArgs(tmp);
    for (const p of HOME_PRIVACY_SUBPATHS.flatMap((d) => seen.places(home, d))) out.push(...hide(p));
    // 설치본을 연결했다 — 그 폴더는 열려야 하니 `.openmake` 를 먼저 덮는다.
    const ownPlaces = seen.places(home, OWN_DIR);
    for (const own of ownPlaces.filter((o) => within(root, o))) out.push(...ownDir(own, root));
    out.push(...bind(root));
    for (const own of ownPlaces.filter((o) => !within(root, o))) out.push(...ownDir(own, root));
    out.push(...bind(cache));
    // 캐시를 연결 폴더 안으로 옮긴 PC — `/tmp` 로 붙이는 폴더도 명령이 바꿔치기하지 못하게 고정한다.
    if (tmp[0] === '--bind' && within(tmp[1], root)) out.push(...bind(tmp[1]));
    out.push(...gitProtect(out, protect.filter((p) => p.gitDir), seen));
    // 기록은 `~/.openmake` 자신을 연결했을 때만 드러난다.
    const record = path.posix.join(OWN_DIR, RECORD);
    for (const s of [...secrets, record].flatMap((x) => seen.places(home, x))) {
        if (!isShut(mounted(out), s)) out.push(...hide(s));
        // 비밀의 안쪽을 연결했다 — 연결한 자리를 빈 폴더로 둔다(덮기만 하면 작업 폴더가 사라져 bwrap 이 뜨지 못한다).
        if (s !== root && within(root, s)) out.push(...hide(root));
    }
    out.push(...coverLinks(out, seen.linked(), root));
    const held = holdParents(out);
    held.push(...lockHidden(held));
    return held;
}

/**
 * 비밀 폴더 안의 링크가 가리키는 곳 `links`(푼 경로)를 덮는다. 이 PC 의 것이 보이지 않는 자리는 두고, `/dev/null` 로 가는 링크(`~/.ssh/known_hosts`)는
 * 비밀이 아니다 — 덮으면 명령마다 `/dev/null` 을 쓰지 못한다. 다른 덮은 링크 아래에 있는 것은 이미 덮였다.
 */
function coverLinks(before: string[], links: string[], root: string): string[] {
    const mounts = mounted(before);
    const open = (t: string): boolean => {
        const last = [...mounts].reverse().find((m) => within(t, m.at));
        const there = last === undefined || !SCRATCH.includes(last.at);
        return there && !within(t, '/dev') && !isShut(mounts, t);
    };
    const set = new Set(links.filter(open));
    const inner = (t: string): boolean => {
        for (let up = path.dirname(t); ; up = path.dirname(up)) {
            if (set.has(up)) return true;
            const next = path.dirname(up);
            if (next === up) return false;
        }
    };
    const list = [...set].sort();
    const out: string[] = [];
    for (const t of list) if (!inner(t)) out.push(...hide(t));
    // 비밀의 안쪽을 연결했다 — 연결한 자리를 빈 폴더로 둔다.
    if (list.some((t) => within(root, t))) out.push(...hide(root));
    return out;
}

/** 띄울 파일 앞에 붙이는 bwrap 인자 — 명령마다 새로 만든다(그 사이 생긴 비밀 자리도 덮게). 전용 캐시 자리가 바뀌었으면 던진다. */
export function bwrapArgs(spec: LinuxSandboxSpec, seen: Seen, cwd: string): string[] {
    const tmp = ['--bind', sharedTmp(spec.cache), '/tmp'];
    return [...allArgs(spec, seen, tmp, SECRET_SUBPATHS), '--chdir', cwd, '--', ...dieWithBwrap()];
}

/** 폴더와 상관없는 것만으로 띄우는 인자. */
const bareArgs = (): string[] => [...baseArgs(['--tmpfs', '/tmp']), '--'];

/**
 * 연결할 때 본 것. `bin` 은 쓸 수 있는 bwrap(없으면 가두지 못하거나 거절), `blocked` 는 거절하는 까닭, `late` 는 시간이 모자라 모르는 것(다음 명령 앞에서
 * 다시 본다), `found` 는 이 PC 에 깔린 bwrap(late 를 다시 볼 때 쓴다), `seen` 은 명령마다 다시 쓴다.
 */
export interface LinuxSandbox { bin: string | null; blocked: string | null; late: boolean; found: string | null; seen: Seen }

/** 한 번 띄워 본다 — null 이면 됐고, `sure` 가 거짓이면 되는지 알 수 없다(시간 초과·신호). */
function tryRun(bin: string, args: string[]): { why: string; sure: boolean } | null {
    const r = spawnSync(bin, [...args, '/bin/sh', '-c', ':'], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', timeout: BWRAP_PROBE_TIMEOUT_MS });
    if (r.status === 0) return null;
    if (r.status !== null) return { why: r.stderr, sure: true };
    const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
    return code === 'ENOENT' || code === 'EACCES' ? { why: String(r.error?.message), sure: true } : { why: '시간 안에 끝나지 않았습니다', sure: false };
}

const shown = (why: string): string => [...clean(why)].slice(0, 300).join('').trim();
/** 다시 연결하라는 글의 앞말 — 뒤에 남은 명령을 먼저 끝내게 한다. */
const LEFT = '뒤에 띄워 둔 명령이 남아 있으면 끝내거나 PC 를 다시 켠 뒤';
/** 이 폴더에서만 뜨지 않을 때 거절하는 글 — `why` 에는 폴더 안의 이름이 섞이므로 보이지 않는 글자를 빼고 줄인다. */
export const blockedText = (why: string): string => `이 폴더에서는 샌드박스가 뜨지 않아 실행하지 않았습니다(${shown(why)}). 폴더나 .git 안에 직접 만들지 않은 링크가 있으면 지우세요. 그런 다음 ${LEFT} 다시 연결하세요.`;
/** 전에는 가두었는데 지금은 무엇으로도 뜨지 않을 때 — 자원이 모자란 것으로 본다. */
export const wornOut = (why: string): string => `이 PC 에서 전에는 뜨던 샌드박스가 지금은 뜨지 않아 실행하지 않았습니다(${shown(why)}). 메모리나 프로세스가 모자랄 수 있으니 ${LEFT} 다시 연결하세요. PC 를 다시 켜도 같으면 bwrap 을 허용하던 시스템 설정(AppArmor 프로필 등)이 없어졌을 수 있으니 되돌리세요. 이제 이 PC 에서 샌드박스를 쓸 수 없는 것이면 ~/${OWN_DIR}/${RECORD} 에서 "worked" 를 지우고 다시 연결하세요. 그 뒤로는 명령을 가두지 않고 실행합니다.`;

/** 명령을 거절하는 까닭 — `late` 는 시간이 모자라 알지 못한 것이라 다음 명령 앞에서 다시 본다. */
interface Refusal { why: string; late: boolean }
const refuse = (why: string): Refusal => ({ why, late: false });
/** 시간 안에 알지 못했을 때. */
const late = (): Refusal => ({ why: '샌드박스가 시간 안에 준비되지 않아 실행하지 않았습니다. 뒤에 띄워 둔 명령이 남아 있으면 끝내고 다시 실행하세요. 그래도 같으면 PC 를 다시 켠 뒤 다시 연결하세요.', late: true });

/**
 * 이 폴더로 만든 인자(full)로 bwrap 이 뜨는가. `{ok:true}` 는 가둔다, `{ok:false}` 는 가두지 못하는 PC. 인자에는 명령이 바꿀 수 있는 폴더의 모습이
 * 들어가므로, 뜨지 않으면 그것을 뺀 bare 로 한 번 더 띄워 본다. 그것이 되면 가두지 못하는 PC 로 보지 않고 까닭을 돌려준다. 그것도 안 되는데 전에 된 적이
 * 있으면(worked) 자원이 모자란 것으로 보고 역시 거절한다. full 이 배열이 아니면 인자를 만들지 못한 까닭, null 이면 준비가 늦은 것이다.
 */
function confines(bin: string, full: string[] | Error | null, bare: string[], record: Record, how: string): { ok: boolean } | { refuse: Refusal } {
    let why: string | null;
    if (full === null) why = null;
    else if (!Array.isArray(full)) why = full.message;
    else {
        const r = tryRun(bin, full);
        if (r === null) { record.mark(how, bin); return { ok: true }; }
        why = r.sure ? r.why : null; // 알 수 없으면(시간 초과) 늦은 것으로 둔다
    }
    const b = tryRun(bin, bare);
    if (b !== null && b.sure) { // 폴더 없는 인자도 안 된다
        if (!record.worked(how, bin)) return { ok: false };
        return why !== null ? { refuse: refuse(wornOut(b.why)) } : { refuse: late() };
    }
    if (b === null) record.mark(how, bin); // 폴더 없는 인자는 되는데 이 폴더만 안 된다
    else return { refuse: late() }; // bare 도 알 수 없다
    return { refuse: why !== null ? refuse(blockedText(why)) : late() };
}

/** 이 폴더로 인자를 만들어 bwrap 이 뜨는지 본다 — seen 은 그대로 두어 그 사이 심어 둔 것이 기준이 되지 않게. */
function look(bin: string, spec: LinuxSandboxSpec, seen: Seen, record: Record): LinuxSandbox {
    const once = seen.onceSecret(spec);
    let result: { ok: boolean } | { refuse: Refusal };
    if (once !== null) result = { refuse: refuse(once) };
    else {
        let full: string[] | Error;
        try { fs.mkdirSync(spec.cache, { recursive: true, mode: 0o700 }); full = bwrapArgs(spec, seen, spec.root); }
        catch (e) { full = e as Error; }
        result = confines(bin, full, bareArgs(), record, 'llm-exec');
    }
    record.save();
    if ('ok' in result) return { bin: result.ok ? bin : null, blocked: null, late: false, found: bin, seen };
    return { bin: null, blocked: result.refuse.why, late: result.refuse.late, found: bin, seen };
}

/**
 * 이 PC 에서 쓸 수 있는 bwrap — 연결할 때 같은 인자로 한 번 띄워 본다(사용자 네임스페이스를 막은 배포판이 있다). 연결할 때 본 것(Seen)을 돌려주어
 * 명령마다 다시 쓰고 바뀐 것을 견준다. 가두지 못하는 PC 면 bin·blocked 둘 다 null, 이 폴더에서만 뜨지 않으면 blocked 에 까닭, 기록을 읽지 못해도 거절한다.
 */
export function findLinuxSandbox(spec: LinuxSandboxSpec): LinuxSandbox {
    const bin = LINUX_SANDBOX_REQUESTED ? BWRAP_PATHS.find((p) => fs.existsSync(p)) : undefined;
    if (!bin) return { bin: null, blocked: null, late: false, found: null, seen: Seen.none() };
    let record: Record;
    try { record = Record.load(spec.home); } catch (e) { return { bin: null, blocked: (e as Error).message, late: false, found: bin, seen: Seen.none() }; }
    const seen = Seen.see(spec, record);
    return look(bin, spec, seen, record);
}

/** 늦음(late)으로 미룬 것을 다음 명령 앞에서 다시 본다 — 연결할 때 본 것(seen)은 그대로 쓴다. */
export function recheckLinuxSandbox(bin: string, spec: LinuxSandboxSpec, seen: Seen): { bin: string | null; blocked: string | null; late: boolean } {
    let record: Record;
    try { record = Record.load(spec.home); } catch (e) { return { bin: null, blocked: (e as Error).message, late: false }; }
    const r = look(bin, spec, seen, record);
    return { bin: r.bin, blocked: r.blocked, late: r.late };
}
