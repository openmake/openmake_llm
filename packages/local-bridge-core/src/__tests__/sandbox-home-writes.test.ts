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
import { sandboxProfileText } from '../sandbox';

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
];

const within = (p: string, d: string): boolean => p === d || p.startsWith(`${d}/`);

describe('프로파일 문자열 — 홈에서 여는 쓰기', () => {
    /** 프로파일의 쓰기 허용 subpath 중 홈 아래 것(홈 기준 상대경로). */
    const opened = (tool: boolean): string[] => sandboxProfileText('/work/repo', null, '/H', tool).split('\n')
        .filter((l) => l.startsWith('(allow file-write*')).flatMap((l) => [...l.matchAll(/\((?:subpath|literal) "\/H\/([^"]*)"\)/g)].map((m) => m[1]));

    it('exec 는 캐시의 데이터 자리만 연다', () => {
        expect(opened(false)).toEqual([
            '.npm', '.cache', 'Library/Caches', '.cargo/registry', '.cargo/git', '.gradle/caches', '.gradle/wrapper', '.gradle/native', '.gradle/daemon',
            '.gradle/.tmp', '.m2/repository', '.yarn', '.pnpm-store', 'go/pkg',
        ]);
        expect(opened(false)).toEqual(EXEC_CACHE_WRITE_SUBPATHS);
        expect(AUTORUN.filter((p) => opened(false).some((d) => within(p, d)))).toEqual([]);
        expect(OPEN.filter((p) => !opened(false).some((d) => within(p, d)))).toEqual([]);
    });
    it('도구는 홈에 쓰기를 하나도 열지 않는다', () => expect(opened(true)).toEqual([]));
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

    it('도구: 홈에는 캐시도 못 쓴다', () => {
        writeAll(true);
        expect(written([...OPEN, ...AUTORUN])).toEqual([]);
    });
});
