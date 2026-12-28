/**
 * Linux 샌드박스를 정한 것은 코어가 사는 동안 이어진다 — 소켓이 다시 붙어 `prepare` 가 다시 불려도 처음의 자리로 감싸고, 선 거절은 풀리지 않는다.
 * bwrap 은 흉내 낸다(실제로 띄우는 시험은 linux-sandbox.test.ts).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import type { BridgeMsg, BridgeResult } from '../types';
import type { LinuxSandboxSpec } from '../linux-sandbox';

const mockFind = jest.fn();
const mockRecheck = jest.fn();
const mockArgs = jest.fn();
jest.mock('../constants', () => ({ ...jest.requireActual<typeof import('../constants')>('../constants'), SANDBOX_ENABLED: false, LINUX_SANDBOX_REQUESTED: true }));
jest.mock('../linux-sandbox', () => ({
    ...jest.requireActual<typeof import('../linux-sandbox')>('../linux-sandbox'),
    findLinuxSandbox: (...a: unknown[]): unknown => mockFind(...a), recheckLinuxSandbox: (...a: unknown[]): unknown => mockRecheck(...a), bwrapArgs: (...a: unknown[]): unknown => mockArgs(...a),
}));

import { BridgeCore } from '../core';

const BIN = '/usr/bin/env';
const LATE = { bin: null, blocked: '준비가 늦었습니다', late: true };
const GOOD = { bin: BIN, blocked: null, late: false };

(process.platform === 'win32' ? describe.skip : describe)('다시 붙은 Linux 샌드박스', () => {
    let root = '';
    let why: string | null = null;
    const seen = { changed: (): string | null => why, lookAgain: (): string | null => null };
    const before = process.env.OMK_BRIDGE_EXEC_CACHE;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'omk-reconnect-'));
        fs.mkdirSync(path.join(root, 'w'));
        process.env.OMK_BRIDGE_EXEC_CACHE = path.join(root, 'cache');
        why = null;
        for (const m of [mockFind, mockRecheck, mockArgs]) m.mockReset();
        mockArgs.mockReturnValue([]);
    });
    afterEach(() => {
        if (before === undefined) delete process.env.OMK_BRIDGE_EXEC_CACHE; else process.env.OMK_BRIDGE_EXEC_CACHE = before;
        fs.rmSync(root, { recursive: true, force: true });
    });
    const connect = (): { core: BridgeCore; run: () => Promise<BridgeResult> } => {
        const core = new BridgeCore({ folder: path.join(root, 'w'), confirm: async () => 'yes', sandboxProfileDir: root });
        core.prepare();
        return { core, run: () => new Promise((done) => { void core.handleExec({ kind: 'exec', command: 'echo ran' } as BridgeMsg, done); }) };
    };
    const specs = (): LinuxSandboxSpec[] => mockArgs.mock.calls.map((c) => c[0] as LinuxSandboxSpec);

    it('늦었던 확인이 나중에 되면 그것으로 정한다 — 그 뒤에 선 거절은 다시 붙어도 풀리지 않는다', async () => {
        mockFind.mockReturnValue({ ...LATE, found: BIN, seen });
        mockRecheck.mockReturnValue(GOOD);
        const { core, run } = connect();
        expect(await run()).toMatchObject({ ok: true, stdout: 'ran\n' });
        why = '바뀌었습니다';
        expect(await run()).toMatchObject({ ok: false, error: '바뀌었습니다' });
        why = null;
        mockFind.mockReturnValue({ ...GOOD, found: BIN, seen });
        core.prepare();
        expect(await run()).toMatchObject({ ok: false, error: '바뀌었습니다' });
        expect(mockFind).toHaveBeenCalledTimes(1);
    });

    it('늦은 채로 다시 붙어도 처음에 본 것을 기준으로 다시 본다', async () => {
        mockFind.mockReturnValue({ ...LATE, found: BIN, seen });
        mockRecheck.mockReturnValue(LATE);
        const { core, run } = connect();
        core.prepare();
        expect(await run()).toMatchObject({ ok: false, error: LATE.blocked });
        mockRecheck.mockReturnValue(GOOD);
        expect((await run()).ok).toBe(true);
        expect(mockFind).toHaveBeenCalledTimes(1);
        expect(mockRecheck.mock.calls.every((c) => c[2] === seen)).toBe(true);
    });

    it('다시 붙은 뒤에도 처음에 정한 자리로 감싼다', async () => {
        mockFind.mockReturnValue({ ...GOOD, found: BIN, seen });
        const { core, run } = connect();
        await run();
        spawnSync('git', ['init', '-q', path.join(root, 'w')]); // 앞 명령이 만든 것으로 본다
        process.env.OMK_BRIDGE_EXEC_CACHE = path.join(root, 'other');
        core.prepare();
        await run();
        expect(specs()).toHaveLength(2);
        expect(specs()[0].protect).toEqual([]);
        expect(specs()[1]).toEqual(specs()[0]);
    });

    it('전용 캐시를 모으는 폴더를 지웠으면 다시 붙을 때 다시 만든다', async () => {
        mockFind.mockReturnValue({ ...GOOD, found: BIN, seen });
        const { core, run } = connect();
        fs.rmSync(path.join(root, 'cache'), { recursive: true });
        core.prepare();
        expect((await run()).ok).toBe(true);
        expect(fs.existsSync(specs()[0].cache)).toBe(true);
    });

    it('가두지 못하는 PC 는 연결할 때마다 다시 본다', async () => {
        mockFind.mockReturnValue({ bin: null, blocked: null, late: false, found: BIN, seen });
        const { core, run } = connect();
        expect((await run()).ok).toBe(true);
        expect(mockArgs).not.toHaveBeenCalled();
        mockFind.mockReturnValue({ ...GOOD, found: BIN, seen });
        core.prepare();
        expect((await run()).ok).toBe(true);
        expect(mockArgs).toHaveBeenCalledTimes(1);
    });
});
