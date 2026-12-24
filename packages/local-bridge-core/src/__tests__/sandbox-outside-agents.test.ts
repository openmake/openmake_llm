/**
 * 샌드박스 밖의 프로그램에게 일을 시키는 길 — 2026-12-24 실측.
 *
 * 결함: 프로파일은 기본이 허용이고 읽기·쓰기만 막았다. 자식이 폴더 안에 앱을 만들어 `open` 하면 그 앱은 LaunchServices 가 샌드박스 **밖에서** 띄워
 * 비밀을 읽고 아무 데나 썼다. `defaults write` 는 cfprefsd 가 대신 폴더 밖에 썼다. 앱은 표식 파일 하나만 만든다(창·Dock 아이콘 없음).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { SANDBOX_BIN, SANDBOX_ENABLED } from '../constants';
import { sandboxProfileText } from '../sandbox';

const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
const plist = (body: string): string => `<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${body}</dict></plist>`;

(SANDBOX_ENABLED ? describe : describe.skip)('커널(sandbox-exec) — 밖의 프로그램을 부리지 못한다', () => {
    const id = `cc.openmake.test.p${process.pid}`;
    let home = '';
    let root = '';
    let mark = '';
    beforeAll(() => {
        home = fs.mkdtempSync(path.join(fs.realpathSync(os.userInfo().homedir), '.omk-outside-'));
        root = path.join(home, 'repo');
        mark = path.join(home, 'mark');
        const app = path.join(root, 'X.app/Contents');
        fs.mkdirSync(path.join(app, 'MacOS'), { recursive: true });
        fs.writeFileSync(path.join(app, 'Info.plist'), plist(`<key>CFBundleExecutable</key><string>x</string><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/>`));
        fs.writeFileSync(path.join(app, 'MacOS/x'), `#!/bin/sh\necho x > '${mark}'\n`, { mode: 0o755 });
        fs.writeFileSync(path.join(root, 'job.plist'), plist(`<key>Label</key><string>${id}</string><key>RunAtLoad</key><true/><key>ProgramArguments</key><array><string>/usr/bin/touch</string><string>${mark}</string></array>`));
    });
    beforeEach(() => fs.rmSync(mark, { force: true }));
    afterAll(() => {
        spawnSync('/bin/launchctl', ['bootout', `gui/${process.getuid!()}/${id}`]);
        spawnSync('/usr/bin/defaults', ['delete', id]);
        fs.rmSync(path.join(os.userInfo().homedir, 'Library/Preferences', `${id}.plist`), { force: true });
        spawnSync(LSREGISTER, ['-u', path.join(root, 'X.app')]);
        fs.rmSync(home, { recursive: true, force: true });
    });

    const run = (tool: boolean, script: string): ReturnType<typeof spawnSync> =>
        spawnSync(SANDBOX_BIN, ['-p', sandboxProfileText(root, null, home, tool), '/bin/sh', '-c', script], { encoding: 'utf8', cwd: root, timeout: 20_000 });
    /** 밖에서 뜬 것이 표식을 남길 때까지 잠깐 기다린다. */
    const appeared = (): boolean => {
        for (let i = 0; i < 10 && !fs.existsSync(mark); i++) spawnSync('/bin/sleep', ['0.1']);
        return fs.existsSync(mark);
    };

    it.each([
        ['open', 'open -g -j X.app'],
        ['NSWorkspace', `osascript -l JavaScript -e 'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.openURL($.NSURL.fileURLWithPath($.NSFileManager.defaultManager.currentDirectoryPath.js + "/X.app"))'`],
        ['launchctl bootstrap', 'launchctl bootstrap gui/$(id -u) job.plist'],
        ['launchctl load', 'launchctl load job.plist'],
    ])('%s 로 띄운 것이 밖에서 돌지 않는다', (_n, script) => {
        for (const tool of [false, true]) { run(tool, script); expect(appeared()).toBe(false); }
    });

    it('defaults write 로 폴더 밖 설정을 바꾸지 못한다', () => {
        for (const tool of [false, true]) expect(run(tool, `defaults write ${id} k v`).status).not.toBe(0);
        expect(spawnSync('/usr/bin/defaults', ['read', id, 'k']).status).not.toBe(0);
    });

    it('다른 앱에 Apple 이벤트를 보내지 못한다', () => {
        for (const tool of [false, true]) {
            const r = run(tool, `osascript -e 'tell application id "com.apple.finder" to get name of startup disk'`);
            expect([r.status === 0, r.stdout]).toEqual([false, '']);
        }
    });

    it('안에서 끝나는 osascript 는 된다', () => {
        expect(run(false, `osascript -e 'do shell script "echo inside"'`).stdout).toBe('inside\n');
    });
});
