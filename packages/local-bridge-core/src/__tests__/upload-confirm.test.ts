/**
 * 폴더의 파일을 웹사이트에 올리기 전에 이 기기의 사용자에게 묻는다 — 2026-12-23 보안 점검 B-6.
 * 종전에는 서버가 보낸 `approvedUploads` 만 맞으면 올렸다. 서버가 장악되면 폴더의 파일이 아무 사이트로나 나갔다.
 * 브라우저는 흉내 낸다(실제 Chrome 은 local-browser.test.ts) — 코어가 브라우저에 넘기는 `resolveUploadFiles` 를 그대로 부른다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { BrowserRunOptions } from '../browser/local-browser-defs';
import { EXPIRY_SKEW_TOLERANCE_MS, UPLOAD_FILES_CHANGED_ERROR } from '../constants';
import { BridgeCore } from '../core';
import type { BridgeMsg, BridgeResult, ConfirmFn } from '../types';

let root = '';
let savedAuto: string | undefined;
beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-upload-confirm-')));
    fs.writeFileSync(path.join(root, 'a b.txt'), 'A');
    fs.writeFileSync(path.join(root, 'c.txt'), 'C');
    savedAuto = process.env.OMK_BRIDGE_AUTO_APPROVE;
    delete process.env.OMK_BRIDGE_AUTO_APPROVE;
});
afterEach(() => {
    if (savedAuto !== undefined) process.env.OMK_BRIDGE_AUTO_APPROVE = savedAuto;
    fs.rmSync(root, { recursive: true, force: true });
});

/** 브라우저 요청 하나 — 업로드 액션이 넘겨받을 경로(또는 오류)를 돌려준다. */
async function upload(confirm: ConfirmFn, files: unknown, extra: Partial<BridgeMsg> = {}, before?: (core: BridgeCore) => Promise<void>): Promise<{ paths?: string[]; error?: string }> {
    const core = new BridgeCore({ folder: root, confirm, sandboxProfileDir: '' });
    core.prepare();
    await before?.(core);
    let got: { paths?: string[]; error?: string } = {};
    const browser = {
        run: async (_spec: unknown, o: BrowserRunOptions) => {
            got = await o.resolveUploadFiles!(files, 'files.example.com').then((paths) => ({ paths }), (e: Error) => ({ error: e.message }));
            return { ok: true, results: [] };
        },
    };
    Object.assign(core, { browser });
    await new Promise<BridgeResult>((resolve, reject) => { core.handleExec({ kind: 'browser', taskId: 't-1', actions: [], ...extra }, resolve).catch(reject); });
    return got;
}

it('사이트와 실제 파일 경로를 보이고, 허용하면 그 파일만 넘긴다', async () => {
    const confirm = jest.fn<ReturnType<ConfirmFn>, Parameters<ConfirmFn>>(async () => 'yes');
    expect(await upload(confirm, ['a b.txt', './c.txt'])).toEqual({ paths: [path.join(root, 'a b.txt'), path.join(root, 'c.txt')] });
    expect(confirm.mock.calls).toEqual([[
        `# 이 파일을 웹사이트에 올립니다 — files.example.com\n${JSON.stringify(path.join(root, 'a b.txt'))}\n${path.join(root, 'c.txt')}`, undefined, root, 'upload',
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
