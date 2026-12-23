/**
 * 전용 Chrome 의 디버깅 연결을 다른 프로세스가 쓸 수 없다 — 2026-12-24 보안 점검 F-1(실제 Chrome, 화면 없음).
 *
 * 결함: `--remote-debugging-port=0` 은 인증 없는 루프백 포트다. exec 프로파일은 네트워크를 열어 두므로, 허용한 명령이 포트를 찾아(`lsof`)
 * 붙으면 프로필 파일을 막아 둔 것과 무관하게 `Storage.getCookies` 로 로그인 쿠키를 읽었다. 지금은 상속된 파이프로만 말한다.
 * Chrome 이 없는 환경과 CI 에서는 건너뛴다(local-browser.test.ts 와 같은 관례).
 */
process.env.OMK_BRIDGE_BROWSER_HEADLESS = '1';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync, type ChildProcess } from 'child_process';
import { SANDBOX_BIN, SANDBOX_ENABLED } from '../constants';
import { findChrome } from '../browser/chrome';
import { LocalBrowser } from '../browser/local-browser';
import { sandboxProfileText } from '../sandbox';

const describeIfChrome = findChrome() && process.env.CI !== 'true' && SANDBOX_ENABLED ? describe : describe.skip;

describeIfChrome('전용 Chrome 의 디버깅 연결(실제 Chrome)', () => {
    let tmp = '';
    let browser: LocalBrowser;
    const procOf = (): ChildProcess => (browser as unknown as { proc: ChildProcess }).proc;

    beforeAll(async () => {
        tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-browser-port-')));
        fs.mkdirSync(path.join(tmp, 'root'));
        browser = LocalBrowser.forProfile(path.join(tmp, 'profile'));
        const r = await browser.run({ actions: [{ type: 'wait', ms: 0 }], sitePolicy: { allow: [], deny: [] } }, { taskId: 't', saveFile: async () => undefined });
        expect(r.ok).toBe(true);
    }, 60000);
    afterAll(async () => {
        await browser.dispose();
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }, 30000);

    it('허용한 명령이 샌드박스 안에서 찾을 수 있는 열린 포트가 없다', () => {
        const profile = sandboxProfileText(path.join(tmp, 'root'), null, fs.realpathSync(os.homedir()), false);
        const script = `for p in $(lsof -nP -a -p ${procOf().pid} -iTCP -sTCP:LISTEN -Fn | sed -n 's/^n.*://p'); do echo "port $p"; curl -s -m 5 "http://127.0.0.1:$p/json/version"; done`;
        const r = spawnSync(SANDBOX_BIN, ['-p', profile, '/bin/bash', '-c', script], { encoding: 'utf8' });
        expect(r.stdout).toBe('');
        expect(fs.existsSync(path.join(tmp, 'profile', 'DevToolsActivePort'))).toBe(false);
    }, 30000);
});
