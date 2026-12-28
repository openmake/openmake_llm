/**
 * 파일 도구가 다루지 않는 자리 — 샌드박스의 도구 프로파일이 닫는 자리와 같은 목록이다(Rust `closed.rs`). 파일 도구는 이 프로세스 안에서 돌아
 * 샌드박스가 막지 못하므로 경로로 본다. 이름이 아니라 푼 경로로 견준다: 닫는 자리가 링크면 가리키는 곳을 연결해도 닫힌 채다.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
    CLOSED_PLACE_ERROR, HOLDS_CLOSED_ERROR, LINUX_SANDBOX_RECORD, OWN_DIR, OWN_READ_SUBPATHS, SECRET_SUBPATHS, TOOL_SECRET_SUBPATHS,
} from './constants';
import { secretLinks, type SecretLinks } from './sandbox';
import { once } from './linux-seen';

/** macOS 기본 볼륨(APFS)이 ASCII 와 같은 이름으로 보는 글자 전부(Rust 와 같은 표). */
const SAME_AS_ASCII: Record<string, string> = {
    '\u017f': 's', '\u212a': 'k', '\u00df': 'ss', '\u1e9e': 'ss', '\ufb00': 'ff', '\ufb01': 'fi', '\ufb02': 'fl', '\ufb03': 'ffi', '\ufb04': 'ffl', '\ufb05': 'st', '\ufb06': 'st',
};

/**
 * 표기를 접어 견준다 — 있는 것은 푼 경로가 실제 표기지만 아직 없는 이름은 알 수 없다. macOS 기본 볼륨(APFS)은 대소문자와, 한글·악센트를 합쳐 쓴 것과
 * 풀어 쓴 것을 같은 이름으로 본다. 닫는 이름은 ASCII 라 위의 표로 되지만 링크가 가리키는 곳은 아무 글자나 쓴다.
 */
function fold(p: string): string {
    const lower = (s: string): string => s.replace(/[A-Z]+/g, (c) => c.toLowerCase());
    if (!/[\u0080-\u{10ffff}]/u.test(p)) return lower(p);
    // 큰 글자로 갔다 와야 낱말 끝의 꼴(ς)도 같아진다. 글자마다 따로 바꾼다 — 한꺼번에 바꾸면 자리에 따라 꼴이 달라진다.
    return lower(p.normalize('NFD')).replace(/[\u0080-\u{10ffff}]/gu, (c) => SAME_AS_ASCII[c] ?? c.toUpperCase().toLowerCase()).normalize('NFD');
}

/** `p` 가 `dir` 자신이거나 그 안인가 — 구분자는 그 OS 의 것이다. */
const inside = (p: string, dir: string, sep: string): boolean => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** 연결할 때 정한 닫힌 자리 — 견줄 경로는 푼 것이어야 한다. */
export class Closed {
    /** 닫는 자리가 없는 것 — 코어가 스스로 만든 폴더를 다룰 때. */
    static readonly NONE = new Closed([], [], [], false, path.sep, [], null);

    private constructor(
        /** 안이 모두 닫힌 자리. */
        private readonly places: string[],
        /** `~/.openmake` 와 그 링크가 가리키는 곳 — kept 만 열린다. */
        private readonly own: string[],
        private readonly kept: string[],
        /** 연결 폴더가 own 안이면(설치본을 연결) own 은 닫지 않는다. */
        private readonly rootInOwn: boolean,
        private readonly sep: string,
        /** 닫힌 자리로 가는 길의 링크 — 다루는 것은 가리키는 곳이 정하고, 지우지는 못한다. */
        private readonly ways: string[],
        /** 다 닫지 못했을 때 사용자에게 알릴 글. */
        readonly missed: string | null,
    ) {}

    /** home·root(연결 폴더)는 푼 경로다. 홈 자신이나 그 위를 가리키는 링크는 버린다. os 는 경로 규칙이다(시험이 바꾼다). once 는 기록에 적힌 자리다. */
    static of(home: string, root: string, links: SecretLinks, os: typeof path.posix = path, once: { own: string[]; secrets: string[] } = { own: [], secrets: [] }): Closed {
        const targets = [...(links.secrets ?? []), ...(links.toolSecrets ?? []), ...once.secrets].filter((t) => !inside(home, t, os.sep));
        const own = [os.join(home, OWN_DIR), ...(links.own ? [links.own] : []), ...once.own.filter((t) => !inside(home, t, os.sep))];
        const names = [...SECRET_SUBPATHS, ...TOOL_SECRET_SUBPATHS].map((d) => os.join(home, d));
        return new Closed(
            [...names, ...targets, ...own.map((o) => os.join(o, LINUX_SANDBOX_RECORD))].map(fold),
            own.map(fold),
            own.flatMap((o) => OWN_READ_SUBPATHS.map((d) => fold(os.join(o, d)))),
            own.some((o) => inside(fold(root), fold(o), os.sep)),
            os.sep,
            [...(links.ways ?? []), ...(links.toolWays ?? [])].map(fold),
            links.missed ?? null,
        );
    }

    /** 연결할 때 이 PC 를 보고 정한다. 홈이 있는데 풀지 못하면 견줄 자리를 몰라 던진다(홈이 없으면 닫을 것도 없다). */
    static find(homeDir: string, root: string): Closed {
        let home = homeDir;
        try { home = fs.realpathSync.native(homeDir); } catch (e) { if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e; }
        // 샌드박스가 macOS·Linux 에만 있어 Windows 는 기록을 보지 않는다. 기록을 읽지 못하면 once 가 던져 파일을 다루지 않는다.
        const kept = process.platform === 'win32' ? { own: [], secrets: [] } : once(home, root);
        return Closed.of(home, root, secretLinks(home, root), path, kept);
    }

    /** p(푼 경로)가 닫힌 자리이거나 그 안인가. */
    has(p: string): boolean {
        const f = fold(p);
        const among = (list: string[]): boolean => list.some((c) => inside(f, c, this.sep));
        return among(this.places) || (!this.rootInOwn && among(this.own) && !among(this.kept));
    }

    /** p(푼 경로) 안에 닫힌 자리나 그리로 가는 링크가 있는가 — 폴더째 지우지 못하게 한다. */
    isUnder(p: string): boolean {
        const f = fold(p);
        return [...this.places, ...this.own, ...this.ways].some((c) => inside(c, f, this.sep));
    }

    check(p: string, rel: string | undefined): void {
        if (this.has(p)) throw new Error(`${CLOSED_PLACE_ERROR}${rel ?? '.'}`);
    }

    /** p(푼 경로)를 지워도 되는가 — 닫힌 자리도, 그것이 든 폴더도 지우지 않는다. */
    checkDelete(p: string, rel: string | undefined): void {
        this.check(p, rel);
        if (this.isUnder(p)) throw new Error(`${HOLDS_CLOSED_ERROR}${rel ?? '.'}`);
    }
}
