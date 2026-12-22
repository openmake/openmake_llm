/**
 * BridgeCore — kind 디스패치·exec 3단 방어·일괄 승인 수명주기·폴더 열거 규칙 (실 fs).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BRIDGE_KINDS, BROWSER_KIND, EXPIRY_SKEW_TOLERANCE_MS, SANDBOX_ENABLED, sbq, WORKTREE_KEEP_IGNORED_CAPABILITY } from '../constants';
import { BridgeCore } from '../core';
import { RequestGuard } from '../request-guard';
import { buildSandboxProfile } from '../sandbox';
import type { BridgeMsg, BridgeResult, ConfirmFn } from '../types';
import { withEnv, withPlatform } from './conformance-exec-support';

const profDirs: string[] = []; // makeCore 가 만드는 프로파일 폴더 — 끝나면 지운다
afterAll(() => { for (const d of profDirs) fs.rmSync(d, { recursive: true, force: true }); });

function makeCore(folder: string, overrides?: Partial<ConstructorParameters<typeof BridgeCore>[0]>): BridgeCore {
    const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-prof-'));
    profDirs.push(prof);
    return new BridgeCore({
        folder,
        confirm: async () => 'yes',
        sandboxProfileDir: prof,
        ...overrides,
    });
}

function run(core: BridgeCore, m: BridgeMsg): Promise<BridgeResult> {
    return new Promise((resolve, reject) => {
        core.handleExec(m, resolve).catch(reject);
    });
}

describe('BridgeCore', () => {
    let base: string;
    const savedAutoApprove = process.env.OMK_BRIDGE_AUTO_APPROVE;
    beforeAll(() => { delete process.env.OMK_BRIDGE_AUTO_APPROVE; }); // 훅이 켜져 있으면 confirm 검증이 무효
    afterAll(() => { if (savedAutoApprove !== undefined) process.env.OMK_BRIDGE_AUTO_APPROVE = savedAutoApprove; });
    beforeEach(() => {
        base = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-core-'));
        fs.writeFileSync(path.join(base, 'hello.txt'), 'world');
        fs.mkdirSync(path.join(base, 'sub'));
        fs.mkdirSync(path.join(base, '.hidden'));
    });
    afterEach(() => { fs.rmSync(base, { recursive: true, force: true }); });

    it('read/write/list/delete — 스코프 안 파일 I/O', async () => {
        const core = makeCore(base);
        expect(await run(core, { kind: 'read', path: 'hello.txt' })).toMatchObject({ ok: true, content: 'world' });
        await run(core, { kind: 'write', path: 'sub/new.txt', contentB64: Buffer.from('데이터').toString('base64') });
        expect(fs.readFileSync(path.join(base, 'sub/new.txt'), 'utf8')).toBe('데이터');
        const list = await run(core, { kind: 'list', path: '.' });
        expect(list.entries).toContain('sub/');       // 디렉토리 '/' 접미사 규약
        expect(list.entries).toContain('hello.txt');
        const del = await run(core, { kind: 'delete', path: 'sub/new.txt' });
        expect(del.ok).toBe(true);
        expect(fs.existsSync(path.join(base, 'sub/new.txt'))).toBe(false);
    });

    it('test_runner: 러너 탐지는 확인 창 없이 처리한다(읽기 전용 — 서버 명령을 실행하지 않는다)', async () => {
        const confirm = jest.fn<ReturnType<ConfirmFn>, Parameters<ConfirmFn>>();
        const core = makeCore(base, { confirm });
        expect(await run(core, { kind: 'test_runner', path: '.' })).toMatchObject({ ok: true, testRunner: 'none' });
        fs.writeFileSync(path.join(base, 'sub/package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
        expect(await run(core, { kind: 'test_runner', path: 'sub' })).toMatchObject({ ok: true, testRunner: 'npm' });
        expect(confirm).not.toHaveBeenCalled();
        await expect(run(core, { kind: 'test_runner', path: '../..' })).rejects.toThrow(/스코프 밖/);
    });

    it('연결 폴더 루트 삭제는 거부된다 (done 밖 throw → 호출부 catch 계약)', async () => {
        const core = makeCore(base);
        await expect(run(core, { kind: 'delete', path: '.' })).rejects.toThrow(/루트는 삭제할 수 없습니다/);
    });

    it('스코프 밖 read 는 throw (연결부가 error 응답으로 변환)', async () => {
        const core = makeCore(base);
        await expect(run(core, { kind: 'read', path: '../../etc/hosts' })).rejects.toThrow(/스코프 밖/);
    });

    it('read: 폴더를 읽은 실패 문구는 Node 판과 상관없이 경로가 붙는다(24·26.14 는 경로 없이 `read` — nodejs/node#66940)', async () => {
        const core = makeCore(base);
        const want = new Error(`EISDIR: illegal operation on a directory, read '${path.join(fs.realpathSync.native(base), 'sub')}'`);
        await expect(run(core, { kind: 'read', path: 'sub' })).rejects.toThrow(want);
        // 이 Node 판이 무엇이든 경로 없는 꼴(24·26.14 의 FileHandle.read 오류)도 같은 문구가 돼야 한다
        const bare = Object.assign(new Error('EISDIR: illegal operation on a directory, read'), { errno: -21, code: 'EISDIR', syscall: 'read' });
        const spy = jest.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(bare);
        try {
            await expect(run(core, { kind: 'read', path: 'sub' })).rejects.toThrow(want);
        } finally { spy.mockRestore(); }
    });

    it('exec: denylist 는 confirm 없이 즉시 거부(exitCode 126)', async () => {
        const confirm = jest.fn<ReturnType<ConfirmFn>, Parameters<ConfirmFn>>();
        const core = makeCore(base, { confirm });
        const r = await run(core, { kind: 'exec', command: 'sudo ls' });
        expect(r).toMatchObject({ ok: false, exitCode: 126 });
        expect(r.error).toContain('위험 명령');
        expect(confirm).not.toHaveBeenCalled();
    });

    it('exec: command 가 없으면 확인 창 없이 거절(exitCode 126)', async () => {
        const confirm = jest.fn<ReturnType<ConfirmFn>, Parameters<ConfirmFn>>();
        const core = makeCore(base, { confirm });
        const r = await run(core, { kind: 'exec', taskId: 't-none' } as BridgeMsg);
        expect(r).toEqual({ ok: false, error: '실행할 명령이 없습니다', exitCode: 126 });
        expect(confirm).not.toHaveBeenCalled();
    });

    it('exec: 사용자 거부 시 실행하지 않는다', async () => {
        const core = makeCore(base, { confirm: async () => 'no' });
        const r = await run(core, { kind: 'exec', command: 'touch should-not-exist' });
        expect(r).toMatchObject({ ok: false, exitCode: 126 });
        expect(fs.existsSync(path.join(base, 'should-not-exist'))).toBe(false);
    });

    (SANDBOX_ENABLED ? it : it.skip)('exec: prepare() 없이는 fail-closed (샌드박스 프로파일 부재)', async () => {
        const core = makeCore(base); // prepare() 미호출
        const r = await run(core, { kind: 'exec', command: 'echo hi' });
        expect(r).toMatchObject({ ok: false, exitCode: 126 });
        expect(r.error).toContain('샌드박스 프로파일');
    });

    it('exec: 승인 후 실행 — stdout 회수 (샌드박스 경유 포함)', async () => {
        const core = makeCore(base);
        core.prepare();
        const r = await run(core, { kind: 'exec', command: 'echo -n done-$((1+1))' });
        expect(r).toMatchObject({ ok: true, exitCode: 0 });
        expect(r.stdout).toBe('done-2');
    });

    // 헬퍼는 연결 폴더마다 코어를 만들고 모두 같은 프로파일 폴더를 넘긴다. 예전에는 파일 이름이 pid 하나뿐이면 나중에 준비한
    // 폴더의 프로파일이 모든 코어의 exec 에 적용됐다(A 의 명령이 A 에는 못 쓰고 B 에 썼다). 지금은 프로파일을 파일로 쓰지 않고
    // 코어마다 텍스트를 들고 `sandbox-exec -p` 로 넘긴다(리뷰 F1) — 프로파일 폴더는 비어 있어야 한다.
    // 서로의 폴더 실제 쓰기 실패 단언은 폴더가 프로파일이 늘 여는 쓰기 경로(임시·캐시 등) 밖일 때만 한다:
    // 검증 스크립트가 HOME 을 임시 폴더(/private/var/folders 아래)로 바꾸면 홈 아래 폴더가 처음부터 쓰기 허용
    // 구역 안이라 A 가 B 에 쓸 수 있다(제품 결함이 아니라 환경 — 2026-11-12 스테이징 검증).
    (SANDBOX_ENABLED ? it : it.skip)('exec: 폴더가 둘이어도 각 코어는 자기 폴더에만 쓴다(프로파일은 코어마다 따로, 파일 없음)', async () => {
        const home = fs.realpathSync(os.homedir());
        const a = fs.mkdtempSync(path.join(home, '.omk-sbtest-a-'));
        const b = fs.mkdtempSync(path.join(home, '.omk-sbtest-b-'));
        const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-prof-'));
        const rootLine = (root: string) => `(allow file-write* (subpath ${sbq(root)}))`;
        // 프로파일에서 자기 루트 줄을 뺀 나머지 쓰기 허용 subpath(코어의 생성 규칙이 늘 여는 경로).
        const otherWritable = (profile: string, own: string) => profile.split('\n')
            .filter((l) => l.startsWith('(allow file-write*') && l !== rootLine(own))
            .flatMap((l) => [...l.matchAll(/\(subpath "((?:[^"\\]|\\.)*)"\)/g)].map((m) => m[1].replace(/\\(.)/g, '$1')));
        const isUnder = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);
        try {
            const coreA = makeCore(a, { sandboxProfileDir: prof });
            const coreB = makeCore(b, { sandboxProfileDir: prof });
            coreA.prepare();
            coreB.prepare();
            expect(fs.readdirSync(prof)).toEqual([]);
            const [profA, profB] = [buildSandboxProfile(a, null, false) as string, buildSandboxProfile(b, null, false) as string];

            const write = (core: BridgeCore, dir: string, name: string) => run(core, { kind: 'exec', command: `echo x > '${path.join(dir, name)}'` });
            expect(await write(coreA, a, 'a-in-a')).toMatchObject({ ok: true, exitCode: 0 });
            expect(await write(coreB, b, 'b-in-b')).toMatchObject({ ok: true, exitCode: 0 });
            expect(fs.existsSync(path.join(a, 'a-in-a'))).toBe(true);
            expect(fs.existsSync(path.join(b, 'b-in-b'))).toBe(true);

            const shared = [...otherWritable(profA, a).filter((d) => isUnder(b, d)), ...otherWritable(profB, b).filter((d) => isUnder(a, d))];
            if (shared.length === 0) {
                expect((await write(coreA, b, 'a-in-b')).exitCode).not.toBe(0);
                expect((await write(coreB, a, 'b-in-a')).exitCode).not.toBe(0);
                expect(fs.existsSync(path.join(b, 'a-in-b'))).toBe(false);
                expect(fs.existsSync(path.join(a, 'b-in-a'))).toBe(false);
            } else {
                console.warn(`서로의 폴더 쓰기 실패 단언 건너뜀: 테스트 폴더(${home} 아래)가 프로파일이 늘 여는 쓰기 경로 안(${[...new Set(shared)].join(', ')})`);
            }

            // 같은 코어가 다시 준비해도 파일을 만들지 않고 자기 폴더 경계 그대로다.
            coreA.prepare();
            expect(fs.readdirSync(prof)).toEqual([]);
            if (shared.length === 0) expect((await write(coreA, b, 'a-in-b-2')).exitCode).not.toBe(0);
        } finally {
            for (const d of [a, b, prof]) fs.rmSync(d, { recursive: true, force: true });
        }
    });

    it('exec: 자식 환경에 호스트 비밀이 상속되지 않는다(allowlist)', async () => {
        process.env.OMK_COMPANION_API_KEY = 'omk_live_leak_probe';
        process.env.OMK_TEST_SECRET_PROBE = 'leak';
        try {
            const core = makeCore(base);
            core.prepare();
            const r = await run(core, { kind: 'exec', command: 'env' });
            expect(r.ok).toBe(true);
            expect(r.stdout).not.toContain('omk_live_leak_probe');
            expect(r.stdout).not.toContain('OMK_TEST_SECRET_PROBE');
            expect(r.stdout).toMatch(/^HOME=/m);
            expect(r.stdout).toMatch(/^PATH=/m);
        } finally {
            delete process.env.OMK_COMPANION_API_KEY;
            delete process.env.OMK_TEST_SECRET_PROBE;
        }
    });

    // 일괄 승인은 exec 샌드박스가 켜진 코어에서만 기억한다 — 샌드박스가 꺼진 OS(CI 의 Linux)에서는 아래 두 시험이 본다.
    (SANDBOX_ENABLED ? it : it.skip)("일괄 승인('all')은 그 작업에만 유효하고 task_end 에서 회수된다", async () => {
        const answers: Array<'all' | 'no'> = ['all', 'no'];
        const confirm = jest.fn(async () => answers.shift() ?? 'no');
        const changes: number[] = [];
        const core = makeCore(base, { confirm, onAutoApproveChange: () => changes.push(core.autoApprovedCount()) });
        core.prepare();
        // 1회차 'all' → 이후 같은 taskId 는 confirm 없이 실행
        expect((await run(core, { kind: 'exec', command: 'echo 1', taskId: 't-1' })).ok).toBe(true);
        expect((await run(core, { kind: 'exec', command: 'echo 2', taskId: 't-1' })).ok).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(1);
        // 다른 작업에는 적용되지 않는다
        expect((await run(core, { kind: 'exec', command: 'echo 3', taskId: 't-2' })).ok).toBe(false);
        // task_end → 회수, 다시 confirm 경유
        expect((await run(core, { kind: 'task_end', taskId: 't-1' })).ok).toBe(true);
        expect(core.autoApprovedCount()).toBe(0);
        expect(changes).toEqual([1, 0]);
    });

    // 샌드박스 켜짐·꺼짐을 OS 와 상관없이 고정하려고 코어를 그 환경에서 새로 읽는다(SANDBOX_ENABLED 는 모듈을 읽을 때 정해진다).
    async function coreWith(sandbox: 'on' | 'off', fn: (Core: typeof BridgeCore) => Promise<void>): Promise<void> {
        const env = { OMK_BRIDGE_SANDBOX: sandbox === 'on' ? null : '0' };
        await withEnv(env, () => withPlatform(sandbox === 'on' ? 'darwin' : process.platform, async () => {
            let Core!: typeof BridgeCore;
            let enabled: boolean | undefined;
            jest.isolateModules(() => {
                Core = (require('../core') as typeof import('../core')).BridgeCore;
                enabled = (require('../constants') as typeof import('../constants')).SANDBOX_ENABLED;
            });
            expect(enabled).toBe(sandbox === 'on');
            await fn(Core);
        }));
    }

    it("샌드박스가 꺼져 있으면(Linux·Windows·OMK_BRIDGE_SANDBOX=0) 'all' 은 이번 명령만 허용하고 다음 명령에서 다시 묻는다", async () => {
        await coreWith('off', async (Core) => {
            const answers: Array<'all' | 'no'> = ['all', 'no', 'all'];
            const confirm = jest.fn(async () => answers.shift() ?? 'no');
            const changes: number[] = [];
            const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-prof-'));
            profDirs.push(prof);
            const core: BridgeCore = new Core({
                folder: base, confirm, sandboxProfileDir: prof, onAutoApproveChange: () => changes.push(core.autoApprovedCount()),
            });
            core.prepare();
            // 1회차 'all' — 사용자가 방금 이 명령을 허용했으니 실행한다(거부로 바꾸지 않는다). 기억하지는 않는다.
            expect(await run(core, { kind: 'exec', command: 'echo -n once', taskId: 't-off' })).toMatchObject({ ok: true, stdout: 'once' });
            expect(core.autoApprovedCount()).toBe(0);
            // 같은 작업의 다음 명령은 다시 묻는다 — 'no' 면 실행하지 않는다.
            expect(await run(core, { kind: 'exec', command: 'touch not-auto', taskId: 't-off' })).toMatchObject({ ok: false, exitCode: 126 });
            expect(fs.existsSync(path.join(base, 'not-auto'))).toBe(false);
            // 작업이 없는 'all' 도 이번 명령만 허용(종전 Windows 와 같다).
            expect(await run(core, { kind: 'exec', command: 'echo -n no-task' })).toMatchObject({ ok: true, stdout: 'no-task' });
            expect(confirm).toHaveBeenCalledTimes(3);
            expect(core.autoApprovedCount()).toBe(0);
            expect(changes).toEqual([]);
        });
    });

    // 프로파일을 준비하지 않아 실행은 fail-closed 로 거절되지만(자식을 띄우지 않는다 — Linux 에서도 돈다) 승인은 그 앞에서 기록된다.
    it("샌드박스가 켜진 macOS 에서는 'all' 을 그 작업 동안 기억한다", async () => {
        await coreWith('on', async (Core) => {
            const confirm = jest.fn(async () => 'all' as const);
            const changes: number[] = [];
            const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-prof-'));
            profDirs.push(prof);
            const core: BridgeCore = new Core({
                folder: base, confirm, sandboxProfileDir: prof, onAutoApproveChange: () => changes.push(core.autoApprovedCount()),
            });
            expect(await run(core, { kind: 'exec', command: 'echo 1', taskId: 't-on' })).toMatchObject({ ok: false, exitCode: 126 });
            expect(await run(core, { kind: 'exec', command: 'echo 2', taskId: 't-on' })).toMatchObject({ ok: false, exitCode: 126 });
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(core.autoApprovedCount()).toBe(1);
            expect(changes).toEqual([1]);
        });
    });

    describe('확인 창이 떠 있는 동안 만료된 exec', () => {
        /** 도착 때는 유효하고, 확인 창에 이만큼 머물면 만료되는 요청 */
        const TTL_MS = 60_000;
        const PAST_EXPIRY_MS = TTL_MS + EXPIRY_SKEW_TOLERANCE_MS + 1_000;
        let shift = 0;
        beforeEach(() => {
            shift = 0;
            const real = Date.now.bind(Date);
            jest.spyOn(Date, 'now').mockImplementation(() => real() + shift);
        });
        afterEach(() => { jest.restoreAllMocks(); });
        /** waitMs 만큼 머문 뒤 답하는 확인 창 — 벽시계로 기다리지 않고 시각만 민다. */
        const lateConfirm = (waitMs: number, answer: 'yes' | 'all' | 'no') => jest.fn(async () => { shift += waitMs; return answer; });
        const touch = (extra?: Partial<BridgeMsg>): BridgeMsg => ({ kind: 'exec', command: 'touch ran', taskId: 't-1', reqId: 'r-1', expiresAt: Date.now() + TTL_MS, ...extra });
        const ran = (): boolean => fs.existsSync(path.join(base, 'ran'));

        it("허용해도 실행하지 않고, 도착 때 만료와 같은 응답을 보낸다", async () => {
            const confirm = lateConfirm(PAST_EXPIRY_MS, 'yes');
            const core = makeCore(base, { confirm });
            core.prepare();
            const m = touch();
            expect(new RequestGuard().check(m)).toBeNull(); // 도착 때는 유효했다
            const r = await run(core, m);
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(ran()).toBe(false);
            expect(r.rejected).toBe('expired');
            expect(r).toEqual(new RequestGuard().check(m));
        });

        it('시계 오차 허용 범위 안이거나 expiresAt 가 없으면(구버전 서버) 종전대로 실행한다', async () => {
            const within = makeCore(base, { confirm: lateConfirm(TTL_MS + EXPIRY_SKEW_TOLERANCE_MS - 10_000, 'yes') });
            within.prepare();
            expect(await run(within, touch())).toMatchObject({ ok: true, exitCode: 0 });
            expect(ran()).toBe(true);
            fs.rmSync(path.join(base, 'ran'));
            const legacy = makeCore(base, { confirm: lateConfirm(PAST_EXPIRY_MS * 10, 'yes') });
            legacy.prepare();
            expect(await run(legacy, touch({ expiresAt: undefined }))).toMatchObject({ ok: true, exitCode: 0 });
            expect(ran()).toBe(true);
        });

        it('거부하면 만료됐어도 종전 거부 응답이다', async () => {
            const core = makeCore(base, { confirm: lateConfirm(PAST_EXPIRY_MS, 'no') });
            core.prepare();
            expect(await run(core, touch())).toEqual({ ok: false, error: '사용자가 명령 실행을 거부했습니다', exitCode: 126 });
        });

        it('묻지 않고 허용하는 경로(자동 승인)도 만료된 요청은 실행하지 않는다', async () => {
            const core = makeCore(base, { autoApproveAll: true });
            core.prepare();
            const m = touch();
            shift = PAST_EXPIRY_MS;
            expect(await run(core, m)).toMatchObject({ ok: false, rejected: 'expired' });
            expect(ran()).toBe(false);
        });

        // 프로파일을 준비하지 않아 관문을 지난 명령은 126 으로 거절된다(자식을 띄우지 않는다 — Linux 에서도 돈다). 만료 응답이 그보다 먼저다.
        it("'all' 을 고른 요청이 만료됐으면 그 명령만 실행하지 않고 일괄 승인은 남는다", async () => {
            await coreWith('on', async (Core) => {
                const confirm = lateConfirm(PAST_EXPIRY_MS, 'all');
                const core = new Core({ folder: base, confirm, sandboxProfileDir: base });
                expect(await run(core, touch())).toMatchObject({ ok: false, rejected: 'expired' });
                expect(core.autoApprovedCount()).toBe(1);
                const next = await run(core, touch({ reqId: 'r-2' }));
                expect(next).toMatchObject({ ok: false, exitCode: 126 });
                expect(next.rejected).toBeUndefined();
                expect(confirm).toHaveBeenCalledTimes(1);
            });
        });
    });

    describe('확인 창이 떠 있는 동안 서버가 포기한 exec', () => {
        const ABANDONED = { ok: false, rejected: 'expired', error: '만료된 요청이라 실행하지 않았습니다' };
        const touch = (extra?: Partial<BridgeMsg>): BridgeMsg => ({ kind: 'exec', command: 'touch ran', taskId: 't-1', ...extra });
        const ran = (): boolean => fs.existsSync(path.join(base, 'ran'));
        /** 답하기 전에 act 가 일어나는 확인 창 */
        const confirmAfter = (act: (core: BridgeCore) => unknown, answer: 'yes' | 'all' | 'no', core: () => BridgeCore) =>
            jest.fn(async () => { await act(core()); return answer; });
        const endTask = (taskId?: string) => (core: BridgeCore): Promise<BridgeResult> => run(core, { kind: 'task_end', taskId });

        it.each([
            ['그 작업이 끝났으면(task_end)', endTask('t-1')],
            ['연결이 끊겼으면', (core: BridgeCore): void => core.cancelPendingExecs()],
        ])('%s 허용해도 실행하지 않고 만료와 같은 응답을 보낸다', async (_name, act) => {
            const core: BridgeCore = makeCore(base, { confirm: confirmAfter(act, 'yes', () => core) });
            core.prepare();
            expect(await run(core, touch())).toEqual(ABANDONED);
            expect(ran()).toBe(false);
        });

        it('다른 작업이 끝난 것은 상관없고, 작업이 없는 명령은 task_end 로 취소되지 않는다', async () => {
            const other: BridgeCore = makeCore(base, { confirm: confirmAfter(endTask('t-2'), 'yes', () => other) });
            other.prepare();
            expect(await run(other, touch())).toMatchObject({ ok: true, exitCode: 0 });
            const none: BridgeCore = makeCore(base, { confirm: confirmAfter(endTask(undefined), 'yes', () => none) });
            none.prepare();
            expect(await run(none, touch({ taskId: undefined }))).toMatchObject({ ok: true, exitCode: 0 });
        });

        it('거부하면 종전 거부 응답이다', async () => {
            const core: BridgeCore = makeCore(base, { confirm: confirmAfter(endTask('t-1'), 'no', () => core) });
            core.prepare();
            expect(await run(core, touch())).toEqual({ ok: false, error: '사용자가 명령 실행을 거부했습니다', exitCode: 126 });
        });

        // 주차된 작업은 task_end 뒤 같은 taskId 로 재개한다. 프로파일을 준비하지 않아 관문을 지난 명령은 126 이다(Linux 에서도 돈다).
        it("늦게 고른 'all' 은 등록하지 않는다 — 같은 작업이 재개되면 다시 묻고, 그 명령은 앞의 취소에 걸리지 않는다", async () => {
            await coreWith('on', async (Core) => {
                const changes: number[] = [];
                let act: (core: BridgeCore) => unknown = endTask('t-1');
                const confirm = jest.fn(async () => { await act(core); return 'all' as const; });
                const core: BridgeCore = new Core({ folder: base, confirm, sandboxProfileDir: base, onAutoApproveChange: () => changes.push(core.autoApprovedCount()) });
                expect(await run(core, touch())).toEqual(ABANDONED);
                expect(core.autoApprovedCount()).toBe(0);
                expect(changes).toEqual([]);
                act = () => undefined;
                const resumed = await run(core, touch());
                expect(resumed).toMatchObject({ ok: false, exitCode: 126 });
                expect(resumed.rejected).toBeUndefined();
                expect(confirm).toHaveBeenCalledTimes(2);
                expect(core.autoApprovedCount()).toBe(1);
            });
        });

        describe('허용한 사람에게 알리기(onExecAbandoned)', () => {
            const LONG_AGO = 1; // 만료 판정에 늘 걸리는 expiresAt — 도착 때의 판정은 연결 쪽이 하므로 코어는 관문 뒤에만 본다
            const notices = () => jest.fn<void, [string]>();

            it.each([
                ['yes', '취소', touch(), endTask('t-1')],
                ['all', '취소', touch(), endTask('t-1')],
                ['yes', '만료', touch({ expiresAt: LONG_AGO }), (): void => undefined],
                ['all', '만료', touch({ expiresAt: LONG_AGO }), (): void => undefined],
            ] as const)("'%s' 로 허용했는데 %s로 실행하지 않으면 응답과 같은 글로 한 번, 응답보다 먼저 부른다", async (answer, _why, m, act) => {
                const order: string[] = [];
                const onExecAbandoned = jest.fn((error: string) => { order.push(`알림 ${error}`); });
                const core: BridgeCore = makeCore(base, { confirm: confirmAfter(act, answer, () => core), onExecAbandoned });
                core.prepare();
                // 'all' 을 받지 않는 환경(샌드박스가 꺼진 Linux)에서도 이번 명령을 허용한 것이라 같다.
                await core.handleExec(m, (r) => { order.push(`응답 ${r.error}`); });
                expect(order).toEqual([`알림 ${ABANDONED.error}`, `응답 ${ABANDONED.error}`]);
                expect(ran()).toBe(false);
            });

            it('거부했거나 실행했으면 부르지 않는다', async () => {
                const onExecAbandoned = notices();
                const denied: BridgeCore = makeCore(base, { confirm: confirmAfter(endTask('t-1'), 'no', () => denied), onExecAbandoned });
                denied.prepare();
                expect(await run(denied, touch({ expiresAt: LONG_AGO }))).toMatchObject({ ok: false, exitCode: 126 });
                const executed = makeCore(base, { onExecAbandoned });
                executed.prepare();
                expect(await run(executed, touch())).toMatchObject({ ok: true, exitCode: 0 });
                expect(onExecAbandoned).not.toHaveBeenCalled();
            });

            it('묻지 않고 지나간 요청(자동 승인·테스트 훅·일괄 승인)이면 부르지 않는다', async () => {
                const onExecAbandoned = notices();
                const late = touch({ expiresAt: LONG_AGO });
                expect(await run(makeCore(base, { autoApproveAll: true, onExecAbandoned }), late)).toEqual(ABANDONED);
                await withEnv({ OMK_BRIDGE_AUTO_APPROVE: '1' }, async () => {
                    expect(await run(makeCore(base, { onExecAbandoned }), late)).toEqual(ABANDONED);
                });
                await coreWith('on', async (Core) => {
                    const confirm = jest.fn(async () => 'all' as const);
                    const core = new Core({ folder: base, confirm, sandboxProfileDir: base, onExecAbandoned });
                    await run(core, touch());
                    expect(core.autoApprovedCount()).toBe(1);
                    expect(await run(core, late)).toEqual(ABANDONED);
                    expect(confirm).toHaveBeenCalledTimes(1);
                });
                expect(onExecAbandoned).not.toHaveBeenCalled();
            });
        });
    });

    it('folders: 숨김·심링크 제외, 상한 초과 시 truncated', async () => {
        fs.symlinkSync(os.tmpdir(), path.join(base, 'sym'));
        const core = makeCore(base);
        const r = await run(core, { kind: 'folders', path: '.' });
        expect(r.ok).toBe(true);
        expect(r.entries).toEqual(['sub']);   // .hidden·sym(심링크)·파일 제외
        expect(r.truncated).toBe(false);
    });

    it('folder(폴더 선택) base 재지정 — 스코프 밖 folder 는 거부', async () => {
        fs.writeFileSync(path.join(base, 'sub', 'inner.txt'), 'inner');
        const core = makeCore(base);
        const r = await run(core, { kind: 'read', path: 'inner.txt', folder: 'sub' });
        expect(r).toMatchObject({ ok: true, content: 'inner' });
        await expect(run(core, { kind: 'read', path: 'x', folder: '../..' })).rejects.toThrow(/스코프 밖/);
    });

    it('알 수 없는 kind 는 거부한다 (화이트리스트)', async () => {
        const r = await run(makeCore(base), { kind: 'evil_rpc' });
        expect(r.ok).toBe(false);
        expect(r.error).toContain('지원하지 않는 kind');
    });

    it('BRIDGE_KINDS(서버에 알리는 능력 목록)는 handleExec 가 처리하는 종류와 정확히 같다', () => {
        const src = fs.readFileSync(path.join(__dirname, '..', 'core.ts'), 'utf8');
        const body = src.slice(src.indexOf('switch (m.kind)'));
        const cases = [...body.matchAll(/case '([a-z_A-Z]+)'/g)].map((m) => m[1]);
        // browser 는 능력 목록에 조건부로 들어간다(전용 프로필 + Chrome) — 기본 목록에는 없다
        expect([...cases].sort()).toEqual([...BRIDGE_KINDS, BROWSER_KIND].sort());
    });

    it('전용 프로필을 주지 않으면 브라우저를 알리지도 처리하지도 않는다', async () => {
        const core = makeCore(base);
        // 요청 종류 뒤에 기능 값 — 무시 파일만 남은 작업 폴더를 보존한다(옛 기기 보완 판정에 서버가 쓴다).
        expect(core.capabilities()).toEqual([...BRIDGE_KINDS, WORKTREE_KEEP_IGNORED_CAPABILITY]);
        const r = await run(core, { kind: 'browser', actions: [{ type: 'goto', url: 'https://example.com' }] });
        expect(r.ok).toBe(false);
        expect(r.error).toContain('브라우저를 쓸 수 없습니다');
    });
});
