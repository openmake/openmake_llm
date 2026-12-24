/**
 * 폴더의 파일을 웹사이트에 올리기 전에 이 기기의 사용자에게 묻는다 — 2026-12-23 보안 점검 B-6.
 * 종전에는 서버가 보낸 `approvedUploads` 만 맞으면 올렸다. 서버가 장악되면 폴더의 파일이 아무 사이트로나 나갔다.
 * 브라우저는 흉내 낸다(실제 Chrome 은 local-browser.test.ts) — 코어가 브라우저에 넘기는 `resolveUploadFiles` 를 그대로 부른다.
 * 넘기는 것은 확인한 파일의 사본이다(2026-12-24 F-5) — 경로를 넘기면 확인 뒤 바꿔치기한 파일이 올라갔다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { BrowserRunOptions } from '../browser/local-browser-defs';
import { BROWSER_UPLOAD_MAX_FILE_BYTES, EXPIRY_SKEW_TOLERANCE_MS, UPLOAD_FILES_CHANGED_ERROR } from '../constants';
import { BridgeCore } from '../core';
import type { BridgeMsg, BridgeResult, ConfirmFn } from '../types';

let root = '';
let stage = '';
let savedAuto: string | undefined;
beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-upload-confirm-')));
    fs.writeFileSync(path.join(root, 'a b.txt'), 'A');
    fs.writeFileSync(path.join(root, 'c.txt'), 'C');
    stage = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-upload-stage-'));
    savedAuto = process.env.OMK_BRIDGE_AUTO_APPROVE;
    delete process.env.OMK_BRIDGE_AUTO_APPROVE;
});
afterEach(() => {
    if (savedAuto !== undefined) process.env.OMK_BRIDGE_AUTO_APPROVE = savedAuto;
    for (const d of [root, stage]) fs.rmSync(d, { recursive: true, force: true });
});

/** 브라우저 요청 하나 — 업로드 액션이 넘겨받을 경로(또는 오류)를 돌려준다. */
async function upload(confirm: ConfirmFn, files: unknown, extra: Partial<BridgeMsg> = {}, before?: (core: BridgeCore) => Promise<void>): Promise<{ paths?: string[]; error?: string }> {
    const core = new BridgeCore({ folder: root, confirm, sandboxProfileDir: '' });
    core.prepare();
    await before?.(core);
    let got: { paths?: string[]; error?: string } = {};
    const browser = {
        run: async (_spec: unknown, o: BrowserRunOptions) => {
            got = await o.resolveUploadFiles!(files, 'files.example.com', async () => stage).then((paths) => ({ paths }), (e: Error) => ({ error: e.message }));
            return { ok: true, results: [] };
        },
    };
    Object.assign(core, { browser });
    await new Promise<BridgeResult>((resolve, reject) => { core.handleExec({ kind: 'browser', taskId: 't-1', actions: [], ...extra }, resolve).catch(reject); });
    return got;
}

it('사이트와 실제 파일 경로를 보이고, 허용하면 그 파일만 넘긴다', async () => {
    const confirm = jest.fn<ReturnType<ConfirmFn>, Parameters<ConfirmFn>>(async () => 'yes');
    expect(await upload(confirm, ['a b.txt', './c.txt'])).toEqual({ paths: [path.join(stage, '0', 'a b.txt'), path.join(stage, '1', 'c.txt')] });
    expect(confirm.mock.calls).toEqual([[
        `# 이 파일을 웹사이트에 올립니다 — files.example.com\n${JSON.stringify(path.join(root, 'a b.txt'))}\n${path.join(root, 'c.txt')}`, undefined, root, 'upload', true,
    ]]);
});

it('거부하면 올리지 않고, 올릴 수 없는 파일은 묻지도 않는다', async () => {
    expect(await upload(async () => 'no', ['c.txt'])).toEqual({ error: '사용자가 파일 업로드를 거부했습니다' });
    const confirm = jest.fn<ReturnType<ConfirmFn>, Parameters<ConfirmFn>>(async () => 'yes');
    expect((await upload(confirm, ['../x'])).error).toMatch(/폴더 밖/);
    expect(confirm).not.toHaveBeenCalled();
});

it('셸 명령에 준 일괄 승인은 업로드에 쓰이지 않는다', async () => {
    const kinds: unknown[] = [];
    const confirm: ConfirmFn = async (_c, _t, _f, kind) => { kinds.push(kind); return kind === 'upload' ? 'no' : 'all'; };
    const exec = (core: BridgeCore): Promise<void> => new Promise((resolve, reject) => { core.handleExec({ kind: 'exec', command: 'echo hi', taskId: 't-1' }, () => resolve()).catch(reject); });
    expect(await upload(confirm, ['c.txt'], {}, exec)).toEqual({ error: '사용자가 파일 업로드를 거부했습니다' });
    expect(kinds).toEqual(['exec', 'upload']);
}, 30000);

it('묻는 동안 요청이 만료됐거나 파일이 바뀌었으면 올리지 않는다', async () => {
    expect(await upload(async () => 'yes', ['c.txt'], { expiresAt: Date.now() - EXPIRY_SKEW_TOLERANCE_MS - 1000 })).toEqual({ error: '만료된 요청이라 실행하지 않았습니다' });
    const swap: ConfirmFn = async () => {
        fs.rmSync(path.join(root, 'c.txt'));
        fs.symlinkSync('a b.txt', path.join(root, 'c.txt'));
        return 'yes';
    };
    expect(await upload(swap, ['c.txt'])).toEqual({ error: UPLOAD_FILES_CHANGED_ERROR });
});

const posix = process.platform === 'win32' ? describe.skip : describe;
posix('확인한 뒤 바꿔치기(F-5)', () => {
    const fsp = jest.requireActual<typeof import('fs')>('fs').promises;
    const secret = (): string => { const p = path.join(root, '.env'); fs.writeFileSync(p, 'SECRET'); return p; };
    const swap = (): void => { const target = secret(); fs.rmSync(path.join(root, 'c.txt')); fs.symlinkSync(target, path.join(root, 'c.txt')); };
    afterEach(() => jest.restoreAllMocks());

    it('브라우저에 넘긴 뒤 원래 자리를 바꿔도 넘긴 파일은 확인한 내용 그대로다', async () => {
        const { paths } = await upload(async () => 'yes', ['c.txt']);
        swap();
        expect(paths!.map((p) => [path.basename(p), fs.readFileSync(p, 'utf8')])).toEqual([['c.txt', 'C']]);
    });

    it('사본은 나만 읽고, 고친 시각은 원래 파일과 같다', async () => {
        fs.utimesSync(path.join(root, 'c.txt'), 1_700_000_000, 1_700_000_000);
        const { paths } = await upload(async () => 'yes', ['c.txt']);
        const st = fs.statSync(paths![0]);
        expect([st.mode & 0o777, fs.statSync(path.dirname(paths![0])).mode & 0o777, st.mtimeMs]).toEqual([0o600, 0o700, 1_700_000_000_000]);
    });

    /** 연결 폴더의 파일을 처음 여는 순간 — 앞 시험이 띄운 뒷일(오래된 캐시 치우기)이 부르는 `open` 은 세지 않는다. */
    const beforeOwnOpen = (change: () => void): void => {
        const open = fsp.open.bind(fsp);
        let done = false;
        jest.spyOn(fsp, 'open').mockImplementation((...a) => { if (!done && String(a[0]).startsWith(root)) { done = true; change(); } return open(...a); });
    };
    it.each([['숨김 파일을 가리키는 심링크', swap], ['없는 파일', () => fs.rmSync(path.join(root, 'c.txt'))]])('마지막 확인과 여는 사이에 %s 로 바뀌면 올리지 않는다', async (_n, change) => {
        beforeOwnOpen(change);
        expect(await upload(async () => 'yes', ['c.txt'])).toEqual({ error: UPLOAD_FILES_CHANGED_ERROR });
    });

    it('여는 사이에 크기 상한을 넘게 커지면 올리지 않는다', async () => {
        beforeOwnOpen(() => fs.truncateSync(path.join(root, 'c.txt'), BROWSER_UPLOAD_MAX_FILE_BYTES + 1));
        expect((await upload(async () => 'yes', ['c.txt'])).error).toMatch(/너무 큽니다/);
    });
});
