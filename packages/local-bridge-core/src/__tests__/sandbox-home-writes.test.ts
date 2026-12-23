/**
 * 샌드박스 프로파일이 홈에서 여는 쓰기 — 2026-12-23 보안 점검 B-2.
 *
 * 결함: 두 프로파일이 `.cargo`·`.gradle`·`.m2` 를 폴더째 열어, 샌드박스 안의 자식이 사용자가 다음에 셸·cargo·gradle 을 켤 때 샌드박스 밖에서
 * 도는 파일(`.cargo/env`·`.gradle/init.d` 등)을 심을 수 있었다. 도구 프로파일은 확인도 없이 뜨는 자식이라 더 나빴다.
 * 커널 사례의 "홈"은 실제 홈 아래 임시 폴더다 — 프로파일이 늘 여는 임시 경로 밖이어야 거부가 성립한다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { EXEC_CACHE_WRITE_SUBPATHS, SANDBOX_BIN, SANDBOX_ENABLED } from '../constants';
import { ensureCacheDirs, sandboxProfileText } from '../sandbox';

/** exec 프로파일이 여는 자리(그 아래 파일 하나씩) — 목록을 넓히면 여기서 드러난다. */
const OPEN = [
    '.npm/_cacache/x', '.cache/pip/x', 'Library/Caches/Yarn/x', '.cargo/registry/cache/x', '.cargo/git/db/x', '.gradle/caches/x', '.gradle/wrapper/dists/x',
    '.gradle/native/x', '.gradle/daemon/x', '.gradle/.tmp/x', '.m2/repository/x', '.yarn/berry/x', '.pnpm-store/x', 'go/pkg/mod/x',
];
/** 셸·빌드 도구가 스스로 읽어 실행하는 자리 — 어느 프로파일에서도 닫힌다. */
const AUTORUN = [
    '.cargo/env', '.cargo/bin/cargo', '.cargo/config', '.cargo/config.toml', '.cargo/credentials.toml', '.gradle/init.d/x.gradle', '.gradle/init.gradle',
    '.gradle/gradle.properties', '.m2/settings.xml', '.m2/toolchains.xml', '.m2/extensions.xml', '.npmrc', '.zshrc', '.zshenv', '.bash_profile', '.gitconfig',
    '.config/git/config', 'go/bin/x', 'Library/LaunchAgents/x.plist',
    // 여는 캐시 폴더 안에 있지만 사용자가 셸·npx·yarn·커밋·앱을 켤 때 실행되는 자리(보안 점검 F-2)
    '.npm/_npx/h/node_modules/.bin/x', '.cache/p10k-instant-prompt-u.zsh', '.cache/p10k-dump-u.zsh', '.cache/P10K-instant-prompt-u.zsh',
    '.cache/gitstatus/gitstatusd', '.cache/pre-commit/repo/x', '.cache/node/corepack/v1/yarn/1/yarn.js', '.yarn/bin/yarn', '.yarn/releases/yarn.cjs',
    '.yarn/plugins/x.cjs', 'Library/Caches/com.example.app.ShipIt/update/x',
];

const within = (p: string, d: string): boolean => p === d || p.startsWith(`${d}/`);

describe('프로파일 문자열 — 홈에서 여는 쓰기', () => {
    /** 프로파일의 쓰기 허용 subpath 중 홈 아래 것(홈 기준 상대경로). */
    const opened = (tool: boolean): string[] => sandboxProfileText('/work/repo', null, '/H', tool).split('\n')
        .filter((l) => l.startsWith('(allow file-write*')).flatMap((l) => [...l.matchAll(/\((?:subpath|literal) "\/H\/([^"]*)"\)/g)].map((m) => m[1]));

    it('exec 는 캐시의 데이터 자리만 연다', () => {
        expect(opened(false)).toEqual([
            '.npm', '.cache', 'Library/Caches', '.cargo/registry', '.cargo/git', '.gradle/caches', '.gradle/wrapper', '.gradle/native', '.gradle/daemon',
            '.gradle/.tmp', '.m2/repository', '.yarn/berry', '.pnpm-store', 'go/pkg',
        ]);
        expect(opened(false)).toEqual(EXEC_CACHE_WRITE_SUBPATHS);
        expect(OPEN.filter((p) => !opened(false).some((d) => within(p, d)))).toEqual([]);
    });
    it('도구는 홈에 쓰기를 하나도 열지 않는다', () => expect(opened(true)).toEqual([]));
    it('캐시 안의 자동 실행 자리는 허용 줄 뒤에서 다시 막는다 — 홈 경로의 정규식 글자는 글자 그대로 읽힌다', () => {
        const lines = sandboxProfileText('/work/repo', null, '/U/a.b+c', false).split('\n');
        const allow = lines.findIndex((l) => l.startsWith('(allow file-write* (subpath "/U/a.b+c/.npm")'));
        expect(lines[allow + 1]).toBe('(deny file-write* (literal "/U/a.b+c/.npm") (literal "/U/a.b+c/.cache") (literal "/U/a.b+c/Library/Caches")'
            + ' (subpath "/U/a.b+c/.npm/_npx") (subpath "/U/a.b+c/.cache/node") (subpath "/U/a.b+c/.cache/gitstatus") (subpath "/U/a.b+c/.cache/pre-commit")'
            + ' (regex "^/U/a\\\\.b\\\\+c/\\\\.cache/p10k-") (regex "^/U/a\\\\.b\\\\+c/Library/Caches/[^/]*\\\\.ShipIt(/|$)"))');
    });
});

(SANDBOX_ENABLED ? describe : describe.skip)('커널(sandbox-exec) — 가짜 홈에 실제로 써 본다', () => {
    let home = '';
    let root = '';
    beforeEach(() => {
        home = fs.mkdtempSync(path.join(fs.realpathSync(os.userInfo().homedir), '.omk-home-writes-'));
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-home-writes-root-')));
        for (const p of [...OPEN, ...AUTORUN]) fs.mkdirSync(path.dirname(path.join(home, p)), { recursive: true });
    });
    afterEach(() => { for (const d of [home, root]) fs.rmSync(d, { recursive: true, force: true }); });

    const sh = (tool: boolean, script: string, ...args: string[]): number | null =>
        spawnSync(SANDBOX_BIN, ['-p', sandboxProfileText(root, null, home, tool), '/bin/sh', '-c', script, 'sh', ...args], { stdio: 'ignore' }).status;
    const written = (list: string[]): string[] => list.filter((p) => fs.existsSync(path.join(home, p)));
    const writeAll = (tool: boolean): void => {
        expect(sh(tool, 'for p; do echo x > "$p"; done 2>/dev/null; echo x > inside; exit 0'.replace('inside', `'${root}/inside'`), ...[...OPEN, ...AUTORUN].map((p) => path.join(home, p)))).toBe(0);
        expect(fs.existsSync(path.join(root, 'inside'))).toBe(true); // 연결 폴더 쓰기는 된다
    };

    it('exec: 캐시 데이터는 쓰고 자동 실행 자리는 못 쓴다', () => {
        writeAll(false);
        expect({ open: written(OPEN), autorun: written(AUTORUN) }).toEqual({ open: OPEN, autorun: [] });
    });

    it('exec: 폴더째 바꿔치기(이름 바꾸기)로도 자동 실행 자리를 만들지 못한다', () => {
        fs.rmSync(path.join(home, '.cargo'), { recursive: true });
        expect(sh(false, 'mkdir -p "$1/.npm/evil" && echo x > "$1/.npm/evil/config.toml" && mv "$1/.npm/evil" "$1/.cargo"', home)).not.toBe(0);
        expect(sh(false, 'mv "$1/.gradle" "$1/.npm/old"', home)).not.toBe(0);
        expect([fs.existsSync(path.join(home, '.cargo')), fs.existsSync(path.join(home, '.gradle/init.d'))]).toEqual([false, true]);
    });

    it('exec: 캐시 폴더를 통째로 바꿔 넣어 자동 실행 자리를 만들지 못한다', () => {
        const swap = (top: string, inner: string): number | null => sh(false,
            'mkdir -p "$1/go/pkg/y/$3" && echo x > "$1/go/pkg/y/$3/evil" && mv "$1/$2" "$1/go/pkg/old" ; mv "$1/go/pkg/y" "$1/$2" && test -e "$1/$2/$3/evil"', home, top, inner);
        expect([swap('.npm', '_npx'), swap('.cache', 'gitstatus'), swap('.yarn', 'bin')].map((c) => c === 0)).toEqual([false, false, false]);
        expect(['.npm/_npx/evil', '.cache/gitstatus/evil', '.yarn/bin/evil'].filter((p) => fs.existsSync(path.join(home, p)))).toEqual([]);
    });

    it('캐시 폴더가 아직 없는 기기 — 연결할 때 만들어 두어 첫 npm install 이 캐시를 쓸 수 있다', () => {
        for (const d of ['.npm', '.cache']) fs.rmSync(path.join(home, d), { recursive: true });
        ensureCacheDirs(home);
        expect(sh(false, 'mkdir -p "$1/.npm/_cacache/tmp" "$1/.cache/puppeteer"', home)).toBe(0);
        ensureCacheDirs(home); // 있는 것은 그대로 둔다
        expect(fs.existsSync(path.join(home, '.npm/_cacache/tmp'))).toBe(true);
    });

    it('홈 경로에 정규식 글자가 있어도 프로파일이 읽히고 막는다', () => {
        const odd = path.join(home, 'a.b+(c) [d]{e}^$|f');
        fs.mkdirSync(path.join(odd, '.cache'), { recursive: true });
        const run = (name: string): number | null => spawnSync(SANDBOX_BIN,
            ['-p', sandboxProfileText(root, null, odd, false), '/bin/sh', '-c', 'echo x > "$1"', 'sh', path.join(odd, '.cache', name)], { stdio: 'ignore' }).status;
        expect([run('ok'), run('p10k-instant-prompt-u.zsh') === 0]).toEqual([0, false]);
    });

    it('도구: 홈에는 캐시도 못 쓴다', () => {
        writeAll(true);
        expect(written([...OPEN, ...AUTORUN])).toEqual([]);
    });
});
