/**
 * 샌드박스 프로파일이 홈·임시 폴더에서 여는 쓰기 — 2026-12-23 보안 점검 B-2, 2026-12-24 F-2 와 그 남은 틈.
 *
 * 결함: 허용한 명령이 쓰는 캐시를 사용자와 함께 썼다. 처음엔 폴더째, 다음엔 "실행되는 자리"를 골라 막는 목록으로 — 목록에 없는 도구의 자리(cargo 의
 * 풀린 소스, gradle 배포판, node 컴파일 캐시 등)에 심은 것을 사용자의 다음 빌드가 샌드박스 **밖에서** 실행했다. 이제 연결 폴더마다 전용 캐시만 연다.
 * 커널 사례의 "홈"은 실제 홈 아래 임시 폴더다 — 프로파일이 늘 여는 임시 경로 밖이어야 거부가 성립한다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { EXEC_CACHE_SUBPATH, SANDBOX_BIN, SANDBOX_ENABLED } from '../constants';
import { execCacheBase, execCacheDir, execCacheEnv, pruneExecCaches, readyExecCache } from '../exec-cache';
import { sandboxProfileText } from '../sandbox';

/** 사용자가 샌드박스 밖에서 쓰는 도구의 캐시 — 전에는 허용한 명령에 열려 있었다. 대부분 안에 든 코드가 그대로 실행된다. */
const SHARED = [
    '.npm/_cacache/x', '.cache/pip/x', 'Library/Caches/Yarn/x', '.cargo/registry/src/i/serde-1/build.rs', '.cargo/registry/cache/x', '.cargo/git/checkouts/x/build.rs',
    '.gradle/caches/jars-9/x.jar', '.gradle/wrapper/dists/gradle-9/bin/gradle', '.gradle/native/x.dylib', '.gradle/daemon/x', '.gradle/.tmp/x',
    '.m2/repository/org/x/plugin.jar', '.yarn/berry/x', '.pnpm-store/x', 'go/pkg/mod/x', 'Library/Caches/go-build/x', '.cache/uv/archive-v0/x/bin/x',
    'Library/Caches/ms-playwright/chromium/chrome', '.cache/some-new-tool/bin/run',
];
/** 셸·빌드 도구가 스스로 읽어 실행하는 자리. */
const AUTORUN = [
    '.cargo/env', '.cargo/bin/cargo', '.cargo/config', '.cargo/config.toml', '.cargo/credentials.toml', '.gradle/init.d/x.gradle', '.gradle/init.gradle',
    '.gradle/gradle.properties', '.m2/settings.xml', '.m2/toolchains.xml', '.m2/extensions.xml', '.npmrc', '.zshrc', '.zshenv', '.bash_profile', '.gitconfig',
    '.config/git/config', 'go/bin/x', 'Library/LaunchAgents/x.plist',
    '.npm/_npx/h/node_modules/.bin/x', '.cache/p10k-instant-prompt-u.zsh', '.cache/p10k-dump-u.zsh', '.cache/gitstatus/gitstatusd', '.cache/pre-commit/repo/x',
    '.cache/node/corepack/v1/yarn/1/yarn.js', '.yarn/bin/yarn', '.yarn/releases/yarn.cjs', '.yarn/plugins/x.cjs', 'Library/Caches/com.example.app.ShipIt/update/x',
];

describe('전용 캐시의 자리와 환경변수', () => {
    it('연결 폴더마다 다른 폴더이고, 자리는 홈 아래로 고정된다(환경변수는 절대경로만)', () => {
        const base = execCacheBase('/H', '');
        expect(base).toBe(`/H/${EXEC_CACHE_SUBPATH}`);
        expect([execCacheBase('/H', '/d/cache'), execCacheBase('/H', 'rel')]).toEqual(['/d/cache', base]);
        const [a, b] = [execCacheDir(base, '/work/a'), execCacheDir(base, '/work/b')];
        expect(a).toMatch(/^\/H\/\.openmake\/exec-cache\/[0-9a-f]{16}$/);
        expect(a).not.toBe(b);
    });
    it('도구 캐시·임시 폴더 변수는 모두 전용 캐시 안을 가리킨다', () => {
        const env = execCacheEnv('/C/k');
        expect(Object.entries(env).filter(([, v]) => !v.includes('/C/k/') || v.includes('{'))).toEqual([]);
        expect(env).toMatchObject({ TMPDIR: '/C/k/tmp/', npm_config_cache: '/C/k/npm', CARGO_HOME: '/C/k/cargo', MAVEN_OPTS: '-Dmaven.repo.local=/C/k/m2' });
    });
});

describe('프로파일 문자열 — 여는 쓰기', () => {
    const writes = (tool: boolean): string[] => sandboxProfileText('/work/repo', null, '/H', tool, [], {}, '/H/c/k').split('\n').filter((l) => l.startsWith('(allow file-write*'));
    it('exec 는 연결 폴더·임시 이름·전용 캐시만, 도구는 전용 캐시도 열지 않는다', () => {
        const [root, tmp, cache, ...rest] = writes(false);
        expect([root, cache, rest]).toEqual(['(allow file-write* (subpath "/work/repo"))', '(allow file-write* (subpath "/H/c/k"))', []]);
        expect(tmp).toMatch(/^\(allow file-write\* \(subpath "\/private\/tmp"\) \(subpath "\/dev"\) \(regex "\^\/private\/var\/folders\//);
        expect(writes(true)).toEqual([root, tmp]);
    });
});

(SANDBOX_ENABLED ? describe : describe.skip)('커널(sandbox-exec) — 가짜 홈에 실제로 써 본다', () => {
    let home = '';
    let root = '';
    let cache = '';
    beforeEach(async () => {
        home = fs.mkdtempSync(path.join(fs.realpathSync(os.userInfo().homedir), '.omk-home-writes-'));
        root = path.join(home, 'work/repo');
        fs.mkdirSync(root, { recursive: true });
        for (const p of [...SHARED, ...AUTORUN]) fs.mkdirSync(path.dirname(path.join(home, p)), { recursive: true });
        cache = execCacheDir(path.join(home, EXEC_CACHE_SUBPATH), root);
        fs.mkdirSync(path.dirname(cache), { recursive: true });
        await readyExecCache(home, cache);
    });
    afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

    const sh = (tool: boolean, script: string, ...args: string[]): ReturnType<typeof spawnSync> =>
        spawnSync(SANDBOX_BIN, ['-p', sandboxProfileText(root, null, home, tool, [], {}, cache), '/bin/sh', '-c', script, 'sh', ...args],
            { encoding: 'utf8', cwd: root, env: { PATH: '/usr/bin:/bin', HOME: home, ...execCacheEnv(cache) } });
    const WRITE_ALL = 'for p; do echo x > "$p"; done 2>/dev/null; exit 0';

    it.each([['exec', false], ['도구', true]] as const)('%s: 사용자와 함께 쓰는 캐시에도, 자동 실행 자리에도 쓰지 못한다', (_n, tool) => {
        sh(tool, WRITE_ALL, path.join(root, 'inside'), ...[...SHARED, ...AUTORUN].map((p) => path.join(home, p)));
        expect(fs.existsSync(path.join(root, 'inside'))).toBe(true); // 연결 폴더 쓰기는 된다
        expect([...SHARED, ...AUTORUN].filter((p) => fs.existsSync(path.join(home, p)))).toEqual([]);
    });

    it('exec: 자기 전용 캐시에는 쓰고, 다른 연결 폴더의 캐시에는 못 쓴다. 도구는 전용 캐시에도 못 쓴다', () => {
        const other = execCacheDir(path.dirname(cache), '/other');
        fs.mkdirSync(other);
        sh(false, WRITE_ALL, path.join(cache, 'mine'), path.join(other, 'x'), path.join(path.dirname(cache), 'x'));
        sh(true, WRITE_ALL, path.join(cache, 'tool'));
        expect([fs.readdirSync(other), fs.existsSync(path.join(cache, 'mine')), fs.existsSync(path.join(cache, 'tool')), fs.readdirSync(path.dirname(cache)).length]).toEqual([[], true, false, 2]);
    });

    it.each([['exec', false], ['도구', true]] as const)('%s: 연결 폴더·전용 캐시 자신은 옮기거나 지우지 못한다 — 안에서 만들고 옮기고 지우는 것은 된다', (_n, tool) => {
        for (const d of tool ? [root] : [root, cache]) expect(sh(tool, 'mv "$1" "$1.moved" || mv "$1" /private/tmp/ || rmdir "$1"', d).status).not.toBe(0);
        expect(fs.lstatSync(root).isDirectory()).toBe(true);
        expect(sh(tool, 'mkdir -p a/b && echo x > a/b/f && mv a c && rm -r c && touch .').status).toBe(0);
    });

    it('임시 폴더: mktemp·TMPDIR 은 되고, 사용자의 도구가 읽어 실행하는 자리는 못 쓴다', () => {
        const T = fs.realpathSync(os.tmpdir());
        const r = sh(false, 'f=$(mktemp) && d=$(mktemp -d -t tmp.XXXXXX) && echo x > "$f" && echo x > "$d/x" && rm -r "$f" "$d" && echo x > "${TMPDIR}y" && echo ok');
        expect(r.stdout).toBe('ok\n');
        const spots = [`node-compile-cache/omk-${process.pid}`, `omk-xcrun_db-${process.pid}`, `../C/omk-${process.pid}`].map((p) => path.join(T, p));
        for (const tool of [false, true]) sh(tool, 'for p; do mkdir -p "$(dirname "$p")"; echo x > "$p"; done 2>/dev/null; exit 0', ...spots);
        const made = spots.filter((p) => fs.existsSync(p));
        for (const p of made) fs.rmSync(p);
        expect(made).toEqual([]);
    });
});

(process.platform === 'win32' ? describe.skip : describe)('전용 캐시 준비·청소 — 샌드박스 밖의 코어가 그 안을 만진다', () => {
    let tmp = '';
    let home = '';
    let dir = '';
    beforeEach(() => {
        tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-exec-cache-test-')));
        home = path.join(tmp, 'home');
        dir = execCacheDir(path.join(tmp, 'base'), '/work/a');
        for (const d of ['home/.cargo', 'home/.gradle/init.d', 'base', 'out']) fs.mkdirSync(path.join(tmp, d), { recursive: true });
        fs.writeFileSync(path.join(home, '.cargo/config.toml'), '[net]\n');
        fs.writeFileSync(path.join(tmp, 'out/keep'), '');
    });
    afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const old = (p: string): void => fs.lutimesSync(p, new Date(0), new Date(0));

    it('사용자 설정은 링크로 이어 두고(있는 것만), 두 번 불러도 같다', async () => {
        await readyExecCache(home, dir);
        await readyExecCache(home, dir);
        expect(fs.readFileSync(path.join(dir, 'cargo/config.toml'), 'utf8')).toBe('[net]\n');
        expect([fs.readdirSync(path.join(dir, 'cargo')), fs.readlinkSync(path.join(dir, 'gradle/init.d')), fs.existsSync(path.join(dir, 'tmp'))])
            .toEqual([['config.toml'], path.join(home, '.gradle/init.d'), true]);
    });
    it('안에 심어 둔 심링크 너머에는 만들지도 지우지도 않는다', async () => {
        await readyExecCache(home, dir);
        for (const d of ['cargo', 'tmp']) { fs.rmSync(path.join(dir, d), { recursive: true }); fs.symlinkSync(path.join(tmp, 'out'), path.join(dir, d)); }
        old(path.join(tmp, 'out/keep'));
        await readyExecCache(home, dir).catch(() => undefined);
        await pruneExecCaches(dir).catch(() => undefined);
        expect(fs.readdirSync(path.join(tmp, 'out'))).toEqual(['keep']);
    });
    it('오래 쓰지 않은 다른 폴더의 캐시와 오래된 임시 파일만 지운다 — 읽기 전용 폴더(Go 모듈)도', async () => {
        await readyExecCache(home, dir);
        const [stale, recent] = ['/work/b', '/work/c'].map((r) => execCacheDir(path.dirname(dir), r));
        fs.mkdirSync(path.join(stale, 'go-mod/m'), { recursive: true });
        fs.writeFileSync(path.join(stale, 'go-mod/m/x.go'), '');
        fs.chmodSync(path.join(stale, 'go-mod/m'), 0o500);
        fs.mkdirSync(recent);
        fs.mkdirSync(path.join(path.dirname(dir), 'not-a-key'));
        for (const p of [stale, path.join(path.dirname(dir), 'not-a-key'), dir]) old(p);
        for (const n of ['old', 'new']) fs.writeFileSync(path.join(dir, 'tmp', n), '');
        old(path.join(dir, 'tmp/old'));
        await pruneExecCaches(dir);
        expect(fs.readdirSync(path.dirname(dir)).sort()).toEqual([path.basename(dir), path.basename(recent), 'not-a-key'].sort());
        expect(fs.readdirSync(path.join(dir, 'tmp'))).toEqual(['new']);
    });
});
