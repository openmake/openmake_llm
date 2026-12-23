/**
 * 업로드 사본의 수명 — 넣었으면 그 작업의 탭이 닫힐 때까지 남고, 넣지 못했거나 정리·새 기동이면 지운다(2026-12-24 보안 점검 F-5).
 * Chrome 은 흉내 낸다. 실제 Chrome 이 나중에 읽는 것은 local-browser.test.ts, 바꿔치기는 upload-confirm.test.ts 에서 본다.
 */
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { CdpClient } from '../browser/cdp';
import * as chrome from '../browser/chrome';
import { LocalBrowser } from '../browser/local-browser';
import { copyUploads } from '../browser/upload-staging';
import { BROWSER_MAX_TABS } from '../constants';

jest.mock('../browser/chrome', () => ({ ...jest.requireActual('../browser/chrome'), launchChrome: jest.fn() }));

let tmp = '';
let staging = '';
let browser: LocalBrowser;
let given: string[] = [];
/** 파일 선택 칸의 종류 — `other` 면 넣지 못한다 */
let kind = 'single';

beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-upload-staging-')));
    staging = path.join(tmp, 'profile-uploads');
    fs.writeFileSync(path.join(tmp, 'a.txt'), 'A');
    [given, kind] = [[], 'single'];
    let targets = 0;
    const cdp = { isOpen: true, on: () => undefined, close: () => undefined, send: async (method: string, p: { expression?: string; files?: string[] }) => {
        if (method === 'Target.createTarget') return { targetId: `t${++targets}` };
        if (method === 'Target.attachToTarget') return { sessionId: `s${targets}` };
        if (method === 'Runtime.evaluate') return { result: p.expression === 'location.href' ? { value: 'https://files.example.com/' } : { value: true, objectId: 'o' } };
        if (method === 'Runtime.callFunctionOn') return { result: { value: kind } };
        if (method === 'DOM.setFileInputFiles') given = p.files!;
        return {};
    } } as unknown as CdpClient;
    (chrome.launchChrome as jest.Mock).mockReset().mockImplementation(async () => ({ cdp, proc: Object.assign(new EventEmitter(), { exitCode: 0 }) }));
    browser = LocalBrowser.forProfile(path.join(tmp, 'profile'));
});
afterEach(async () => { await browser.dispose(); fs.rmSync(tmp, { recursive: true, force: true }); });

const upload = (taskId: string) => browser.run({
    actions: [{ type: 'uploadFile', selector: '#f', files: ['a.txt'] }], sitePolicy: { allow: ['files.example.com'], deny: [] }, approvedUploads: [{ host: 'files.example.com', files: ['a.txt'] }],
}, { taskId, saveFile: async () => undefined, resolveUploadFiles: async (_f, _h, stage) => copyUploads(await stage(), [path.join(tmp, 'a.txt')]) });
const left = (): string[] => (fs.existsSync(staging) ? fs.readdirSync(staging) : []);

it('사본을 넣고, 그 작업이 끝나면 그 작업의 것만 지운다', async () => {
    expect((await upload('A')).ok).toBe(true);
    const a = given[0];
    expect(path.relative(staging, a)).toMatch(/^u-[^/\\]+[/\\]0[/\\]a\.txt$/);
    expect((await upload('B')).ok).toBe(true);
    await browser.closeTask('A');
    expect([fs.existsSync(a), fs.existsSync(given[0])]).toEqual([false, true]);
    if (process.platform !== 'win32') expect(fs.statSync(staging).mode & 0o777).toBe(0o700);
});

it('넣지 못했으면 곧바로 지운다', async () => {
    kind = 'other';
    expect((await upload('A')).ok).toBe(false);
    expect(left()).toEqual([]);
});

it('탭 상한으로 닫힌 작업의 사본도 지운다', async () => {
    await upload('old');
    const old = given[0];
    for (let i = 0; i < BROWSER_MAX_TABS; i++) await upload(`t${i}`);
    expect(fs.existsSync(old)).toBe(false);
    expect(left()).toHaveLength(BROWSER_MAX_TABS);
});

it('정리하면 모두 지우고, 앞 실행이 남긴 것은 새로 띄울 때 지운다', async () => {
    fs.mkdirSync(path.join(staging, 'u-left'), { recursive: true });
    await upload('A');
    expect(left()).toHaveLength(1);
    expect(left()).not.toContain('u-left');
    await browser.dispose();
    expect(fs.existsSync(staging)).toBe(false);
});

it('여러 조각에 걸친 큰 파일도 그대로 옮긴다', async () => {
    const data = Buffer.from(Array.from({ length: 700_001 }, (_, i) => i % 251));
    fs.writeFileSync(path.join(tmp, 'big.bin'), data);
    const dir = fs.mkdtempSync(path.join(tmp, 'd-'));
    const [copy] = await copyUploads(dir, [path.join(tmp, 'big.bin')]);
    expect(fs.readFileSync(copy).equals(data)).toBe(true);
});
