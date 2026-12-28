/**
 * 자격증명 자리가 링크이고 그것이 가리키는 폴더 쪽을 연결했을 때 — 파일 kind 도 샌드박스와 같은 자리를 닫는다. 홈은 임시 폴더다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let mockHome = '';
jest.mock('os', () => {
    const actual = jest.requireActual<typeof import('os')>('os');
    return { ...actual, homedir: (): string => mockHome || actual.homedir() };
});

import { Closed } from '../closed';
import { BridgeCore } from '../core';
import { inside, within } from '../sandbox';
import { APP_SUBPATHS, LINUX_SANDBOX_RECORD, OWN_DIR, SECRET_LINK_LOOK_MAX, SECRET_LINK_SCAN_MAX } from '../constants';
import type { BridgeMsg, BridgeResult } from '../types';

const BODY = 'marked body\n';
const CLOSED = ['ssh/plain', 'config/gcloud/plain', 'one.txt', 'own/new.json', 'own/sessions/a.json'];
const OPEN = ['open.txt', 'config/other', 'own/bin/tool'];

const describeLinks = process.platform === 'win32' ? describe.skip : describe;

describe('경로의 비교', () => {
    it.each([
        ['C:\\u\\me', 'C:\\u\\me', true],
        ['C:\\u\\me\\.ssh', 'C:\\u\\me', true],
        ['C:\\u\\me/.ssh', 'C:\\u/me\\', true],
        ['C:\\u\\me', 'C:\\', true],
        ['C:\\', 'C:\\', true],
        ['.openmake/keys', '.openmake', true],
        ['\\\\srv\\share\\x', '\\\\srv\\share\\', true],
        ['C:\\u\\me2', 'C:\\u\\me', false],
        ['C:\\u', 'C:\\u\\me', false],
        ['D:\\u\\me', 'C:\\', false],
        ['C:\\dev\\null', '/dev', false],
        ['C:\\U\\me', 'C:\\u', false],
    ])('Windows: %s 가 %s 안인가', (p, dir, want) => {
        expect(within(p, dir, path.win32)).toBe(want);
    });
    it.each([
        ['/u/me', '/u/me', true],
        ['/u/me/.ssh', '/u//me/', true],
        ['/u', '/', true],
        ['/u/me2', '/u/me', false],
        ['/u', '/u/me', false],
        ['/u/me\\x', '/u/me', false],
    ])('macOS·Linux: %s 가 %s 안인가', (p, dir, want) => {
        expect(within(p, dir, path.posix)).toBe(want);
    });
    it('구분자로 끝나는 자리도 그 안을 닫는다', () => {
        expect(inside('/keys/a', '/', '/') && inside('/', '/', '/')).toBe(true);
        expect(inside('/keys2', '/keys', '/')).toBe(false);
        const c = Closed.of('C:\\u\\me', 'C:\\u\\me\\w', { secrets: ['D:\\', 'C:\\'] }, path.win32);
        expect([c.has('D:\\keys\\a'), c.has('D:\\'), c.isUnder('D:\\')]).toEqual([true, true, true]);
        // 홈을 품은 것은 버린다.
        expect([c.has('C:\\u\\me\\w'), c.has('C:\\other')]).toEqual([false, false]);
    });
});

describeLinks('닫힌 자리', () => {
    let root: string;
    const at = (p: string): string => path.join(root, p);
    const put = (p: string): void => {
        fs.mkdirSync(path.dirname(at(p)), { recursive: true });
        fs.writeFileSync(at(p), BODY);
    };
    const connect = (dir: string): BridgeCore => {
        const core = new BridgeCore({ folder: at(dir), confirm: async () => 'no', sandboxProfileDir: root });
        core.prepare();
        return core;
    };
    const send = (core: BridgeCore, m: Record<string, unknown>): Promise<BridgeResult> => new Promise((resolve) => {
        core.handleExec({ type: 'exec', id: 'x', ...m } as unknown as BridgeMsg, resolve).catch((e: unknown) => resolve({ ok: false, error: String(e) }));
    });

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'omk-closed-'));
        mockHome = root;
    });
    afterEach(() => { mockHome = ''; fs.rmSync(root, { recursive: true, force: true }); });

    /** 홈의 `.ssh`·`.config`·`.openmake` 와 `.aws` 안의 파일 하나가 연결한 폴더 `w` 안을 가리킨다. */
    const linkedHome = (): void => {
        for (const p of [...CLOSED, ...OPEN]) put(`w/${p}`);
        fs.mkdirSync(at('.aws'));
        for (const [to, from] of [['w/ssh', '.ssh'], ['w/config', '.config'], ['w/own', '.openmake'], ['w/one.txt', '.aws/one']]) fs.symlinkSync(at(to), at(from));
        fs.symlinkSync('ssh', at('w/around')); // 연결한 폴더 안의 링크로 돌아가도 같다
    };
    const same = (p: string): boolean => fs.readFileSync(at(`w/${p}`), 'utf8') === BODY;

    it('링크가 가리키는 곳의 파일은 어느 kind 로도 다루지 않는다', async () => {
        linkedHome();
        const core = connect('w');
        for (const p of [...CLOSED, 'around/plain']) {
            for (const m of [
                { kind: 'read', path: p }, { kind: 'write', path: p, contentB64: 'eA==' }, { kind: 'delete', path: p }, { kind: 'lsp_diagnostics', paths: [p] },
            ]) expect({ ...m, ok: (await send(core, m)).ok, same: same(p) }).toEqual({ ...m, ok: false, same: true });
            const found = await send(core, { kind: 'code_nav', op: 'grep', pattern: 'marked', path: p });
            expect(JSON.stringify(found)).not.toContain('marked body');
        }
        expect((await send(core, { kind: 'write', path: 'ssh/new', contentB64: 'eA==' })).ok).toBe(false);
        expect(fs.existsSync(at('w/ssh/new'))).toBe(false);
        for (const p of OPEN) expect(await send(core, { kind: 'read', path: p })).toMatchObject({ ok: true, content: BODY });
        expect((await send(core, { kind: 'write', path: 'open.txt', contentB64: 'eA==' })).ok).toBe(true);
    });

    it('목록·검색에서 빼고, 닫힌 자리가 든 폴더는 통째로 지우지 않는다', async () => {
        linkedHome();
        const core = connect('w');
        for (const m of [
            { kind: 'list', path: 'ssh' }, { kind: 'folders', path: 'ssh' }, { kind: 'test_runner', path: 'ssh' }, { kind: 'listAll', folder: 'ssh' }, { kind: 'delete', path: 'config' },
        ]) expect({ ...m, ok: (await send(core, m)).ok }).toEqual({ ...m, ok: false });
        expect(CLOSED.every(same)).toBe(true);
        const top = await send(core, { kind: 'list' });
        expect([...(top.entries ?? [])].sort()).toEqual(['around', 'config/', 'open.txt']);
        expect(top.skipped).toBe(3);
        expect([...((await send(core, { kind: 'listAll' })).entries ?? [])].sort()).toEqual(['config/other', 'open.txt']);
        expect((await send(core, { kind: 'folders' })).entries).toEqual(['config']);
        const nav = await send(core, { kind: 'code_nav', op: 'files' });
        expect((nav as { codeNav?: { files?: { path: string }[] } }).codeNav?.files?.map((f) => f.path)).toEqual(['config/other', 'open.txt']);
        // 링크를 지우는 것은 링크만 지운다.
        expect((await send(core, { kind: 'delete', path: 'around' })).ok).toBe(true);
        expect(same('ssh/plain')).toBe(true);
    });

    it('링크가 없어도 연결한 홈의 자격증명 자리는 닫는다', async () => {
        for (const p of ['.ssh/plain', '.aws/plain', '.openmake/new.json', 'work/ok']) put(p);
        const core = connect('.');
        for (const p of ['.ssh/plain', '.aws/plain', '.openmake/new.json']) expect((await send(core, { kind: 'read', path: p })).ok).toBe(false);
        expect((await send(core, { kind: 'read', path: 'work/ok' })).ok).toBe(true);
        const nav = JSON.stringify(await send(core, { kind: 'code_nav', op: 'grep', pattern: 'marked' }));
        expect(nav).toContain('work/ok');
        expect(nav).not.toMatch(/\.ssh|\.aws/);
    });

    const errorOf = async (core: BridgeCore, m: Record<string, unknown>): Promise<string> => (await send(core, m)).error ?? '';

    (process.platform === 'darwin' ? it : it.skip)('지우기는 디스크의 실제 표기로 판정한다', async () => {
        for (const p of ['.ssh/plain', '.config/gh/plain', '한글/ssh/plain', 'work/ok']) put(p);
        fs.symlinkSync(at('한글/ssh'), at('.aws'));
        const core = connect('.');
        const apart = '한글'.normalize('NFD');
        for (const p of ['.SSH', '.\u017fsh', '.s\u017fh/plain', '.con\ufb01g', '.con\ufb01g/gh', apart, `${apart}/ssh`, `${apart}/s\u017fh/plain`]) {
            expect([p, await errorOf(core, { kind: 'delete', path: p })]).toEqual([p, expect.stringContaining('자격증명')]);
        }
        // 아직 없는 이름도 같다.
        for (const p of ['.\u212aube/config', '.gnupg/new', '.con\ufb01g/gcloud/x']) {
            expect([p, await errorOf(core, { kind: 'write', path: p, contentB64: 'eA==' })]).toEqual([p, expect.stringContaining('자격증명')]);
        }
        expect((await send(core, { kind: 'delete', path: 'WORK' })).ok).toBe(true);
        expect(['.ssh/plain', '.config/gh/plain', '한글/ssh/plain', 'work'].map((p) => fs.existsSync(at(p)))).toEqual([true, true, true, false]);
    });

    it('가리키는 곳이 아직 없는 링크도 그 자리를 닫는다', async () => {
        put('w/open.txt');
        fs.mkdirSync(at('.kube'));
        for (const [to, from] of [['w/dots/aws', '.aws'], ['w/cfg', '.config'], ['../w/dots/kube.yml', '.kube/config']]) fs.symlinkSync(to, at(from));
        const core = connect('w');
        const write = async (p: string): Promise<boolean> => (await send(core, { kind: 'write', path: p, contentB64: 'eA==' })).ok;
        for (const p of ['dots/aws/credentials', 'dots/kube.yml', 'cfg/gcloud/x']) expect([p, await write(p)]).toEqual([p, false]);
        for (const p of ['dots/other', 'cfg/app/x']) expect([p, await write(p)]).toEqual([p, true]);
    });

    it.each(APP_SUBPATHS)('앱의 지원 폴더는 다루지 않고, 안에 깊은 링크가 있어도 알리지 않는다 — %s', async (app) => {
        const up = path.dirname(app);
        for (const p of [`${app}/x`, `${app}/a/b/c/x`, `${up}/Other/x`, 'w/open.txt']) put(p);
        fs.symlinkSync(at('w/open.txt'), at(`${app}/a/b/c/key`));
        for (const [dir, inApp] of [['.', `${app}/`], [app, '']]) {
            const core = connect(dir);
            expect([dir, core.notice() ?? null]).toEqual([dir, null]);
            for (const m of [
                { kind: 'read', path: `${inApp}x` }, { kind: 'write', path: `${inApp}new`, contentB64: 'eA==' },
                { kind: 'delete', path: `${inApp}x` }, { kind: 'list', path: `${inApp}a` },
            ]) expect([dir, m, await errorOf(core, m)]).toEqual([dir, m, expect.stringContaining('자격증명')]);
        }
        const core = connect('.');
        expect(await errorOf(core, { kind: 'delete', path: up })).toContain('폴더째 지우지 않습니다');
        expect((await send(core, { kind: 'read', path: `${up}/Other/x` })).ok).toBe(true);
        expect([fs.readFileSync(at(`${app}/x`), 'utf8'), fs.existsSync(at(`${app}/new`))]).toEqual([BODY, false]);
    });

    it('거쳐 가는 링크와 그것이 든 폴더는 지우지 못하고, 옆의 것은 지운다', async () => {
        for (const p of ['w/kube/plain', 'w/hosts.yml', 'w/in/x']) put(p);
        fs.symlinkSync(at('w/kube'), at('w/in/way'));
        fs.symlinkSync(at('w/in/way'), at('.kube'));
        fs.mkdirSync(at('.config/gh'), { recursive: true });
        fs.symlinkSync(at('w/hosts.yml'), at('.config/gh/hosts.yml')); // 도구 전용 자격 폴더 안의 링크
        const core = connect('w');
        for (const p of ['in/way', 'in']) expect([p, await errorOf(core, { kind: 'delete', path: p })]).toEqual([p, expect.stringContaining('폴더째 지우지 않습니다')]);
        for (const p of ['in/way/plain', 'hosts.yml']) for (const kind of ['read', 'delete']) expect([p, kind, await errorOf(core, { kind, path: p })]).toEqual([p, kind, expect.stringContaining('자격증명')]);
        expect([same('kube/plain'), same('hosts.yml'), (await send(core, { kind: 'delete', path: 'in/x' })).ok]).toEqual([true, true, true]);
    });

    it('아직 없던 대상이 다른 표기로 생겨도 닫힌 자리다 — 풀어 쓴 한글과 악센트, 대소문자', () => {
        const closed = Closed.of('/h', '/h/repo', { secrets: ['/h/repo/\u00e9\uac00\u03c3'] }, path.posix);
        for (const name of ['\u00e9\uac00\u03c3', 'e\u0301\u1100\u1161\u03c3', '\u00c9\uac00\u03a3', 'E\u0301\uac00\u03c2']) expect([name, closed.has(`/h/repo/${name}/id`)]).toEqual([name, true]);
        for (const name of ['e\uac00\u03c3', '\u00e9\uac01\u03c3']) expect([name, closed.has(`/h/repo/${name}/id`)]).toEqual([name, false]);
    });

    it('도구 자격 폴더의 링크가 연결한 폴더의 위를 가리키면 알리고 다룬다 — 비밀 폴더의 링크면 다루지 않고, 홈을 품은 곳은 버린다', async () => {
        put('up/work/open.txt');
        for (const d of ['.terraform.d', '.aws']) fs.mkdirSync(at(d));
        const read = async (): Promise<[boolean, string | null]> => {
            const core = connect('up/work');
            return [(await send(core, { kind: 'read', path: 'open.txt' })).ok, core.notice()];
        };
        fs.symlinkSync(root, at('.aws/home'));
        fs.symlinkSync(path.dirname(root), at('.aws/above'));
        expect(await read()).toEqual([true, null]);
        fs.symlinkSync(at('up'), at('.terraform.d/mine'));
        expect(await read()).toEqual([true, expect.stringContaining('~/.terraform.d/mine 가 연결한 폴더나 그 위를 가리킵니다')]);
        fs.symlinkSync(at('up'), at('.aws/mine'));
        expect((await read())[0]).toBe(false);
    });

    describe('다 지키지 못하면 알린다', () => {
        const told = (set: () => void): string | null => {
            for (const p of ['.aws/a/b/c/x', 'w/open.txt', 'w/ssh/id']) put(p);
            fs.symlinkSync(at('w/ssh'), at('.ssh'));
            set();
            return connect('w').notice();
        };
        const link = (to: string, from: string): void => { fs.mkdirSync(path.dirname(at(from)), { recursive: true }); fs.symlinkSync(at(to), at(from)); };
        const many = (): void => { for (let i = 0; i < SECRET_LINK_SCAN_MAX; i++) put(`.aws/y${String(i).padStart(3, '0')}`); };

        it('파일이 많기만 하거나, 이미 닫힌 곳·홈을 가리키면 알리지 않는다', () => {
            expect(told(many)).toBeNull();
            fs.rmSync(at('.ssh'));
            expect(told(() => { link('w/ssh', '.aws/a/b/c/s'); link('.', '.aws/a/b/c/h'); })).toBeNull();
        });
        it.each([
            ['너무 깊은 링크', '.aws/a/b/c/key', false],
            ['상한 뒤의 링크', '.aws/zz', true],
            ['도구 전용 자격 폴더의 깊은 링크', '.config/gh/a/b/token', false],
        ])('%s', (_name, from, full) => {
            const why = told(() => { if (full) many(); link('w/open.txt', from); });
            expect(why).toContain(`~/${from} 가 가리키는 파일`);
        });
        it('다 보지 못하고 멈춰도 알린다', () => {
            const why = told(() => { put('.aws/big/0'); for (let i = 1; i <= SECRET_LINK_LOOK_MAX; i++) fs.closeSync(fs.openSync(at(`.aws/big/${i}`), 'w')); });
            expect(why).toContain('~/.aws/big 부터는');
        }, 60_000);
    });

    it('닫힌 자리를 정하지 못하면 파일도 다루지 않고, 준비가 되면 다시 다룬다', async () => {
        put('w/open.txt');
        fs.mkdirSync(at('lock/home'), { recursive: true });
        mockHome = at('lock/home');
        fs.chmodSync(at('lock'), 0o000);
        const locked = !fs.existsSync(at('lock/home')); // root 는 권한에 막히지 않는다
        try {
            const core = connect('w');
            for (const m of locked ? [
                { kind: 'read', path: 'open.txt' }, { kind: 'list' }, { kind: 'listAll' }, { kind: 'folders' }, { kind: 'code_nav', op: 'files' },
                { kind: 'write', path: 'open.txt', contentB64: 'eA==' }, { kind: 'delete', path: 'open.txt' },
            ] : []) expect([m.kind, await errorOf(core, m)]).toEqual([m.kind, expect.stringContaining('준비하지 못해')]);
            expect((await send(core, { kind: 'task_end', taskId: 't' })).ok).toBe(true);
            fs.chmodSync(at('lock'), 0o755);
            core.prepare();
            expect((await send(core, { kind: 'read', path: 'open.txt' })).content).toBe(BODY);
        } finally { fs.chmodSync(at('lock'), 0o755); }
    });

    it('거절하는 글은 폴더 자신을 점으로, 닫힌 자리가 든 폴더는 까닭을 달리 적는다', async () => {
        linkedHome();
        expect(await errorOf(connect('w/ssh'), { kind: 'list' })).toMatch(/다루지 않습니다: \.$/);
        expect(await errorOf(connect('w'), { kind: 'delete', path: 'config' })).toMatch(/폴더째 지우지 않습니다: config$/);
    });

    it('목록은 판정한 실제 경로를 읽는다', async () => {
        put('w/sub/a/x');
        fs.symlinkSync('sub', at('w/link'));
        const core = connect('w');
        const read = jest.spyOn(fs.promises, 'readdir');
        try {
            for (const kind of ['list', 'folders']) expect((await send(core, { kind, path: 'link' })).ok).toBe(true);
            const seen = new Set(read.mock.calls.map((c) => String(c[0])));
            expect([seen.has(at('w/sub')), seen.has(at('w/link'))]).toEqual([true, false]);
        } finally { read.mockRestore(); }
    });

    it('업로드·다운로드·화면 저장도 같은 자리를 닫는다', async () => {
        linkedHome();
        put('staging/guid');
        const core = connect('w');
        type Options = { saveFile(n: string, d: Uint8Array): Promise<void>; placeDownload(n: string, s: string): Promise<string>; resolveUploadFiles(f: unknown, h: string, s: () => Promise<string>): Promise<string[]> };
        const seen: Record<string, string> = {};
        const attempt = async (id: string, f: () => Promise<unknown>): Promise<void> => { seen[id] = await f().then(() => 'ok', (e: Error) => e.message); };
        const run = async (_m: unknown, o: Options): Promise<{ ok: boolean }> => {
            await attempt('up', () => o.resolveUploadFiles(['ssh/plain'], 'files.example.com', async () => at('staging')));
            await attempt('save', () => o.saveFile('ssh/plain', Buffer.from('y')));
            await attempt('down', () => { put('staging/guid'); return o.placeDownload('new', at('staging/guid')); });
            return { ok: true };
        };
        (core as unknown as { browser: { run: typeof run } }).browser = { run };
        for (const folder of ['ssh', 'around']) {
            await send(core, { kind: 'browser', folder, actions: [] });
            expect([folder, seen.down]).toEqual([folder, expect.stringContaining('자격증명')]);
        }
        await send(core, { kind: 'browser', actions: [] });
        expect(seen).toEqual({ up: expect.stringContaining('자격증명'), save: expect.stringContaining('자격증명'), down: 'ok' });
        expect(same('ssh/plain') && !fs.existsSync(at('w/ssh/new'))).toBe(true);
        // 이름이 닫힌 자리인 다운로드 — 홈을 연결했을 때.
        const home = connect('.');
        (home as unknown as { browser: { run: unknown } }).browser = { run: async (_m: unknown, o: Options) => { await attempt('named', () => { put('staging/guid'); return o.placeDownload('.npmrc', at('staging/guid')); }); return { ok: true }; } };
        await send(home, { kind: 'browser', actions: [] });
        expect(seen.named).toContain('자격증명');
        expect(fs.existsSync(at('.npmrc'))).toBe(false);
    });

    it('설치 폴더 안을 연결하면 그 폴더는 다룬다', async () => {
        put('.openmake/app/a.txt');
        expect((await send(connect('.openmake/app'), { kind: 'read', path: 'a.txt' })).ok).toBe(true);
    });

    describe('기록(linux-sandbox.json)도 닫는 자리로 본다', () => {
        const writeRecord = (text: string): void => {
            fs.mkdirSync(at(OWN_DIR), { recursive: true });
            fs.writeFileSync(at(path.join(OWN_DIR, LINUX_SANDBOX_RECORD)), text);
        };

        it('기록에 적힌, 전에 비밀이 가리키던 폴더는 읽기·지우기로 다루지 않는다', async () => {
            put('w/code/x');
            put('w/kept/secret.txt');
            writeRecord(JSON.stringify({ places: { '.kube': [at('w/kept')] }, worked: {} }));
            const core = connect('w');
            expect((await send(core, { kind: 'read', path: 'code/x' })).ok).toBe(true);
            expect((await send(core, { kind: 'read', path: 'kept/secret.txt' })).ok).toBe(false);
            for (const p of ['kept', 'kept/secret.txt']) expect((await send(core, { kind: 'delete', path: p })).ok).toBe(false);
            expect(fs.existsSync(at('w/kept/secret.txt'))).toBe(true);
        });

        it('문서처럼 비밀이 아닌 폴더가 가리키던 곳은 기록에 있어도 다룬다', async () => {
            for (const p of ['disk/docs/app/x', 'disk/docs/app/keys/k', 'disk/docs/app/one']) put(p);
            fs.symlinkSync(at('disk/docs'), at('Documents'));
            writeRecord(JSON.stringify({ places: { Documents: [at('disk/docs')], Desktop: [at('disk/docs/app')], '.ssh': [at('disk/docs/app/keys')], links: [at('disk/docs/app/one')] }, worked: {} }));
            const core = connect('disk/docs/app');
            expect(await send(core, { kind: 'read', path: 'x' })).toMatchObject({ ok: true, content: BODY });
            expect((await send(core, { kind: 'write', path: 'y', contentB64: '' })).ok).toBe(true);
            for (const p of ['keys/k', 'one']) expect((await send(core, { kind: 'read', path: p })).ok).toBe(false);
        });

        it('도구 자격 폴더의 링크가 가리키던 곳은 연결한 폴더를 품으면 보지 않는다 — 다른 폴더를 연결하면 닫는다', async () => {
            for (const p of ['w/code/x', 'w/kept/x', 'other/x']) put(p);
            writeRecord(JSON.stringify({ places: { toolLinks: [at('w'), at('w/kept')] }, worked: {} }));
            const read = async (folder: string, p: string): Promise<boolean> => (await send(connect(folder), { kind: 'read', path: p })).ok === true;
            expect([await read('w', 'code/x'), await read('w', 'kept/x'), await read('w/code', 'x')]).toEqual([true, false, true]);
            expect(await read('', 'w/code/x')).toBe(false);
            expect(JSON.parse(fs.readFileSync(at(path.join(OWN_DIR, LINUX_SANDBOX_RECORD)), 'utf8')).places.toolLinks).toEqual([at('w'), at('w/kept')]); // 지우지는 않는다
            // 비밀 폴더의 것은 품어도 닫는다.
            writeRecord(JSON.stringify({ places: { links: [at('w')] }, worked: {} }));
            expect(await read('w', 'code/x')).toBe(false);
        });

        it('기록을 읽지 못하면 파일을 다루지 않고 푸는 방법을 알린다', async () => {
            put('w/code/x');
            writeRecord('{ 깨진 JSON');
            const core = connect('w');
            const r = await send(core, { kind: 'read', path: 'code/x' });
            expect(r.ok).toBe(false);
            expect(String(r.error)).toMatch(/linux-sandbox\.json[\s\S]*지우세요[\s\S]*다시 연결/);
        });

        it('기록이 없으면 전과 같다', async () => {
            put('w/code/x');
            const core = connect('w');
            expect((await send(core, { kind: 'read', path: 'code/x' })).ok).toBe(true);
        });
    });
});
