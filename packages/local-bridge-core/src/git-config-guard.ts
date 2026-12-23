/**
 * 샌드박스 없이 띄우는 git 의 설정 가드 (2026-12-23 보안 점검 B-1).
 *
 * 확인 없이 띄우는 git(worktree 연산)은 macOS 에서 도구 프로파일이 가둔다. 그 밖(Linux·Windows, OMK_BRIDGE_SANDBOX=0)에서는
 * 레포 설정이 정한 프로그램이 사용자 권한으로 돈다. git 2.56 에서 코어가 쓰는 연산마다 실제로 실행되는 키를 쟀다:
 *
 *  | 연산                    | 실행됨                                                              |
 *  |-------------------------|---------------------------------------------------------------------|
 *  | rev-parse · config      | 없음                                                                |
 *  | worktree add            | filter.*.smudge/process · hook.*.command · (부분 클론) uploadpack 등 |
 *  | add -A -N · status      | filter.*.clean/process · hook.*.command                             |
 *  | diff                    | filter.*.clean/process · diff.external · diff.*.command · diff.*.textconv |
 *  | worktree remove · branch -D | hook.*.command                                                  |
 *
 * `hook.*.command`(설정으로 적는 훅)는 `core.hooksPath=/dev/null` 로 꺼지지 않는다. 닿지 않는 것: `core.pager`(표준 출력이 터미널이
 * 아니다), `core.sshCommand`·`credential.*`(지연 내려받기에서만 — GIT_CHILD_ENV 가 끈다).
 *
 * 끄는 방법은 모두 **필터·훅의 이름을 몰라도** 닫힌다. 처음에는 설정을 읽어 이름마다 `-c` 로 덮었는데, UTF-8 이 아닌 이름은 다른 글자로
 * 읽혀 덮이지 않았고, 새 worktree·새 브랜치에서만 켜지는 `includeIf` 뒤의 이름은 읽을 때 보이지 않았으며, 읽고 띄우는 사이에 서버가
 * 파일을 바꿀 수 있었다(2026-12-24 실측).
 *  - 외부 diff·textconv 는 `GIT_DIFF_FIXED_ARGS`, 내려받기는 `GIT_CHILD_ENV`, 설정 훅은 이벤트 단위 스위치 `GIT_HOOKS_OFF_ARGS`(git 2.55+).
 *  - 필터는 속성이 이름을 골라야 돈다. **서버가 확인 없이 고칠 수 있는 설정**이 섞일 수 있으면(configExposed) 속성의 출처를 빈 트리로 돌리고
 *    (`--attr-source`, git 2.41+) 폴더 밖 속성 파일도 읽지 않는다(exposedGitArgs). 그때는 사용자의 필터(git-lfs)와 줄 끝 변환도 꺼진다 —
 *    git-lfs 파일은 포인터 그대로 보인다. 끌 수 없는 git 판이거나 레포의 `info/attributes` 가 필터를 정해 두었으면 실행하지 않는다.
 *
 * 섞일 수 있는지는 **서버가 고칠 수 없는 설정 파일의 글만으로** 정한다 — 레포 자신의 `config` 는 파일 kind 가드가 막고(git-trust.ts) 폴더
 * 밖 파일은 쓸 수 없다. 그 파일들이 연결 폴더 안을 `include` 하지 않으면(조건이 맞지 않는 includeIf·아직 없는 파일도 센다) 서버가 무엇을 써도
 * git 이 읽지 않으므로 필터는 종전대로 돈다.
 *
 * 남는 것: 폴더 밖 설정 파일이 조건부로 끌어오는(지금은 조건이 맞지 않는) 폴더 밖 파일이 다시 폴더 안을 include 하는 경우, 그리고 서브모듈 —
 * `status`·`add` 는 채워진 서브모듈 안에서 git 을 하나 더 띄우고 그 git 은 서브모듈 자신의 설정을 읽는다(코어가 만드는 worktree 의
 * 서브모듈은 비어 있다).
 */
import { isUtf8 } from 'buffer';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GIT_EMPTY_TREE } from './constants';
import type { GitPaths } from './git-trust';

function inside(p: string, dir: string): boolean {
    return p === dir || p.startsWith(dir + path.sep);
}

/** 샌드박스 없이 git 을 띄울 때 아는 것 — 연결 폴더 realpath 와 믿기로 한 git 디렉터리(WorktreeCtx 가 이 모양이다). */
export interface GitArea { root: string; git: GitPaths | null }

/**
 * git 이 그 글자로 열 파일의 실경로 — `..` 는 OS 처럼 심링크를 푼 뒤에 올라간다(그래서 미리 정리하지 않는다). 없는 파일은 있는 데까지 풀고
 * 나머지를 붙인다. 끊긴 심링크이거나 없는 폴더 뒤에 `..` 가 오면 알 수 없으므로 null.
 */
function realTarget(p: string): string | null {
    const rest: string[] = [];
    for (let cur = p; ;) {
        try { return path.join(fs.realpathSync.native(cur), ...rest); } catch { /* 없는 자리 — 위로 */ }
        if (fs.lstatSync(cur, { throwIfNoEntry: false })) return null;
        const [up, name] = [path.dirname(cur), path.basename(cur)];
        if (up === cur || name === '..' || name === '.') return null;
        rest.unshift(name);
        cur = up;
    }
}

/**
 * 서버가 확인 없이 고칠 수 없는 설정 파일인가 — 연결 폴더 밖이거나, 파일 kind 가드가 막는 자리(`.git` 구성 요소 아래, 믿는 git 디렉터리의
 * `config`·`config.worktree`)다. 적힌 경로와 실경로를 모두 본다(폴더 안 심링크를 지나 밖으로 나가는 길은 서버가 갈아 끼울 수 있다). 레포
 * 설정의 origin 은 상대경로로도 나온다 — from(작업 트리 맨 위) 기준이다. 풀지 못하면 믿지 않는다.
 */
export function trustedConfigFile(file: string, from: string, area: GitArea): boolean {
    const raw = path.isAbsolute(file) ? file : `${from}${path.sep}${file}`;
    let real: string | null;
    try { real = realTarget(raw); } catch { return false; }
    if (real === null) return false;
    return [path.resolve(raw), real].every((p) => !inside(p, area.root)
        || path.relative(area.root, p).split(path.sep).some((n) => n.toLowerCase() === '.git')
        || (!!area.git && [area.git.gitDir, area.git.commonDir].some((d) => p === path.join(d, 'config') || p === path.join(d, 'config.worktree'))));
}

/** `include.path`·`includeif.<조건>.path` 항목(값은 첫 줄바꿈 뒤, 없을 수 있다). 조건은 아무 글자나 올 수 있다. */
const INCLUDE_ENTRY = /^include(?:if\.[^\n]*)?\.path(?:\n([\s\S]*))?$/;

/** 바이트를 그대로 담은 latin1 글 → 원래 글. UTF-8 이 아니면 null — 다른 글자로 읽으면 다른 파일을 가리킨다. */
function utf8(latin1: string): string | null {
    const bytes = Buffer.from(latin1, 'latin1');
    return isUtf8(bytes) ? bytes.toString('utf8') : null;
}

/**
 * 이 git 이 서버가 고칠 수 있는 설정을 읽을 수 있는가. listed 는 `git config --includes --show-origin --list -z` 출력(origin·본문이 번갈아
 * `\0` 로 나뉜다)의 바이트, from 은 작업 트리 맨 위, env 는 git 에 줄 환경이다. 읽지 못한 것은 있는 것으로 본다. `file:` 이 아닌
 * origin(코어가 준 `-c`)은 건너뛴다.
 */
export function configExposed(listed: Buffer, from: string, env: NodeJS.ProcessEnv, area: GitArea): boolean {
    const home = env.HOME ?? os.homedir();
    const trusted = (f: string): boolean => trustedConfigFile(f, from, area);
    // 아직 없는 전역 설정은 목록에 나오지 않는다 — 홈이 연결 폴더 안이면 서버가 만들 수 있다.
    if (![path.join(home, '.gitconfig'), path.join(env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'git', 'config')].every(trusted)) return true;
    const tokens = listed.toString('latin1').split('\0');
    for (let i = 0; i + 1 < tokens.length; i += 2) {
        if (!tokens[i].startsWith('file:')) continue;
        const file = utf8(tokens[i].slice('file:'.length));
        if (file === null || !trusted(file)) return true;
        const include = INCLUDE_ENTRY.exec(tokens[i + 1]);
        if (!include) continue;
        const target = include[1] ? utf8(include[1]) : null;
        // `~사용자`·`%(prefix)`·`:(optional)` 는 풀지 않는다.
        if (target === null || /^(?:~(?!\/)|%\(|:\()/.test(target)) return true;
        const full = target.startsWith('~/') ? `${home}${target.slice(1)}` : path.isAbsolute(target) ? target : `${path.dirname(file)}${path.sep}${target}`;
        if (!trusted(full)) return true;
    }
    return false;
}

/**
 * PURE: 서버가 고칠 수 있는 설정이 섞여도 필터가 돌지 않게 하는 인자. 끌 수 없으면 null — `--attr-source` 는 git 2.41 부터이고, 설정 훅이
 * 생긴 2.54 에는 이벤트 단위 스위치(2.55)가 없다. version 은 `git --version`, format 은 `rev-parse --show-object-format` 출력.
 */
export function exposedGitArgs(version: string, format: string): string[] | null {
    const [major, minor] = (/^git version (\d+)\.(\d+)/.exec(version) ?? []).slice(1).map(Number);
    const tree = GIT_EMPTY_TREE[format.trim()];
    if (tree === undefined || major === undefined || major < 2 || (major === 2 && (minor < 41 || minor === 54))) return null;
    return [`--attr-source=${tree}`, '-c', 'core.attributesFile=/dev/null'];
}
