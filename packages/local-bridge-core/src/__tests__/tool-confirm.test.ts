/**
 * 샌드박스가 꺼진 기기의 도구 자식 확인 — 2026-12-23 보안 점검 B-1.
 *
 * 결함: Linux·Windows(와 OMK_BRIDGE_SANDBOX=0 인 macOS)에서 서버가 `write` 로 `node_modules/.bin/tsc` 를 바꾼 뒤 `lsp_diagnostics` 를
 * 보내면 확인 없이 그 파일이 사용자 권한으로 돌았다. 이제 exec 와 같은 확인을 거친다. 코어는 `OMK_BRIDGE_SANDBOX=0` 으로 다시 불러
 * macOS·Linux 어디서나 샌드박스 꺼짐을 시험한다(SANDBOX_ENABLED 는 모듈을 읽을 때 정해진다).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SANDBOX_ENABLED } from '../constants';
import { BridgeCore } from '../core';
import { toolConfirmText } from '../tool-gate';
import type { BridgeCoreOptions, BridgeMsg, BridgeResult } from '../types';

const posix = process.platform === 'win32' ? describe.skip : describe;
const sandboxed = SANDBOX_ENABLED ? describe : describe.skip;

let base = '';
let bin = '';
let saved: Record<string, string | undefined> = {};
const ENV = ['OMK_BRIDGE_SANDBOX', 'OMK_BRIDGE_AUTO_APPROVE', 'PATH', 'SHELL', 'HOME'] as const;

beforeEach(() => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-tool-confirm-')));
    [base, bin] = [path.join(tmp, 'root'), path.join(tmp, 'bin')];
    for (const d of [base, bin, path.join(tmp, 'home')]) fs.mkdirSync(d);
    saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    delete process.env.OMK_BRIDGE_AUTO_APPROVE;
    // 가짜 python3 — 불린 인자를 남긴다. 로그인 셸은 없는 파일로 둬 PATH 앞의 가짜를 찾게 한다.
    fs.writeFileSync(path.join(bin, 'python3'), `#!/bin/sh\necho "$*" >> '${tmp}/python3.ran'\nexit 0\n`, { mode: 0o755 });
    Object.assign(process.env, { PATH: `${bin}:/usr/bin:/bin`, SHELL: path.join(tmp, 'no-such-shell'), HOME: path.join(tmp, 'home') });
});
afterEach(() => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(path.dirname(base), { recursive: true, force: true });
});

const ran = (name: string): boolean => fs.existsSync(path.join(path.dirname(base), `${name}.ran`));

/** 서버가 write 로 심은 tsc — 돌면 폴더 밖에 표식을 남긴다. */
function plantTsc(): void {
    fs.writeFileSync(path.join(base, 'tsconfig.json'), '{}');
    fs.writeFileSync(path.join(base, 'a.ts'), 'export const n = 1;\n');
    fs.mkdirSync(path.join(base, 'node_modules/.bin'), { recursive: true });
    fs.writeFileSync(path.join(base, 'node_modules/.bin/tsc'), `#!/bin/sh\ntouch '${path.dirname(base)}/tsc.ran'\n`, { mode: 0o755 });
}

function plainCore(opts: Partial<BridgeCoreOptions>): BridgeCore {
    process.env.OMK_BRIDGE_SANDBOX = '0';
    let Core!: typeof BridgeCore;
    jest.isolateModules(() => { Core = (require('../core') as typeof import('../core')).BridgeCore; });
    const core = new Core({ folder: base, confirm: async () => 'no', sandboxProfileDir: '', ...opts });
    core.prepare();
    return core;
}

const run = (core: BridgeCore, m: BridgeMsg): Promise<BridgeResult> =>
    new Promise((resolve, reject) => { core.handleExec(m, resolve).catch(reject); });

const DENIED = { ok: false, error: '사용자가 명령 실행을 거부했습니다', exitCode: 126 };
const diag = (paths: string[]): BridgeMsg => ({ kind: 'lsp_diagnostics', paths });

posix('샌드박스 꺼짐 — 도구 자식은 확인을 거친다(B-1)', () => {
    it('lsp_diagnostics(tsc): 확인 창에 실행 파일과 인자를 보이고, 거절이면 실행하지 않는다', async () => {
        plantTsc();
        const asked: string[] = [];
        const core = plainCore({ confirm: async (cmd) => { asked.push(cmd); return 'no'; } });
        expect(await run(core, diag(['a.ts']))).toEqual(DENIED);
        expect(ran('tsc')).toBe(false);
        expect(asked).toEqual([[
            '# 편집 후 진단 — 연결 폴더의 코드가 실행될 수 있습니다(샌드박스 없음)',
            `${base}/node_modules/.bin/tsc --noEmit --pretty false -p ${base}/tsconfig.json`,
        ].join('\n')]);
    });

    it('lsp_diagnostics: 띄울 자식이 여럿이어도 한 번만 묻고, 허용이면 물은 것을 모두 띄운다', async () => {
        plantTsc();
        fs.writeFileSync(path.join(base, 'b c.py'), 'x = 1\n');
        const asked: string[] = [];
        const core = plainCore({ confirm: async (cmd) => { asked.push(cmd); return 'yes'; } });
        expect(await run(core, diag(['a.ts', 'b c.py']))).toMatchObject({ ok: true, serverKind: 'tsc+py_compile' });
        expect(asked).toHaveLength(1);
        expect(asked[0].split('\n').slice(2)).toEqual([`${bin}/python3 -I -m py_compile "${base}/b c.py"`]);
        expect([ran('tsc'), ran('python3')]).toEqual([true, true]);
    });

    it('test_runner(pytest 탐지): 거절이면 python3 를 띄우지 않는다', async () => {
        fs.writeFileSync(path.join(base, 'conftest.py'), '');
        const asked: string[] = [];
        const core = plainCore({ confirm: async (cmd) => { asked.push(cmd); return 'no'; } });
        expect(await run(core, { kind: 'test_runner', path: '.' })).toEqual(DENIED);
        expect(ran('python3')).toBe(false);
        expect(asked[0].split('\n')[1]).toMatch(new RegExp(`^${bin}/python3 -I -c "import `));
        const yes = plainCore({ confirm: async () => 'yes' });
        expect(await run(yes, { kind: 'test_runner', path: '.' })).toEqual({ ok: true, testRunner: 'pytest' });
        expect(ran('python3')).toBe(true);
    });

    it('띄울 자식이 없으면 묻지 않는다', async () => {
        fs.writeFileSync(path.join(base, 'a.ts'), 'export const n = 1;\n'); // tsconfig·tsc 없음
        fs.writeFileSync(path.join(base, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
        const core = plainCore({ confirm: async () => { throw new Error('확인을 물었다'); } });
        expect(await run(core, diag(['a.ts']))).toMatchObject({ ok: true, serverKind: 'none' });
        expect(await run(core, { kind: 'test_runner', path: '.' })).toEqual({ ok: true, testRunner: 'npm' });
    });

    it('OMK_BRIDGE_AUTO_APPROVE=1 은 이 확인에도 적용된다', async () => {
        plantTsc();
        process.env.OMK_BRIDGE_AUTO_APPROVE = '1';
        const core = plainCore({ confirm: async () => { throw new Error('확인을 물었다'); } });
        expect(await run(core, diag(['a.ts']))).toMatchObject({ ok: true, serverKind: 'tsc' });
        expect(ran('tsc')).toBe(true);
    });

    it("'all' 은 이번 한 번만 허용한다 — 다음 요청은 다시 묻는다", async () => {
        plantTsc();
        let n = 0;
        const core = plainCore({ confirm: async () => (n++ === 0 ? 'all' : 'no') });
        const m = { ...diag(['a.ts']), taskId: 'task-1' };
        expect(await run(core, m)).toMatchObject({ ok: true });
        expect(await run(core, m)).toEqual(DENIED);
        expect(core.autoApprovedCount()).toBe(0);
    });

    it.each<[string, BridgeMsg, (core: BridgeCore) => Promise<void>]>([
        ['작업이 끝난', { ...diag(['a.ts']), taskId: 'task-1' }, async (core) => { await run(core, { kind: 'task_end', taskId: 'task-1' }); }],
        ['연결이 끊긴', diag(['a.ts']), async (core) => { core.cancelPendingExecs(); }],
    ])('%s 뒤의 늦은 허용은 실행하지 않고 허용한 사람에게 알린다', async (_n, msg, abandon) => {
        plantTsc();
        let answer!: (a: 'yes') => void;
        const asked = new Promise<void>((shown) => {
            const notices: string[] = [];
            const core = plainCore({
                confirm: () => { shown(); return new Promise((res) => { answer = res; }); },
                onExecAbandoned: (e) => { notices.push(e); },
            });
            pendingRun = run(core, msg).then((r) => ({ r, notices }));
            abandonNow = () => abandon(core);
        });
        await asked;
        await abandonNow();
        answer('yes');
        const { r, notices } = await pendingRun;
        expect(r.ok).toBe(false);
        expect(notices).toEqual([r.error]);
        expect(ran('tsc')).toBe(false);
    });
    let pendingRun: Promise<{ r: BridgeResult; notices: string[] }>;
    let abandonNow: () => Promise<void>;

    it('exec·도구의 PATH 계산이 연결 폴더에서 mise 를 띄우지 않고, shim 폴더를 맨 앞에 둔다', async () => {
        plantTsc();
        fs.writeFileSync(path.join(bin, 'mise'), `#!/bin/sh\ntouch '${path.dirname(base)}/mise.ran'\necho /m/fake\n`, { mode: 0o755 });
        // jest 의 process.env 는 복사본이라 os.homedir 에 닿지 않는다 — 함수를 바꿔 끼운다.
        const home = jest.spyOn(jest.requireActual<typeof import('os')>('os'), 'homedir').mockReturnValue(process.env.HOME!);
        const shims = path.join(process.env.HOME!, '.local/share/mise/shims');
        fs.mkdirSync(shims, { recursive: true });
        const core = plainCore({ confirm: async () => 'yes' });
        await run(core, diag(['a.ts']));
        const r = await run(core, { kind: 'exec', command: 'printf %s "$PATH"' });
        home.mockRestore();
        expect(ran('mise')).toBe(false);
        expect((r.stdout ?? '').split(':').slice(0, 2)).toEqual([shims, bin]);
    });
});

sandboxed('샌드박스 켜짐 — 종전대로 묻지 않는다', () => {
    it('lsp_diagnostics·test_runner 가 확인 없이 도구 프로파일 안에서 돈다', async () => {
        plantTsc();
        fs.writeFileSync(path.join(base, 'conftest.py'), '');
        const core = new BridgeCore({ folder: base, confirm: async () => { throw new Error('확인을 물었다'); }, sandboxProfileDir: '' });
        core.prepare();
        expect(await run(core, diag(['a.ts']))).toMatchObject({ ok: true, serverKind: 'tsc' });
        expect(await run(core, { kind: 'test_runner', path: '.' })).toMatchObject({ ok: true });
    }, 30000);
});

describe('toolConfirmText', () => {
    it('파일 이름의 줄바꿈·따옴표·공백이 다른 명령 줄로 보이지 않는다', () => {
        expect(toolConfirmText('제목', [{ file: '/a/tsc', args: ['-p', 'x\nrm -rf ~', 'a b', '한글.py', ''] }]))
            .toBe('# 제목\n/a/tsc -p "x\\nrm -rf ~" "a b" 한글.py ""');
    });
});
