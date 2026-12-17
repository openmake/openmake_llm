/**
 * RemoteExecutor 테스트 — 경로 정규화·코드 탐색·결과 불명·기기 유실 신호·로컬 브라우저.
 *
 * 로컬 브라우저는 2026-08-23 에 폐기됐다가(구 Electron 앱의 구현) 2026-10-04 에 공용 코어 구현으로 다시 들어왔다
 * (Companion P2). 게이트(LOCAL_BRIDGE_BROWSER_ENABLED)와 기기의 능력 목록이 모두 있어야 쓴다.
 */
import type { WebSocket } from 'ws';
import { RemoteExecutor } from './remote-executor';
import type { TaskExecutor } from '../task-sandbox/executor';
import { getLocalBridgeRegistry } from './registry';
import { LOCAL_BRIDGE } from '../../config/local-bridge';
import { getAuditService } from '../AuditService';
import { BROWSER_USER_STOPPED_ERROR } from './device-errors';
import { getBrowserUserStoppedNotice } from '../../prompts/agent-task-approval';

describe('RemoteExecutor 경로 — 컨테이너 표기(/workspace) 정규화', () => {
    afterEach(() => jest.restoreAllMocks());

    it('판정용 strict 파일 목록은 기기 조회 실패를 빈 목록으로 바꾸지 않는다', async () => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: false, error: 'device unavailable' });
        const ex = new RemoteExecutor('task-1', 'user-1');
        await expect(ex.listWorkspaceFiles(true)).rejects.toThrow('device unavailable');
        await expect(ex.listWorkspaceFiles()).resolves.toEqual([]);
    });

    it('worktree 격리가 없으면 /workspace/… 를 연결 폴더 기준 상대경로로 푼다', async () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: true, content: 'x' });
        const ex = new RemoteExecutor('task-1', 'user-1');
        await ex.readFile('/workspace/calc.py');
        expect(spy).toHaveBeenLastCalledWith('user-1', expect.objectContaining({ kind: 'read', path: 'calc.py' }), undefined, undefined);
        await ex.readFile('./src/a.ts');
        expect(spy).toHaveBeenLastCalledWith('user-1', expect.objectContaining({ kind: 'read', path: 'src/a.ts' }), undefined, undefined);
    });

    it('worktree 격리 중이면 worktree 기준으로 옮긴다 — /workspace 접두가 경로에 섞이지 않는다', async () => {
        jest.replaceProperty(LOCAL_BRIDGE, 'WORKTREE_ENABLED', true);
        jest.spyOn(getLocalBridgeRegistry(), 'getDevice').mockReturnValue({
            userId: 'user-1', deviceId: 'dev-1', label: 'mac · repo', folderName: 'repo', ws: {} as WebSocket, connectedAt: 0,
        });
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'request').mockImplementation(async (_userId, payload) =>
            (payload.kind === 'worktree' ? { ok: true, worktreeRel: '.openmake/worktrees/task-1', branch: 'omk-task/task-1' } : { ok: true, content: 'x' }));
        const ex = new RemoteExecutor('task-1', 'user-1');
        await ex.create();
        await ex.readFile('/workspace/src/a.ts');
        expect(spy).toHaveBeenLastCalledWith('user-1', expect.objectContaining({ kind: 'read', path: '.openmake/worktrees/task-1/src/a.ts' }), undefined, undefined);
        await ex.listDir('/workspace');
        expect(spy).toHaveBeenLastCalledWith('user-1', expect.objectContaining({ kind: 'list', path: '.openmake/worktrees/task-1' }), undefined, undefined);
    });
});

describe('RemoteExecutor detectTestRunner (확인 창 없는 러너 탐지)', () => {
    afterEach(() => jest.restoreAllMocks());

    it('test_runner kind 로 묻고 exec(셸)을 쓰지 않는다', async () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: true, testRunner: 'npm' });
        expect(await new RemoteExecutor('task-1', 'user-1').detectTestRunner()).toBe('npm');
        expect(spy).toHaveBeenCalledWith('user-1', expect.objectContaining({ kind: 'test_runner', path: '.' }), undefined, undefined);
        expect(spy.mock.calls.every(([, payload]) => (payload as { kind: string }).kind !== 'exec')).toBe(true);
    });

    it("러너가 없으면 'none' 을 그대로 돌려준다(셸 프로브로 다시 묻지 않게)", async () => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: true, testRunner: 'none' });
        expect(await new RemoteExecutor('task-1', 'user-1').detectTestRunner()).toBe('none');
    });

    it('구 디바이스(미지원 kind)·실패·모르는 값은 null → 호출측이 셸 프로브로 폴백', async () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: false, error: '지원하지 않는 kind: test_runner' });
        expect(await new RemoteExecutor('task-1', 'user-1').detectTestRunner()).toBeNull();
        spy.mockRejectedValue(new Error('timeout'));
        expect(await new RemoteExecutor('task-1', 'user-1').detectTestRunner()).toBeNull();
        spy.mockResolvedValue({ ok: true, testRunner: 'rm -rf' });
        expect(await new RemoteExecutor('task-1', 'user-1').detectTestRunner()).toBeNull();
    });
});

describe('RemoteExecutor codeNav (읽기 전용 코드 탐색)', () => {
    afterEach(() => jest.restoreAllMocks());

    it('code_nav kind 로 요청하고 결과를 그대로 돌려준다', async () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'request')
            .mockResolvedValue({ ok: true, codeNav: { matches: ['src/a.ts:1:foo'], truncated: true } });
        const r = await new RemoteExecutor('task-1', 'user-1').codeNav({ op: 'grep', pattern: 'foo', path: 'src', glob: '*.ts' });
        expect(r).toEqual({ matches: ['src/a.ts:1:foo'], truncated: true });
        expect(spy).toHaveBeenCalledWith('user-1',
            expect.objectContaining({ kind: 'code_nav', op: 'grep', pattern: 'foo', path: 'src', glob: '*.ts' }),
            undefined, undefined);
    });

    it('exec(셸)을 쓰지 않는다 — 디바이스 승인 창을 띄우지 않는 것이 이 경로의 목적', async () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: true, codeNav: { files: [] } });
        await new RemoteExecutor('task-1', 'user-1').codeNav({ op: 'files' });
        expect(spy.mock.calls.every(([, payload]) => (payload as { kind: string }).kind !== 'exec')).toBe(true);
    });

    it('구 디바이스(미지원 kind)·실패는 null → 호출측이 셸로 폴백', async () => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: false, error: '지원하지 않는 kind: code_nav' });
        expect(await new RemoteExecutor('task-1', 'user-1').codeNav({ op: 'files' })).toBeNull();
    });

    it('codeNav 필드가 없는 응답도 null 로 본다', async () => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: true });
        expect(await new RemoteExecutor('task-1', 'user-1').codeNav({ op: 'grep', pattern: 'x' })).toBeNull();
    });

    it('디바이스가 요청을 거절한 오류는 문구 그대로 error 로 돌려준다(셸 폴백 없음)', async () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'request');
        for (const error of [
            '정규식 판정이 너무 깊어 중단했습니다 (역추적 한도 초과) — 패턴을 단순하게 바꾸세요',
            '정규식이 올바르지 않습니다: unclosed group',
            '지원하지 않는 code_nav op: x',
        ]) {
            spy.mockResolvedValue({ ok: false, error });
            expect(await new RemoteExecutor('task-1', 'user-1').codeNav({ op: 'grep', pattern: '(' })).toEqual({ error });
        }
    });

    it('전달 실패(transport)는 문구가 있어도 null — 지금처럼 셸 경로가 기기 유실을 처리한다', async () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'request');
        for (const transport of ['timeout', 'disconnected', 'no_device', 'send_failed'] as const) {
            spy.mockResolvedValue({ ok: false, transport, error: `전달 실패 ${transport}` });
            expect(await new RemoteExecutor('task-1', 'user-1').codeNav({ op: 'grep', pattern: 'x' })).toBeNull();
        }
    });

    it('서버 능력 검사의 미지원(unsupported)은 null — 능력 목록에 code_nav 가 없는 기기는 셸로 폴백', async () => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({
            ok: false, unsupported: true,
            error: "이 디바이스는 'code_nav' 요청을 지원하지 않습니다 — Companion 또는 CLI 를 업데이트하세요.",
        });
        expect(await new RemoteExecutor('task-1', 'user-1').codeNav({ op: 'grep', pattern: 'x' })).toBeNull();
    });

    it('error 가 없거나 빈 실패 응답은 null', async () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: false });
        expect(await new RemoteExecutor('task-1', 'user-1').codeNav({ op: 'grep', pattern: 'x' })).toBeNull();
        spy.mockResolvedValue({ ok: false, error: '' });
        expect(await new RemoteExecutor('task-1', 'user-1').codeNav({ op: 'grep', pattern: 'x' })).toBeNull();
    });

    it('요청이 던지면 null', async () => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockRejectedValue(new Error('boom'));
        expect(await new RemoteExecutor('task-1', 'user-1').codeNav({ op: 'grep', pattern: 'x' })).toBeNull();
    });
});

describe('RemoteExecutor 브라우저 기본값', () => {
    afterEach(() => jest.restoreAllMocks());

    it('기기가 연결돼 있지 않으면 isBrowserEnabled 는 false 다', () => {
        jest.replaceProperty(LOCAL_BRIDGE, 'BROWSER_ENABLED', true);
        expect(new RemoteExecutor('task-1', 'user-none').isBrowserEnabled).toBe(false);
    });

    it('공유 샌드박스 브라우저는 없다 — 로그인 상태는 기기의 전용 프로필에 남고 브라우저는 runBrowserSpec 으로만 돈다', () => {
        const executor: TaskExecutor = new RemoteExecutor('task-1', 'user-1');
        expect(executor.runBrowserActions).toBeUndefined();
        expect(typeof executor.runBrowserSpec).toBe('function');
    });
});

describe('RemoteExecutor exec — 기기 중단 표식(설계 2026-11-16 §8 F2·§9 N1)', () => {
    afterEach(() => jest.restoreAllMocks());
    const reply = (r: Record<string, unknown>) => jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: true, stdout: '', stderr: '', exitCode: 1, ...r });

    it('timedOut 표식을 ExecResult.timedOut 으로 옮긴다', async () => {
        reply({ timedOut: true, stderr: '[명령이 시간 제한(120초)을 넘어 중단됐습니다 — …]' });
        const r = await new RemoteExecutor('task-1', 'user-1').exec('sleep 130');
        expect(r).toMatchObject({ exitCode: 1, timedOut: true, truncated: false });
        expect(r.outputCapped).toBeUndefined();
        expect(r.stderr).toContain('시간 제한');
    });

    it('stdout 이 짧아도 기기 truncated 표식이면 truncated·outputCapped', async () => {
        reply({ truncated: true, stdout: 'short' });
        const r = await new RemoteExecutor('task-1', 'user-1').exec('yes');
        expect(r).toMatchObject({ exitCode: 1, timedOut: false, truncated: true, outputCapped: true });
    });

    it('표식이 없는 결과(옛 기기)는 지금과 같다 — 서버 상한 초과만 truncated, outputCapped 없음', async () => {
        reply({ stdout: 'x'.repeat(LOCAL_BRIDGE.OUTPUT_CAP + 1) });
        const long = await new RemoteExecutor('task-1', 'user-1').exec('cat big');
        expect(long).toMatchObject({ timedOut: false, truncated: true });
        expect(long.outputCapped).toBeUndefined();
        jest.restoreAllMocks();
        reply({ stdout: 'ok', exitCode: 0 });
        const plain = await new RemoteExecutor('task-1', 'user-1').exec('echo ok');
        expect(plain).toMatchObject({ timedOut: false, truncated: false });
        expect(plain.outputCapped).toBeUndefined();
    });
});

describe('RemoteExecutor 결과 불명 — 보낸 뒤 응답을 못 받은 쓰기·실행', () => {
    afterEach(() => jest.restoreAllMocks());
    const lost = (transport: 'timeout' | 'disconnected') => ({ ok: false, error: '원래 오류 문구', transport });

    it.each(['timeout', 'disconnected'] as const)('exec 가 %s 로 끝나면 결과 불명 안내를 돌려준다', async (transport) => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue(lost(transport));
        const r = await new RemoteExecutor('task-1', 'user-1').exec('npm run deploy');
        expect(r.exitCode).not.toBe(0);
        expect(r.stderr).toContain('결과를 알 수 없습니다');
        expect(r.stderr).toContain('반복하지 마세요');
    });

    it('writeFile·deleteFile 도 결과 불명 안내로 실패한다', async () => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue(lost('disconnected'));
        const ex = new RemoteExecutor('task-1', 'user-1');
        await expect(ex.writeFile('a.txt', 'x')).rejects.toThrow('결과를 알 수 없습니다');
        await expect(ex.deleteFile('a.txt')).rejects.toThrow('결과를 알 수 없습니다');
    });

    it('읽기 계열은 원래 오류 그대로 — 다시 시도해도 된다', async () => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue(lost('timeout'));
        const ex = new RemoteExecutor('task-1', 'user-1');
        await expect(ex.readFile('a.txt')).rejects.toThrow('원래 오류 문구');
        await expect(ex.listDir('.')).rejects.toThrow('원래 오류 문구');
    });

    it('기기에 닿지 않은 실패(no_device·send_failed)는 결과 불명이 아니다', async () => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: false, error: '연결된 로컬 디바이스가 없습니다', transport: 'no_device' });
        const r = await new RemoteExecutor('task-1', 'user-1').exec('ls');
        expect(r.stderr).toContain('연결된 로컬 디바이스가 없습니다');
        expect(r.stderr).not.toContain('결과를 알 수 없습니다');
    });

    it('기기가 직접 돌려준 실패는 그대로 전달한다', async () => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: false, error: '사용자가 명령 실행을 거부했습니다', exitCode: 126 });
        const r = await new RemoteExecutor('task-1', 'user-1').exec('rm -rf x');
        expect(r.stderr).toContain('거부');
    });
});


describe('RemoteExecutor 기기 유실 신호 — 기기 대기 판단용', () => {
    afterEach(() => jest.restoreAllMocks());
    const reply = (r: Record<string, unknown>) => jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue(r as never);

    it('기기에 닿지 않은 실패는 rerunnable, 한 번 읽으면 지워진다', async () => {
        reply({ ok: false, error: 'x', transport: 'no_device' });
        const ex = new RemoteExecutor('task-1', 'user-1');
        await ex.exec('ls');
        expect(ex.consumeDeviceLoss()).toBe('rerunnable');
        expect(ex.consumeDeviceLoss()).toBeNull();
    });

    it('읽기 요청이 보낸 뒤 끊긴 것도 rerunnable — 다시 읽으면 된다', async () => {
        reply({ ok: false, error: 'x', transport: 'disconnected' });
        const ex = new RemoteExecutor('task-1', 'user-1');
        await ex.readFile('a').catch(() => undefined);
        expect(ex.consumeDeviceLoss()).toBe('rerunnable');
    });

    it('쓰기·실행 요청이 보낸 뒤 끊기면 unknown, rerunnable 보다 우선한다', async () => {
        const ex = new RemoteExecutor('task-1', 'user-1');
        reply({ ok: false, error: 'x', transport: 'no_device' });
        await ex.readFile('a').catch(() => undefined);
        jest.restoreAllMocks();
        reply({ ok: false, error: 'x', transport: 'disconnected' });
        await ex.writeFile('a', 'b').catch(() => undefined);
        expect(ex.consumeDeviceLoss()).toBe('unknown');
    });

    it('시간 초과는 기기 유실이 아니다 — 기기는 연결돼 있다', async () => {
        reply({ ok: false, error: 'x', transport: 'timeout' });
        const ex = new RemoteExecutor('task-1', 'user-1');
        await ex.exec('sleep 999');
        expect(ex.consumeDeviceLoss()).toBeNull();
    });

    it('정상 응답·기기가 돌려준 실패는 신호가 없다', async () => {
        reply({ ok: false, error: '파일 없음' });
        const ex = new RemoteExecutor('task-1', 'user-1');
        await ex.readFile('a').catch(() => undefined);
        expect(ex.consumeDeviceLoss()).toBeNull();
    });

    it('기기 대기가 꺼져 있으면 신호를 내지 않는다', async () => {
        jest.replaceProperty(LOCAL_BRIDGE, 'DEVICE_WAIT_ENABLED', false);
        reply({ ok: false, error: 'x', transport: 'no_device' });
        const ex = new RemoteExecutor('task-1', 'user-1');
        await ex.exec('ls');
        expect(ex.consumeDeviceLoss()).toBeNull();
    });
});

describe('RemoteExecutor 로컬 브라우저 (Companion P2)', () => {
    afterEach(() => jest.restoreAllMocks());

    it('게이트가 꺼져 있으면 기기가 지원해도 브라우저를 쓰지 않는다', () => {
        jest.replaceProperty(LOCAL_BRIDGE, 'BROWSER_ENABLED', false);
        jest.spyOn(getLocalBridgeRegistry(), 'supports').mockReturnValue(true);
        expect(new RemoteExecutor('task-1', 'user-1').isBrowserEnabled).toBe(false);
    });

    it('게이트가 켜져 있어도 기기가 browser 를 알리지 않았으면 쓰지 않는다 (구버전 Companion)', () => {
        jest.replaceProperty(LOCAL_BRIDGE, 'BROWSER_ENABLED', true);
        const supports = jest.spyOn(getLocalBridgeRegistry(), 'supports').mockReturnValue(false);
        expect(new RemoteExecutor('task-1', 'user-1', 'dev-9').isBrowserEnabled).toBe(false);
        expect(supports).toHaveBeenCalledWith('user-1', 'dev-9', 'browser');
        supports.mockReturnValue(true);
        expect(new RemoteExecutor('task-1', 'user-1', 'dev-9').isBrowserEnabled).toBe(true);
    });

    it('runBrowserSpec — 액션·사이트 정책·승인 호스트·작업 id 를 싣고, 기기가 알려 준 주소를 다음 판정의 시작점으로 쓴다', async () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({
            ok: true, exitCode: 0, stdout: JSON.stringify({ ok: true, finalUrl: 'https://other.example.net/page', results: [] }),
        });
        const ex = new RemoteExecutor('task-1', 'user-1');
        const actions = [{ type: 'goto', url: 'https://other.example.net/page' }];
        const r = await ex.runBrowserSpec({ actions, approvedHosts: ['other.example.net'] });
        expect(r.exitCode).toBe(0);
        expect(spy).toHaveBeenCalledWith('user-1', expect.objectContaining({
            kind: 'browser', actions, approvedHosts: ['other.example.net'], taskId: 'task-1', sitePolicy: { allow: [], deny: [] },
        }), LOCAL_BRIDGE.BROWSER_TIMEOUT_MS, undefined);
        // 다음 호출 — goto 없이 쓰기만 와도 마지막 주소(목록 밖)로 판정한다
        const plan = await ex.planBrowserSitePolicy([{ type: 'fill', selector: '#a', text: 'x' }]);
        expect(plan.offListWrites).toEqual([expect.objectContaining({ host: 'other.example.net' })]);
    });

    it('쓰기가 든 브라우저 요청이 보낸 뒤 끊기면 결과 불명, 읽기만 든 요청은 일반 오류', async () => {
        jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: false, error: '원래 오류', transport: 'disconnected' });
        const ex = new RemoteExecutor('task-1', 'user-1');
        const write = await ex.runBrowserSpec({ actions: [{ type: 'click', selector: '#pay' }], approvedHosts: [] });
        expect(write.stderr).toContain('결과를 알 수 없습니다');
        expect(ex.consumeDeviceLoss()).toBe('unknown');
        const read = await ex.runBrowserSpec({ actions: [{ type: 'extractText' }], approvedHosts: [] });
        expect(read.stderr).toContain('원래 오류');
        expect(ex.consumeDeviceLoss()).toBe('rerunnable');
    });

    describe('실행 폴더(folder) — 격리 중이면 browser 만 worktree 기준', () => {
        const okBrowser = { ok: true, exitCode: 0, stdout: JSON.stringify({ ok: true, results: [] }) };
        /** worktree add 에 worktreeRel 을 돌려주는(또는 격리 실패) 기기를 흉내 내고 create() 까지 마친 실행기. */
        const setup = async (worktreeRel: string | null, folderRel?: string) => {
            jest.replaceProperty(LOCAL_BRIDGE, 'WORKTREE_ENABLED', true);
            // 새 기기(무시 파일 보존을 안다) — 옛 기기의 remove 생략(K6)은 worktree.test.ts 가 본다.
            jest.spyOn(getLocalBridgeRegistry(), 'getDevice').mockReturnValue({
                userId: 'user-1', deviceId: 'dev-1', label: 'mac · repo', folderName: 'repo', ws: {} as WebSocket, connectedAt: 0,
                capabilities: new Set(['worktree_keep_ignored']),
            });
            const spy = jest.spyOn(getLocalBridgeRegistry(), 'request').mockImplementation(async (_userId, payload) => {
                if (payload.kind === 'worktree' && payload.op === 'add') {
                    return worktreeRel ? { ok: true, worktreeRel, branch: 'omk-task/task-1' } : { ok: false, error: 'git 레포가 아닙니다' };
                }
                if (payload.kind === 'worktree') return { ok: true, kept: false };
                return payload.kind === 'browser' ? okBrowser : { ok: true, content: 'x', stdout: '', exitCode: 0 };
            });
            const ex = new RemoteExecutor('task-1', 'user-1', undefined, folderRel);
            await ex.create();
            return { ex, spy };
        };
        const folderOf = (spy: jest.SpyInstance, kind: string, op?: string): unknown[] => spy.mock.calls
            .map(([, p]) => p as { kind: string; op?: string; folder?: string })
            .filter((p) => p.kind === kind && (op === undefined || p.op === op))
            .map((p) => p.folder);

        it('격리 중이면 browser 요청의 folder 가 worktree 다', async () => {
            const { ex, spy } = await setup('.openmake/worktrees/task-1');
            await ex.runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
            expect(folderOf(spy, 'browser')).toEqual(['.openmake/worktrees/task-1']);
        });

        it('폴더 선택 + 격리면 folderRel/worktreeRel 로 합성한다(레포 하위 폴더의 접미도 그대로)', async () => {
            const a = await setup('.openmake/worktrees/task-1', 'sub');
            await a.ex.runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
            expect(folderOf(a.spy, 'browser')).toEqual(['sub/.openmake/worktrees/task-1']);
            jest.restoreAllMocks();
            const b = await setup('.openmake/worktrees/task-1/pkg', 'pkg');
            await b.ex.runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
            expect(folderOf(b.spy, 'browser')).toEqual(['pkg/.openmake/worktrees/task-1/pkg']);
        });

        it('격리가 없으면 지금과 같다 — 루트면 folder 없음, 폴더 선택이면 folderRel', async () => {
            const a = await setup(null);
            await a.ex.runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
            expect(folderOf(a.spy, 'browser')).toEqual([undefined]);
            jest.restoreAllMocks();
            const b = await setup(null, 'sub');
            await b.ex.runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
            expect(folderOf(b.spy, 'browser')).toEqual(['sub']);
        });

        it.each([undefined, 'sub'])('격리 중에도 exec·read·write·list·delete·worktree(diff·remove)·task_end 의 folder 는 그대로다 (folderRel=%s)', async (folderRel) => {
            const { ex, spy } = await setup('.openmake/worktrees/task-1', folderRel);
            await ex.exec('ls');
            await ex.readFile('a.txt');
            await ex.writeFile('b.txt', 'y');
            await ex.listDir('.');
            await ex.deleteFile('b.txt');
            await ex.captureDiff();
            await ex.cleanup();
            for (const [kind, op] of [['exec'], ['read'], ['write'], ['list'], ['delete'], ['worktree', 'add'], ['worktree', 'diff'], ['worktree', 'remove'], ['task_end']] as const) {
                expect(folderOf(spy, kind, op)).toEqual([folderRel]);
            }
        });
    });

    it('샌드박스 브라우저 경로(runBrowserActions)가 없어 브리지 요청이 그 길로 나가지 않는다', () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'request');
        expect('runBrowserActions' in new RemoteExecutor('task-1', 'user-1')).toBe(false);
        expect(spy).not.toHaveBeenCalled();
    });
});

describe('RemoteExecutor 브라우저 넘겨받기 신호 — 넘겨받기 주차 판단용', () => {
    beforeEach(() => jest.spyOn(getAuditService(), 'logAudit').mockResolvedValue(undefined)); // 넘겨받기 거절은 감사 기록도 남긴다 — DB 에 닿지 않게
    afterEach(() => jest.restoreAllMocks());
    const reply = (r: Record<string, unknown>) => jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue(r as never);
    const userControlResult = { ok: true, stdout: JSON.stringify({ ok: false, results: [], error: 'x', userControl: true }), exitCode: 1, userControl: true };

    it('기기가 넘겨받기 표식을 실어 돌려주면 browser_takeover — 한 번 읽으면 지워진다', async () => {
        jest.replaceProperty(LOCAL_BRIDGE, 'TAKEOVER_PARK_ENABLED', true);
        reply(userControlResult);
        const ex = new RemoteExecutor('task-1', 'user-1');
        await ex.runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
        expect(ex.consumeDeviceLoss()).toBe('browser_takeover');
        expect(ex.consumeDeviceLoss()).toBeNull();
    });

    it('게이트가 꺼져 있으면 종전대로 오류 결과만 돌려준다', async () => {
        jest.replaceProperty(LOCAL_BRIDGE, 'TAKEOVER_PARK_ENABLED', false);
        reply(userControlResult);
        const ex = new RemoteExecutor('task-1', 'user-1');
        await ex.runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
        expect(ex.consumeDeviceLoss()).toBeNull();
    });

    it('표식이 없는 구버전 기기의 거절은 주차 신호가 아니다', async () => {
        jest.replaceProperty(LOCAL_BRIDGE, 'TAKEOVER_PARK_ENABLED', true);
        reply({ ok: true, stdout: JSON.stringify({ ok: false, results: [], error: '사용자가 브라우저를 직접 조작하는 중' }), exitCode: 1 });
        const ex = new RemoteExecutor('task-1', 'user-1');
        await ex.runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
        expect(ex.consumeDeviceLoss()).toBeNull();
    });
});

describe('RemoteExecutor 브라우저 사용자 중지 — 재시도하지 말라는 안내', () => {
    afterEach(() => jest.restoreAllMocks());
    const reply = (r: Record<string, unknown>) => jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue(r as never);
    const stopped = (body: Record<string, unknown>) => ({ ok: true, exitCode: 1, stdout: JSON.stringify({ ok: false, finalUrl: 'https://a.example.com/', ...body }) });

    it.each([
        ['액션 결과', { results: [{ i: 0, type: 'goto', ok: false, error: BROWSER_USER_STOPPED_ERROR }] }],
        ['흐름 오류', { results: [], error: BROWSER_USER_STOPPED_ERROR }],
    ])('중지 결과(%s)에는 안내가 붙고 stdout(JSON)은 그대로다', async (_n, body) => {
        reply(stopped(body));
        const ex = new RemoteExecutor('task-1', 'user-1');
        const r = await ex.runBrowserSpec({ actions: [{ type: 'goto', url: 'https://a.example.com/' }], approvedHosts: [] });
        expect(r.stderr).toContain(getBrowserUserStoppedNotice());
        expect(() => JSON.parse(r.stdout)).not.toThrow();
    });

    it('일반 오류·넘겨받기 거절·성공에는 붙지 않는다', async () => {
        const ex = new RemoteExecutor('task-1', 'user-1');
        reply(stopped({ results: [{ i: 0, type: 'click', ok: false, error: '요소를 찾지 못했습니다: #a' }] }));
        expect((await ex.runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] })).stderr).not.toContain(getBrowserUserStoppedNotice());
        jest.spyOn(getAuditService(), 'logAudit').mockResolvedValue(undefined);
        reply({ ...stopped({ results: [], error: '사용자가 브라우저를 직접 조작하는 중이라 실행하지 않았습니다.', userControl: true }), userControl: true });
        expect((await ex.runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] })).stderr).not.toContain(getBrowserUserStoppedNotice());
        reply({ ok: true, exitCode: 0, stdout: JSON.stringify({ ok: true, results: [] }) });
        expect((await ex.runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] })).stderr).toBe('');
    });
});

describe('RemoteExecutor 브라우저 정책 차단 감사 기록 (local_bridge.browser_policy_block)', () => {
    afterEach(() => jest.restoreAllMocks());
    const reply = (r: Record<string, unknown>) => jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue(r as never);
    const device = () => jest.spyOn(getLocalBridgeRegistry(), 'getDevice').mockReturnValue({
        userId: 'user-1', deviceId: 'dev-1', label: 'mac · repo', folderName: 'repo', ws: {} as WebSocket, connectedAt: 0,
    });
    const audit = () => jest.spyOn(getAuditService(), 'logAudit').mockResolvedValue(undefined);
    const blockedStdout = JSON.stringify({ ok: false, finalUrl: 'https://news.example.com/path?secret=1', results: [{ i: 0, type: 'fill', ok: false, error: '사이트 정책' }] });

    it('기기가 막은 호출을 작업·사용자·기기·호스트·동작·거절 종류로 한 번 남긴다 — 주소 전체·입력 내용은 싣지 않는다', async () => {
        device();
        const spy = audit();
        reply({ ok: true, exitCode: 1, stdout: blockedStdout, policyBlock: { kind: 'site_off_list', host: 'news.example.com', action: 'fill' } });
        const r = await new RemoteExecutor('task-1', 'user-1').runBrowserSpec({ actions: [{ type: 'fill', selector: '#q', text: '비밀 자료' }], approvedHosts: [] });
        expect(r.exitCode).toBe(1);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenCalledWith({
            action: 'local_bridge.browser_policy_block',
            userId: 'user-1',
            resourceType: 'agent_task',
            resourceId: 'task-1',
            details: { taskId: 'task-1', deviceId: 'dev-1', host: 'news.example.com', actionType: 'fill', kind: 'site_off_list' },
        });
        const written = JSON.stringify(spy.mock.calls[0][0]);
        expect(written).not.toContain('secret');
        expect(written).not.toContain('비밀 자료');
    });

    it('거부 목록·이동 불가 주소도 같은 사건으로 남는다', async () => {
        device();
        const spy = audit();
        reply({ ok: true, exitCode: 1, stdout: blockedStdout, policyBlock: { kind: 'site_denied', host: 'pay.example.com', action: 'click' } });
        await new RemoteExecutor('task-1', 'user-1').runBrowserSpec({ actions: [{ type: 'click', selector: '#pay' }], approvedHosts: [] });
        reply({ ok: true, exitCode: 1, stdout: blockedStdout, policyBlock: { kind: 'blocked_url', host: null, action: 'goto' } });
        await new RemoteExecutor('task-1', 'user-1').runBrowserSpec({ actions: [{ type: 'goto', url: 'file:///etc/hosts' }], approvedHosts: [] });
        expect(spy.mock.calls.map(([c]) => (c.details as { kind: string }).kind)).toEqual(['site_denied', 'blocked_url']);
        expect((spy.mock.calls[1][0].details as { host: unknown }).host).toBeNull();
    });

    it('사용자 제어 거절 — 표식이 있으면 한 번만, 표식 없이 userControl 만 실은 기기(#1165)도 user_control 로 한 번', async () => {
        device();
        const spy = audit();
        reply({ ok: true, exitCode: 1, stdout: '{}', userControl: true, policyBlock: { kind: 'user_control', host: null, action: 'snapshot' } });
        await new RemoteExecutor('task-1', 'user-1').runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
        reply({ ok: true, exitCode: 1, stdout: '{}', userControl: true });
        await new RemoteExecutor('task-1', 'user-1').runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
        expect(spy).toHaveBeenCalledTimes(2);
        expect(spy.mock.calls.map(([c]) => c.details)).toEqual([
            { taskId: 'task-1', deviceId: 'dev-1', host: null, actionType: 'snapshot', kind: 'user_control' },
            { taskId: 'task-1', deviceId: 'dev-1', host: null, actionType: null, kind: 'user_control' },
        ]);
    });

    it('표식 없는 구버전 기기의 정책 거절·성공·전송 실패는 남기지 않는다', async () => {
        device();
        const spy = audit();
        reply({ ok: true, exitCode: 1, stdout: blockedStdout });
        await new RemoteExecutor('task-1', 'user-1').runBrowserSpec({ actions: [{ type: 'fill', selector: '#q', text: 'x' }], approvedHosts: [] });
        reply({ ok: true, exitCode: 0, stdout: JSON.stringify({ ok: true, results: [] }) });
        await new RemoteExecutor('task-1', 'user-1').runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
        reply({ ok: false, error: 'x', transport: 'timeout' });
        await new RemoteExecutor('task-1', 'user-1').runBrowserSpec({ actions: [{ type: 'snapshot' }], approvedHosts: [] });
        expect(spy).not.toHaveBeenCalled();
    });

    it('형태가 어긋난 표식은 믿지 않는다 — 모르는 종류는 남기지 않고, 호스트·동작은 문자열·길이를 확인한다', async () => {
        device();
        const spy = audit();
        reply({ ok: true, exitCode: 1, stdout: '{}', policyBlock: { kind: 'drop_table', host: 'a.com', action: 'fill' } });
        await new RemoteExecutor('task-1', 'user-1').runBrowserSpec({ actions: [{ type: 'fill' }], approvedHosts: [] });
        expect(spy).not.toHaveBeenCalled();
        reply({ ok: true, exitCode: 1, stdout: '{}', policyBlock: { kind: 'site_off_list', host: 'h'.repeat(1000), action: { x: 1 } } });
        await new RemoteExecutor('task-1', 'user-1').runBrowserSpec({ actions: [{ type: 'fill' }], approvedHosts: [] });
        const details = spy.mock.calls[0][0].details as { host: string; actionType: unknown };
        expect(details.host.length).toBeLessThanOrEqual(253);
        expect(details.actionType).toBeNull();
    });

    it('감사 기록이 실패해도 도구 결과는 그대로 돌려준다(fail-open)', async () => {
        device();
        jest.spyOn(getAuditService(), 'logAudit').mockRejectedValue(new Error('db down'));
        reply({ ok: true, exitCode: 1, stdout: blockedStdout, policyBlock: { kind: 'site_off_list', host: 'news.example.com', action: 'fill' } });
        const r = await new RemoteExecutor('task-1', 'user-1').runBrowserSpec({ actions: [{ type: 'fill' }], approvedHosts: [] });
        expect(r.exitCode).toBe(1);
    });
});
