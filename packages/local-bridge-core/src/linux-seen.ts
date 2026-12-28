/**
 * 연결할 때 본 것(`Seen`)과, 다시 켠 뒤에도 알아야 하는 것(`Record`). Rust 의 `linux_sandbox/seen.rs` 를 옮긴 것.
 *
 * 연결할 때의 모습이 기준이고, 명령마다 그것과 견준다.
 *
 * 기록 파일(`~/.openmake/linux-sandbox.json`)은 서버 쪽 로컬 브리지(여기)와 openmake_code(Rust)가 같은 홈이면 함께 쓴다. `places` 는 모양을
 * 같게 하고, `worked` 는 도장 모양이 프로그램마다 달라 열쇠를 다르게 둔다(여기는 `llm-exec`, Rust 는 `exec`·`server`). 다시 쓸 때 서로 남의
 * 칸을 지우지 않는다(merge 로 합친 뒤 내 것만 덮는다).
 */
import * as fs from 'fs';
import * as path from 'path';
import {
    HOME_PRIVACY_SUBPATHS, OWN_DIR, SECRET_LINK_SCAN_MAX, SECRET_SUBPATHS, TOOL_SECRET_SUBPATHS,
} from './constants';
import type { GitPaths } from './git-trust';
import type { LinuxSandboxSpec } from './linux-sandbox';
import { realOrNull as real, secretLinks, within } from './sandbox';

/**
 * git 디렉터리 안에서 나중에 샌드박스 밖의 git 이 읽고 실행하는 것 — macOS 의 git 금지 줄에 `gitdir` 을 더했다.
 */
const GIT_RUNS_LATER = ['hooks', 'config', 'config.worktree', 'commondir', 'gitdir'];
/** git 디렉터리 안의 git 자신의 폴더 — 서브모듈을 찾을 때 내려가지 않는다(`modules`·`worktrees` 는 `walk` 가 따로 본다). */
const GIT_OWN_DIRS = ['objects', 'refs', 'logs', 'hooks', 'info', 'lfs', 'rr-cache', 'branches', 'reftable', 'modules', 'worktrees'];
/** 다시 연결하라는 글의 앞말 — 뒤에 남은 명령을 먼저 끝내게 한다. */
const LEFT = '뒤에 띄워 둔 명령이 남아 있으면 끝내거나 PC 를 다시 켠 뒤';
/** 서브모듈과 다른 worktree 를 이만큼만 본다 — 붙이는 자리가 많으면 명령마다 느려진다. */
const OTHERS_MAX = 100;
/** `~/.openmake` 안의 기록. 갇힌 명령에는 그 폴더가 빈 폴더라 닿지 못한다. */
export const RECORD = 'linux-sandbox.json';
const RECORD_MAX = 1 << 18;
/** 비밀 자리 하나가 가리키던 곳을 이만큼 기억한다 — 오래된 것을 남긴다. */
const PLACES_MAX = 32;
/** 비밀 폴더 **안의** 링크가 가리키던 곳을 적는 칸 — 비밀 자리마다의 한계(PLACES_MAX)를 쓰지 않게 따로 둔다. */
const LINKS = 'links';
/** 도구 전용 자격 폴더 안의 링크가 가리키던 곳 — 파일 도구에만 닫는다. 승인된 명령은 전처럼 읽는다. */
const TOOL_LINKS = 'toolLinks';
const isLinks = (sub: string): boolean => sub === LINKS || sub === TOOL_LINKS;
/** 이보다 긴 경로는 적지 않는다 — Linux 의 경로 한계다. */
const PLACE_MAX = 4096;

const join = (...p: string[]): string => path.posix.join(...p);
const exists = (p: string): boolean => { try { fs.lstatSync(p); return true; } catch { return false; } };
const isDir = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
/** 그 자리 그대로인 폴더 — 경로에 링크가 없다. */
const inPlace = (d: string): boolean => isDir(d) && real(d) === d;
function makePrivate(p: string): void { fs.mkdirSync(p, { recursive: true, mode: 0o700 }); }

/** 사람이 보는 글에 넣을 이름 — 제어 문자와, 보이지 않거나 글의 방향을 바꾸는 글자를 뺀다. */
export function clean(s: string): string {
    let out = '';
    for (const c of s) {
        const n = c.codePointAt(0)!;
        if (n < 0x20 || (n >= 0x7f && n <= 0x9f)) { out += ' '; continue; }
        if (n === 0xad || n === 0x61c || (n >= 0x200b && n <= 0x200f) || (n >= 0x2028 && n <= 0x202e)
            || (n >= 0x2060 && n <= 0x206f) || n === 0xfeff || (n >= 0xe0000 && n <= 0xe0fff)) continue;
        out += c;
    }
    return out;
}

/**
 * 연결할 때의 모습을 글자로 적는다 — 없음은 null, 폴더 `D`, 보통 파일 `F`, 링크 `L:` + 가리키는 곳. `===` 로 견주고 `L:` 로 링크를 가린다.
 */
type Was = string | null;
function look(p: string): Was {
    let st: fs.Stats;
    try { st = fs.lstatSync(p); } catch { return null; }
    if (st.isSymbolicLink()) { try { return `L:${fs.readlinkSync(p)}`; } catch { return 'L:'; } }
    if (st.isDirectory()) return 'D';
    return 'F';
}
const isLink = (w: Was): boolean => w !== null && w.startsWith('L:');

/** 지웠다 다시 만들면 달라지는 것 — inode 와 만든 때. */
type Id = [number, number] | null;
function idOf(p: string): Id {
    try { const st = fs.lstatSync(p); return [Number(st.ino), st.birthtimeMs]; } catch { return null; }
}
const sameId = (a: Id, b: Id): boolean => (a === null || b === null ? a === b : a[0] === b[0] && a[1] === b[1]);

/** 지킬 이름 하나와 연결할 때의 모습. */
interface Name {
    at: string;
    was: Was;
    /** 이것이 연결할 때의 것이 아니면 이 이름을 보지 않는다 — 다른 창이나 이 프로그램이 worktree 를 지웠거나 다시 만든 것이다. */
    of: [string, Id] | null;
    /** 링크여도 가리키는 곳을 덮지 않고 견주기만 한다. */
    watch: boolean;
}
const stands = (n: Name): boolean => n.of === null || sameId(idOf(n.of[0]), n.of[1]);

/** 읽기 전용으로 덮을 이름. */
export interface Keep { at: string; link: boolean }

/** 연결할 때 본 것. */
export class Seen {
    private names: Name[] = [];
    /** 비밀 자리(홈 기준)가 링크를 거쳐 가리키는, 또는 전에 가리키던 곳. 띄울 때마다 더한다(lookAgain). */
    private places_: Map<string, string[]>;
    /** 비밀 폴더 안의 링크가 연결할 때 가리킨 곳. 전에 가리키던 것까지는 `places_` 의 LINKS 에 있다. */
    private linksNow_: string[] = [];
    /** 서브모듈·worktree 가 많아 다 보지 못했다. */
    cut = false;

    private constructor(places: Map<string, string[]>) { this.places_ = places; }

    /** bwrap 이 없어 가두지 못하는 PC — 볼 것이 없다. */
    static none(): Seen { return new Seen(new Map()); }

    static see(spec: LinuxSandboxSpec, record: Record): Seen {
        const linksNow = record.linksNow(spec.home, spec.root); // placesNow 보다 먼저 — LINKS 칸을 더한다
        const seen = new Seen(record.placesNow(spec.home));
        seen.linksNow_ = linksNow;
        const own = join(spec.home, OWN_DIR);
        if (isLink(look(own))) seen.add(own, null, true);
        const mine = gitDirs(spec.protect);
        for (const d of mine) for (const n of GIT_RUNS_LATER) seen.add(join(d, n), null, false);
        const others = new Others();
        for (const d of mine) others.walk(d);
        seen.cut = others.cut;
        const list = others.found.filter((d) => !mine.includes(d));
        // 연결 폴더의 것이 먼저다 — 연결 폴더가 worktree 면 아래에도 나오는데, 이것은 다른 창이 바꿔도 알린다.
        const ownGit = join(spec.root, '.git');
        const files: [string, string | null][] = [[ownGit, null]];
        for (const d of list) { const f = checkoutOf(d); if (f !== null) files.push([f, f]); }
        for (const [f, of] of files) {
            const w = look(f);
            if (within(f, spec.root) && (w === 'F' || isLink(w))) seen.add(f, of, true);
        }
        for (const d of list) for (const n of GIT_RUNS_LATER) seen.add(join(d, n), d, false);
        return seen;
    }

    private add(at: string, of: string | null, watch: boolean): void {
        if (this.names.some((n) => n.at === at)) return;
        this.names.push({ at, was: look(at), of: of === null ? null : [of, idOf(of)], watch });
    }

    *keeps(): Iterable<Keep> {
        for (const n of this.names) {
            const link = isLink(n.was);
            if (n.was !== null && !(link && n.watch) && stands(n)) yield { at: n.at, link };
        }
    }

    /**
     * 비밀 자리가 지금 가리키는 곳을 더하고 적어 둔다 — 명령을 띄우기 바로 앞에 부른다. 연결한 뒤에 바뀐 링크가 가리키는 곳도 덮고, 그 링크가 다시 바뀌어도
     * 잊지 않는다. 연결한 폴더가 그 사이 비밀 자리가 되었으면 거절하는 글을 돌려준다 — 덮기만 하면 빈 폴더로 보인다.
     */
    lookAgain(spec: LinuxSandboxSpec): string | null {
        this.places_ = Record.again(spec, this.places_);
        return this.onceSecret(spec);
    }

    /** 비밀 자리 `sub`(홈 기준)로 덮을 곳들 — 지금 것과 전에 가리키던 곳. 모두 푼 경로다. */
    places(home: string, sub: string): string[] {
        const now = real(join(home, sub));
        const all: string[] = now === null ? [] : [now];
        for (const p of this.places_.get(sub) ?? []) {
            if (!all.includes(p) && real(p) === p) all.push(p);
        }
        return all;
    }

    /** 비밀 폴더 안의 링크로 덮을 곳들 — 지금 것과 전에 가리키던 곳 가운데 지금 있는 것. 모두 푼 경로다. */
    linked(): string[] {
        return (this.places_.get(LINKS) ?? []).filter((p) => real(p) === p);
    }

    /** `root` 가 전에 비밀 자리나 비밀 폴더 안의 링크가 가리키던 곳이면 거절하는 글 — 덮으면 까닭 없이 빈 폴더로 보인다. */
    onceSecret(spec: LinuxSandboxSpec): string | null {
        const old = (all: string[], now: string[]): boolean => all.some((p) => !now.includes(p) && within(spec.root, p));
        const sub = SECRET_SUBPATHS.find((s) => old(this.places(spec.home, s), real(join(spec.home, s)) !== null ? [real(join(spec.home, s)) as string] : []));
        let key: string;
        let what: string;
        if (sub !== undefined) { key = sub; what = `~/${sub} 가`; }
        else if (old(this.linked(), this.linksNow_)) { key = LINKS; what = '비밀 폴더 안의 링크가'; }
        else return null;
        return `이 폴더는 전에 ${what} 가리키던 곳이라 명령을 실행하지 않습니다. 비밀이 들어 있지 않은 폴더면 ~/${OWN_DIR}/${RECORD} 의 "${key}" 에서 이 폴더를 지우세요. 그런 다음 ${LEFT} 다시 연결하세요.`;
    }

    /** 연결한 뒤 바뀐 것이 있으면 명령을 거절하는 글. */
    changed(): string | null {
        const n = this.names.find((m) => look(m.at) !== m.was && stands(m));
        if (n === undefined) return null;
        const what = n.at.endsWith(`/${OWN_DIR}`)
            ? '이 프로그램의 설정과 비밀이 있는 자리라 명령을 더 실행하지 않습니다. 이 프로그램을 쓰기 전에'
            : 'git 이 샌드박스 밖에서 읽거나 실행하는 자리라 명령을 더 실행하지 않습니다. 그 폴더에서 git 을 쓰기 전에';
        return `${clean(n.at)} 가 연결한 뒤에 바뀌었습니다. ${what} 내용을 보고, 직접 바꾼 것이 아니면 되돌리세요. 그런 다음 ${LEFT} 다시 연결하세요.`;
    }

}

const common = (p: GitPaths): string => (p.commonDir === '' ? p.gitDir : p.commonDir);

/** 지킬 git 디렉터리 — 겹치는 것과 자리가 바뀐 것은 뺀다. */
export function gitDirs(list: GitPaths[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of list) {
        if (p.gitDir === '') continue;
        for (const d of [common(p), p.gitDir]) {
            if (!seen.has(d) && inPlace(d)) { seen.add(d); out.push(d); }
        }
    }
    return out;
}

/** git 이 git 디렉터리로 읽을 폴더인가 — `HEAD` 만으로는 모자라다(보통 저장소의 `logs` 에도 `HEAD` 가 있다). */
const isGitDir = (d: string): boolean => exists(join(d, 'HEAD')) && exists(join(d, 'objects'));

/** 한 git 디렉터리에 딸린 서브모듈과 worktree 의 git 디렉터리. */
class Others {
    found: string[] = [];
    private looked = 0;
    cut = false;

    walk(git: string): void {
        const trees = join(git, 'worktrees');
        // 그런 이름의 서브모듈이면 안의 것은 worktree 가 아니다.
        if (!this.found.includes(trees)) for (const d of this.dirs(trees, [])) this.take(d);
        this.modules(join(git, 'modules'));
    }

    /**
     * 서브모듈의 이름에는 `/` 가 있을 수 있다(`libs/foo`). `HEAD` 가 있어도 그 아래를 마저 본다. git 디렉터리 안에서는 git 자신의 폴더로 내려가지 않는다(이름이 같은 서브모듈은 `isGitDir` 로 가른다).
     */
    private modules(at: string): void {
        if (this.found.includes(at)) return;
        for (const d of this.dirs(at, [])) this.module(d);
    }

    private module(d: string): void {
        const git = exists(join(d, 'HEAD'));
        // 아래가 먼저다 — `modules` 라는 서브모듈을 `walk` 가 서브모듈을 담은 폴더로 보고 객체까지 훑지 않게.
        for (const sub of this.dirs(d, git ? GIT_OWN_DIRS : [])) this.module(sub);
        if (git) this.take(d);
    }

    private take(d: string): void {
        if (this.found.includes(d)) return;
        if (this.found.length >= OTHERS_MAX) { this.cut = true; return; }
        this.found.push(d);
        this.walk(d);
    }

    /** 안의 폴더를 이름순으로 — 링크는 따라가지 않고, `skip` 의 이름은 뺀다(이름이 같아도 진짜 git 디렉터리면 본다). */
    private dirs(at: string, skip: string[]): string[] {
        if (this.cut || !inPlace(at)) return [];
        const out: string[] = [];
        let ents: fs.Dirent[];
        try { ents = fs.readdirSync(at, { withFileTypes: true }); } catch { return []; }
        for (const e of ents) {
            this.looked += 1;
            if (this.looked > OTHERS_MAX * 20) { this.cut = true; break; }
            const d = join(at, e.name);
            if (e.isDirectory() && (!skip.includes(e.name) || isGitDir(d))) out.push(d);
        }
        out.sort();
        return out;
    }
}

/** 보통 파일만 연다 — 명령이 심은 FIFO 를 열다 멈추지 않게 기다리지 않고 연다. 보통 파일이 아니면 코드 ENOTREG 로 던진다. */
function openPlain(p: string): number {
    const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try { if (!fs.fstatSync(fd).isFile()) { const e = new Error('보통 파일이 아닙니다') as NodeJS.ErrnoException; e.code = 'ENOTREG'; throw e; } } catch (e) { try { fs.closeSync(fd); } catch { /* 무시 */ } throw e; }
    return fd;
}

/** 보통 파일에서 max 바이트까지 읽는다 — 못 읽으면 null. */
function readSmall(p: string, max: number): string | null {
    let fd: number;
    try { fd = openPlain(p); } catch { return null; }
    try {
        const buf = Buffer.alloc(max);
        const n = fs.readSync(fd, buf, 0, max, 0);
        return buf.subarray(0, n).toString('utf8');
    } catch { return null; } finally { try { fs.closeSync(fd); } catch { /* 닫기 실패 무시 */ } }
}

/** 기록 파일의 한 칸을 Map 으로 — 이 프로그램이 쓰지 않는 모양이면 던진다. 없는 칸은 빈 것이다. */
function asMap<T>(x: unknown, ok: (v: unknown) => v is T): Map<string, T> {
    const m = new Map<string, T>();
    if (x === undefined || x === null) return m;
    if (typeof x !== 'object' || Array.isArray(x)) throw new Error('모양이 다릅니다');
    for (const [k, v] of Object.entries(x as { [k: string]: unknown })) {
        if (!ok(v)) throw new Error('모양이 다릅니다');
        m.set(k, v);
    }
    return m;
}
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((p) => typeof p === 'string' && !/\p{Surrogate}/u.test(p));
const isStr = (v: unknown): v is string => typeof v === 'string';

/**
 * 이 git 디렉터리를 가리키는 작업 폴더의 `.git` 파일 — worktree 는 `gitdir` 에, 서브모듈은 `core.worktree` 에 적혀 있다. 읽은 값이 틀려도
 * 연결 폴더 안의 파일 하나를 읽기 전용으로 둘 뿐이다.
 */
function checkoutOf(git: string): string | null {
    const at = (p: string): string => (p.startsWith('/') ? join(p) : join(git, p));
    const g = readSmall(join(git, 'gitdir'), 1 << 13);
    if (g !== null) { const t = at(g.replace(/\n+$/, '')); return t.endsWith('/.git') ? t : null; }
    const config = readSmall(join(git, 'config'), 1 << 16);
    if (config === null) return null;
    for (const l of config.split('\n')) {
        const i = l.indexOf('=');
        if (i < 0) continue;
        if (l.slice(0, i).trim().toLowerCase() === 'worktree') {
            const tree = l.slice(i + 1).trim().replace(/^"|"$/g, '');
            return join(at(tree), '.git');
        }
    }
    return null;
}

/** 다시 켠 뒤에도 알아야 하는 것 — 비밀 자리가 가리키던 곳과, 이 PC 에서 bwrap 으로 가둔 적이 있는가. */
export class Record {
    private dir: string;
    private places_ = new Map<string, string[]>();
    private worked_ = new Map<string, string>();

    private constructor(dir: string) { this.dir = dir; }

    private static at(home: string): Record {
        const own = join(home, OWN_DIR);
        return new Record(real(own) ?? own);
    }

    /** 아는 자리(known)에 기록과 지금 가리키는 곳을 더해 적고 돌려준다 — 다른 창이 본 것도 안다. 기록을 읽지 못하면 아는 것만으로 이어 가고 적지 않는다. */
    static again(spec: LinuxSandboxSpec, known: Map<string, string[]>): Map<string, string[]> {
        const r = Record.at(spec.home);
        r.places_ = known;
        try { r.merge(); } catch { /* 아는 것만으로 덮는다 */ }
        r.linksNow(spec.home, spec.root);
        const now = r.placesNow(spec.home);
        r.save();
        return now;
    }

    /** 파일이 없으면 빈 기록이다. 있는데 다 읽지 못하면 던진다 — 잊은 채 이어 가면 가리키던 곳이 열린다. */
    static load(home: string): Record {
        const r = Record.at(home);
        try { r.merge(); } catch (e) {
            throw new Error(`~/${OWN_DIR}/${RECORD} 을 읽지 못해 명령을 실행하지 않습니다(${clean((e as Error).message)}). 비밀이 있던 자리를 적어 둔 파일입니다. ~/.ssh 같은 비밀 폴더가 링크였던 적이 있으면 가리키던 폴더에 비밀이 남아 있지 않은지 보고, 이 파일을 지우세요. 그런 다음 ${LEFT} 다시 연결하세요.`);
        }
        return r;
    }

    /** 파일에 있는 것 — 없으면 빈 것, 이 프로그램이 쓰지 않는 모양이면 던진다. */
    private static read(file: string): { places: Map<string, string[]>; worked: Map<string, string> } {
        let fd: number;
        try { fd = openPlain(file); } catch (e) {
            const code = (e as NodeJS.ErrnoException).code;
            if (code === 'ENOENT' || code === 'ENOTDIR') return { places: new Map(), worked: new Map() };
            throw e;
        }
        let text: string;
        try {
            const buf = Buffer.alloc(RECORD_MAX + 1);
            const n = fs.readSync(fd, buf, 0, RECORD_MAX + 1, 0);
            if (n > RECORD_MAX) throw new Error('너무 큽니다');
            text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf.subarray(0, n));
        } finally { try { fs.closeSync(fd); } catch { /* 무시 */ } }
        let v: unknown;
        try { v = JSON.parse(text); } catch { throw new Error('JSON 이 아닙니다'); }
        if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('모양이 다릅니다');
        const obj = v as { [k: string]: unknown };
        return { places: asMap(obj.places, isStrings), worked: asMap(obj.worked, isStr) };
    }

    /** 파일에 있는 것을 더한다 — 다른 창이 그 사이 적었을 수 있다. */
    private merge(): void {
        const { places, worked } = Record.read(join(this.dir, RECORD));
        for (const [sub, list] of places) {
            const all = list.filter((p) => p.startsWith('/'));
            for (const p of this.places_.get(sub) ?? []) if (!all.includes(p)) all.push(p);
            this.places_.set(sub, all);
        }
        for (const [k, s] of worked) if (!this.worked_.has(k)) this.worked_.set(k, s);
    }

    /** 파일에 적을 글 — 읽을 수 있는 크기에 맞춘다. 넘치면 링크의 칸(isLinks), 그다음 가장 많이 차지한 자리의 새것부터 버리고 `worked` 는 늘 남긴다.
     * openmake_code 와 같은 글(들여쓰기 2칸)을 쓰고 같은 것을 버린다(크기는 바이트로, 같으면 이름이 뒤인 칸) — 다르면 저쪽이 남긴 자리를 여기서 버린다. */
    private text(): string {
        for (const [sub, all] of this.places_) {
            const keep = all.filter((p) => Buffer.byteLength(p) <= PLACE_MAX).slice(0, isLinks(sub) ? SECRET_LINK_SCAN_MAX : PLACES_MAX);
            all.length = 0;
            all.push(...keep);
        }
        for (;;) {
            const v = { places: mapToObj(this.places_), worked: mapToObj(this.worked_) };
            const text = `${JSON.stringify(v, null, 2)}\n`;
            if (Buffer.byteLength(text) <= RECORD_MAX) return text;
            // 링크의 칸을 먼저, 그다음 가장 큰 자리를 버린다.
            let most: string[] | null = null;
            let best: [boolean, number] = [false, -1];
            for (const [sub, all] of byName(this.places_)) {
                const total = all.reduce((a, p) => a + Buffer.byteLength(p), 0);
                const key: [boolean, number] = [isLinks(sub) && total > 0, total];
                if (key[0] > best[0] || (key[0] === best[0] && key[1] >= best[1])) { best = key; most = all; }
            }
            if (most === null || most.length === 0) return text;
            most.pop();
        }
    }

    /** 비밀 폴더 안의 링크가 지금 가리키는 곳을 더하고 돌려준다 — 비밀 자리로 이미 덮는 것은 뺀다. 도구 전용 자격 폴더의 것은 제 칸에 더하기만 한다. */
    linksNow(home: string, root: string): string[] {
        const links = secretLinks(home, root);
        const besides = (list: string[] = [], subs: readonly string[]): string[] => {
            const shut = subs.flatMap((s) => real(join(home, s)) ?? []);
            return list.filter((t) => !shut.some((s) => within(t, s)));
        };
        const now = besides(links.secrets, SECRET_SUBPATHS);
        for (const [key, list] of [[LINKS, now], [TOOL_LINKS, besides(links.toolSecrets, TOOL_SECRET_SUBPATHS)]] as const) {
            if (list.length === 0) continue;
            const all = this.places_.get(key) ?? [];
            for (const t of list) if (!all.includes(t)) all.push(t);
            this.places_.set(key, all);
        }
        return now;
    }

    /** 지금 가리키는 곳을 더해 돌려준다 — 링크를 거치지 않는 자리는 적지 않는다. */
    placesNow(home: string): Map<string, string[]> {
        const own = join(home, OWN_DIR);
        const ownReal = real(own) ?? own;
        const subs = [OWN_DIR, ...HOME_PRIVACY_SUBPATHS, ...SECRET_SUBPATHS, ...TOOL_SECRET_SUBPATHS];
        for (const sub of subs) {
            const at = join(home, sub);
            // `~/.openmake` 만 링크면 그 안의 것은 그 폴더 하나로 덮인다.
            const rest = sub.startsWith(`${OWN_DIR}/`) ? sub.slice(OWN_DIR.length + 1) : null;
            const plain = rest !== null ? join(ownReal, rest) : at;
            const t = real(at);
            if (t === null || t === plain) continue;
            const all = this.places_.get(sub) ?? [];
            if (!all.includes(t)) all.push(t);
            this.places_.set(sub, all);
        }
        return new Map([...this.places_].map(([k, v]) => [k, [...v]]));
    }

    worked(how: string, bin: string): boolean { return this.worked_.get(how) === stamp(bin); }
    mark(how: string, bin: string): void { this.worked_.set(how, stamp(bin)); }

    /** 파일 도구가 닫을 자리 — `OWN_DIR` 칸은 링크인 `~/.openmake` 가 가리키던 곳(own), 비밀 자리와 그 안의 링크는 secrets. 문서 폴더처럼 비밀이 아닌 칸은 닫지 않는다.
     * TOOL_LINKS 가운데 연결 폴더(root)를 품은 것은 보지 않는다 — 다른 폴더를 연결하면 닫아야 하므로 지우지는 않는다. */
    closedPlaces(root: string): { own: string[]; secrets: string[] } {
        const at = (sub: string): string[] => this.places_.get(sub) ?? [];
        return { own: [...at(OWN_DIR)], secrets: [...[...SECRET_SUBPATHS, ...TOOL_SECRET_SUBPATHS, LINKS].flatMap(at), ...at(TOOL_LINKS).filter((p) => !within(root, p))] };
    }

    /** 못 적으면 두고 본다 — 이 연결에서는 `Seen` 이 안다. 다른 프로그램의 `worked` 칸은 남기고, 그 사이 읽지 못하게 된 파일은 덮어쓰지 않는다. */
    save(): void {
        const mine = new Map(this.worked_);
        try { this.merge(); } catch { return; }
        for (const [k, s] of mine) this.worked_.set(k, s);
        const text = this.text();
        const file = join(this.dir, RECORD);
        const cur = readSmall(file, RECORD_MAX);
        if (cur === text || Buffer.byteLength(text) > RECORD_MAX) return;
        const tmp = `${file}.${process.pid}-${Date.now()}`;
        try {
            makePrivate(this.dir);
            try { fs.unlinkSync(tmp); } catch { /* 없으면 그만 */ }
            const fd = fs.openSync(tmp, 'wx', 0o600);
            // 이름을 바꾼 뒤 전원이 나가 빈 파일이 남으면 다음에 거절한다.
            try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
            fs.renameSync(tmp, file);
        } catch { try { fs.unlinkSync(tmp); } catch { /* 치우기 실패 무시 */ } }
    }
}

/**
 * 다시 켠 뒤에도 닫아야 하는 자리 — 기록(`~/.openmake/linux-sandbox.json`)에 적힌, 비밀 자리가 가리키던 곳. 파일이 없으면 빈 것, 있는데 읽지 못하면
 * `Record.load` 가 던진다(파일을 다루지 않는다). 샌드박스가 macOS·Linux 에만 있어 Windows 에서는 부르지 않는다.
 */
export function once(home: string, root: string): { own: string[]; secrets: string[] } {
    return Record.load(home).closedPlaces(root);
}

const byName = <T>(m: Map<string, T>): [string, T][] => [...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
const mapToObj = <T>(m: Map<string, T>): { [k: string]: T } => Object.fromEntries(byName(m));

/** 이 bwrap 이 이 PC 에서 돌지를 정하는 것 — 관리자만 바꿀 수 있다. 달라졌으면 전에 된 것은 근거가 아니다(배포판이 막았을 수 있다). */
function stamp(bin: string): string {
    let m = '';
    try { const s = fs.statSync(bin); m = `${Number(s.ino)} ${s.size} ${Math.floor(s.mtimeMs / 1000)} ${(s.mode & 0o7777).toString(8)}`; } catch { /* 없으면 빈 것 */ }
    const kernel = [
        'kernel/osrelease',
        'kernel/apparmor_restrict_unprivileged_userns',
        'kernel/unprivileged_userns_clone',
        'user/max_user_namespaces',
    ].map((k) => (readSmall(`/proc/sys/${k}`, 256) ?? '').trim()).join(' ');
    return `${bin} ${m} ${kernel}`;
}
