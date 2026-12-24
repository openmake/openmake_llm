/**
 * 확인 창에 "가두지 않은 채 돈다" 를 알린다 — 2026-12-23 보안 점검의 남은 틈: 샌드박스가 없는 기기에서 허용한 명령은 토큰·대화 기록을 읽을 수 있는데,
 * 확인 창은 그 사실을 말하지 않아 사용자가 모르고 허용했다. 코어가 confirm 의 다섯째 인자로 알려 주고, 화면 문구는 호스트가 정한다(CLI exec-confirm).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { BridgeMsg, BridgeResult, ConfirmFn } from '../types';

type Core = typeof import('../core');

async function confinedWhenAsked(env: string | undefined): Promise<{ confined: unknown; usesBwrap: boolean }> {
    const [folder, before] = [fs.mkdtempSync(path.join(os.tmpdir(), 'omk-confined-')), process.env.OMK_BRIDGE_SANDBOX];
    if (env === undefined) delete process.env.OMK_BRIDGE_SANDBOX; else process.env.OMK_BRIDGE_SANDBOX = env;
    try {
        let mod!: Core;
        jest.isolateModules(() => { mod = require('../core') as Core; });
        const confirm = jest.fn<ReturnType<ConfirmFn>, Parameters<ConfirmFn>>(async () => 'no');
        const core = new mod.BridgeCore({ folder, confirm, sandboxProfileDir: folder });
        core.prepare();
        await new Promise<BridgeResult>((done) => { void core.handleExec({ kind: 'exec', command: 'true' } as BridgeMsg, done); });
        return { confined: confirm.mock.calls[0][4], usesBwrap: core.usesBwrap() };
    } finally {
        if (before === undefined) delete process.env.OMK_BRIDGE_SANDBOX; else process.env.OMK_BRIDGE_SANDBOX = before;
        fs.rmSync(folder, { recursive: true, force: true });
    }
}

it('샌드박스를 끄면 가두지 않는다고 알린다', async () => {
    expect(await confinedWhenAsked('0')).toEqual({ confined: false, usesBwrap: false });
});

it('가둘 때만 가둔다고 한다 — macOS 는 늘, Linux 는 bwrap 이 실제로 돌 때만', async () => {
    const { confined, usesBwrap } = await confinedWhenAsked(undefined);
    expect(confined).toBe(process.platform === 'darwin' || usesBwrap);
});
