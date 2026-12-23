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
 * 끄는 방법: 외부 diff·textconv 는 `GIT_DIFF_FIXED_ARGS`, 내려받기는 `GIT_CHILD_ENV`(둘 다 이름과 무관하게 전부 닫는다). 설정 훅은
 * `core.hooksPath` 와 같은 뜻으로 어디서 왔든 끄고, 필터는 **서버가 확인 없이 고칠 수 있는 설정**이 정한 것만 끈다 — 둘 다 이름마다
 * 꺼야 해서 연산 직전에 설정을 읽어 `-c` 로 덮는다. 그런 설정은 레포 설정이 `include.path` 로 끌어온 연결 폴더 안 파일이다. 레포 자신의
 * `config` 는 파일 kind 가드가 막고(git-trust.ts) 폴더 밖 파일은 쓸 수 없으므로, 거기 적힌 필터(git-lfs·git-crypt)는 종전대로 돈다.
 *
 * 남는 것: 설정을 읽고 git 을 띄우기까지의 짧은 틈, 새 브랜치에서만 켜지는 `includeIf.onbranch`(add 는 만들기 전에 읽는다), 그리고 서브모듈 — `status`·`add` 는 채워진 서브모듈 안에서 git 을 하나 더 띄우고
 * 그 git 은 서브모듈 자신의 설정을 읽는다(코어가 만드는 worktree 의 서브모듈은 비어 있다).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { GitPaths } from './git-trust';

/**
 * 필터 키마다 끄는 값 — 빈 명령은 "필터 없음"이고, required 가 남으면 빈 명령이 오류가 된다. 빈 `process` 는 같은 필터의 clean·smudge 까지
 * 끄므로(실측) 믿지 않는 설정이 적은 키만 덮는다.
 */
const FILTER_OFF: Readonly<Record<string, string>> = { clean: '', smudge: '', process: '', required: 'false' };

const FILTER_KEY = /^filter\.(.*)\.(clean|smudge|process|required)$/s;
const HOOK_KEY = /^hook\.(.*)\.[^.]+$/s;

/** 이름에 `=` 이 있으면 `-c <키>=<값>` 이 다른 키로 읽혀 끌 수 없다. */
export class GitConfigGuardError extends Error {}

function inside(p: string, dir: string): boolean {
    return p === dir || p.startsWith(dir + path.sep);
}

/** 샌드박스 없이 git 을 띄울 때 아는 것 — 연결 폴더 realpath 와 믿기로 한 git 디렉터리(WorktreeCtx 가 이 모양이다). */
export interface GitArea { root: string; git: GitPaths | null }

/**
 * 서버가 확인 없이 고칠 수 없는 설정 파일인가 — 연결 폴더 밖이거나, 파일 kind 가드가 막는 자리(`.git` 구성 요소 아래, 믿는 git 디렉터리의
 * `config`·`config.worktree`)다. realpath 로 본다(심링크로 폴더 안 파일을 가리키면 믿지 않는다). 레포 설정의 origin 은
 * 상대경로로도 나온다 — from(작업 트리 맨 위) 기준이다. 풀지 못하면 믿지 않는다.
 */
export function trustedConfigFile(file: string, from: string, area: GitArea): boolean {
    let real: string;
    try { real = fs.realpathSync.native(path.resolve(from, file)); } catch { return false; }
    if (!inside(real, area.root)) return true;
    if (path.relative(area.root, real).split(path.sep).some((n) => n.toLowerCase() === '.git')) return true;
    return !!area.git && [area.git.gitDir, area.git.commonDir].some((d) => real === path.join(d, 'config') || real === path.join(d, 'config.worktree'));
}

/**
 * PURE: `git config --includes --show-origin --list -z` 출력 → 설정 훅 전부와 믿지 않는 설정의 필터를 끄는 `-c` 인자. 믿는 설정이 같은 필터를
 * 정했으면 그 값으로 되돌린다. 항목은 `\0` 로 나뉘고 origin·본문이 번갈아 온다. `file:` 이 아닌 origin(코어가 준 `-c`)은 건너뛴다.
 */
export function gitConfigOverrides(out: string, trusted: (file: string) => boolean): string[] {
    const tokens = out.split('\0');
    const good = new Map<string, string>();
    const filters = new Set<string>(); // 덮을 키 — `filter.<이름>.<키>`
    const names: string[] = [];
    const hooks = new Set<string>();
    for (let i = 0; i + 1 < tokens.length; i += 2) {
        if (!tokens[i].startsWith('file:')) continue;
        const nl = tokens[i + 1].indexOf('\n');
        const key = nl < 0 ? tokens[i + 1] : tokens[i + 1].slice(0, nl);
        const filter = FILTER_KEY.exec(key);
        const hook = HOOK_KEY.exec(key);
        if (hook) { hooks.add(hook[1]); names.push(hook[1]); continue; }
        if (!filter) continue;
        if (trusted(tokens[i].slice('file:'.length))) good.set(key, nl < 0 ? 'true' : tokens[i + 1].slice(nl + 1));
        else { filters.add(key).add(`filter.${filter[1]}.required`); names.push(filter[1]); }
    }
    const bad = names.find((n) => n.includes('='));
    if (bad !== undefined) throw new GitConfigGuardError(`git 설정의 필터·훅 이름을 끌 수 없어 실행하지 않았습니다: ${JSON.stringify(bad)}`);
    const pairs = [
        ...[...filters].map((k) => [k, good.get(k) ?? FILTER_OFF[k.slice(k.lastIndexOf('.') + 1)]]),
        ...[...hooks].map((n) => [`hook.${n}.enabled`, 'false']),
    ];
    return pairs.flatMap(([k, v]) => ['-c', `${k}=${v}`]);
}
