/**
 * 공유 브라우저의 중간 실패 복구 — init·resume 이 닿지 않은 뒤의 다음 호출, run 거절, 조회 간격, 같은 id·다른 액션, 겹친 소유 번호.
 * 실제 호출 기록(임시 PostgreSQL) + 데몬 규칙을 흉내 낸 대역. 필요: TEST_DATABASE_URL.
 */
// 결과 주소 검사가 DNS 를 부르지 않게 시험 주소만 연다
process.env.SSRF_ALLOWED_HOSTS = '127.0.0.1:8090';
jest.mock('../../../config/agent-task-browser-web', () => {
    const actual = jest.requireActual('../../../config/agent-task-browser-web');
    return {
        ...actual,
        BROWSER_CALL: { ...actual.BROWSER_CALL, CAPACITY_WAIT_MS: 300, CONTROL_WAIT_MS: 1500, CALL_TIMEOUT_MS: 2500, CANCEL_GRACE_MS: 500, POLL_MS: 100, TAKEOVER_PAUSE_WAIT_MS: 100 },
    };
});

import { createDaemonDouble, LOST } from '../../helpers/browser-daemon-double';
import { browserSchema, runCall, settle, statuses, type Action } from '../../helpers/shared-browser-db';
import { resetBrowserSlotsForTest, SharedBrowserSession } from '../../../services/task-sandbox/browser-session-service';
import {
    continueBrowserTakeover, releaseBrowser, sendBrowserInput, takeOverBrowser, type HandoverPorts,
} from '../../../services/task-sandbox/browser-handover';
import { BROWSER_SPEC_MISMATCH_MESSAGE } from '../../../prompts/agent-task-browser-session';
import { hashBrowserSpec } from '../../../utils/browser-call-rules';

const connectionString = process.env.TEST_DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;
const db = browserSchema(connectionString ?? 'postgres://unused');
const { repo, plan, newTask } = db;
const goto = (path: string): Action => ({ type: 'goto', url: `http://127.0.0.1:8090${path}` });
const click = (selector: string): Action => ({ type: 'click', selector });

beforeAll(async () => { if (connectionString) await db.create(); });
afterAll(async () => { if (connectionString) await db.drop(); });
beforeEach(() => resetBrowserSlotsForTest());

type Double = ReturnType<typeof createDaemonDouble>;
const sessionOf = (taskId: string, d: Double) => new SharedBrowserSession(taskId, { repo, daemon: d.port });
const portsOf = (d: Double): HandoverPorts => ({ repo, ...d.port });

describeDb('init 이 실패한 뒤', () => {
    it('에이전트의 다음 호출이 init 을 다시 보내고 실행한다 — 같은 instance 라고 건너뛰지 않는다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble({ intercept: (c) => (c.op === 'init' ? LOST : undefined) });
        const session = sessionOf(taskId, d);
        const [first, second] = await plan(taskId, 2);
        const failed = await runCall(session, first, [goto('/a'), click('#x')]);
        expect(failed.notRun).toBe(true);
        expect((await repo.getSession(taskId))!.instance_id).toBe(d.state.instanceId);
        d.setIntercept(undefined);
        const r = await runCall(session, second, [goto('/a'), click('#x')]);
        expect(statuses(r)).toEqual(['done', 'done']);
        expect(d.state.executed).toEqual([second]);
        expect(await repo.listUnresolved(taskId)).toEqual([]);
    });

    it('다시 연 브라우저의 init 이 실패했으면, 나중에 성공한 호출에 새로 열렸다고 알린다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble();
        const session = sessionOf(taskId, d);
        const [a] = await plan(taskId);
        await settle(await runCall(session, a, [goto('/a')]));
        d.kill();
        d.setIntercept((c) => (c.op === 'init' ? LOST : undefined));
        const [b, c] = await plan(taskId, 2);
        expect((await runCall(session, b, [goto('/b')])).notRun).toBe(true);
        d.setIntercept(undefined);
        const r = await runCall(session, c, [goto('/b')]);
        expect(statuses(r)).toEqual(['done']);
        expect(r.text).toContain('브라우저를 새로 열었습니다');
    });

    it('넘겨받기도 다음 확인에서 init 을 다시 보내고, 사용자 제어가 되면 입력이 들어간다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble({ intercept: (c) => (c.op === 'init' ? LOST : undefined) });
        expect((await takeOverBrowser(taskId, {}, portsOf(d))).kind).toBe('failed');
        d.setIntercept(undefined);
        const out = await continueBrowserTakeover(taskId, portsOf(d));
        expect(out).toMatchObject({ kind: 'ok', view: { control: 'user' } });
        expect(await sendBrowserInput(taskId, 1, { op: 'type', text: '가' }, portsOf(d))).toMatchObject({ kind: 'reply', ok: true });
    });

    it('run 이 not_initialized 로 거절되면 실행된 적 없는 쓰기를 결과 불명으로 닫지 않는다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble();
        const session = sessionOf(taskId, d);
        const [a] = await plan(taskId);
        await settle(await runCall(session, a, [goto('/a')]));
        // ping 뒤·run 앞에 데몬이 초기화를 잃었다
        d.setIntercept((c, _f, s) => { if (c.op === 'run') s.initialized = false; return undefined; });
        const [id] = await plan(taskId);
        const startedAt = Date.now();
        const r = await runCall(session, id, [click('#x')]);
        expect(r.notRun).toBe(true);
        expect(r.payload?.notRunReason).toBe('record_failed');
        expect(await repo.getCall(taskId, id)).toMatchObject({ state: 'not_run', reason: 'record_failed', unresolved: false });
        expect(Date.now() - startedAt).toBeLessThan(1500);
        d.setIntercept(undefined);
        const [next] = await plan(taskId);
        expect(statuses(await runCall(session, next, [click('#x')]))).toEqual(['done']);
    });
});

describeDb('돌려주기의 resume 이 닿지 않은 뒤', () => {
    it('다음 호출이 resume 을 보내고 실행한다 — 멈춘 데몬에서 상한까지 기다리지 않는다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble();
        const session = sessionOf(taskId, d);
        const [a] = await plan(taskId);
        await settle(await runCall(session, a, [goto('/a')]));
        await takeOverBrowser(taskId, {}, portsOf(d));
        d.setIntercept((c) => (c.op === 'resume' ? LOST : undefined));
        expect(await releaseBrowser(taskId, 2, portsOf(d))).toBe('released');
        expect(d.state.paused).toBe(true);
        d.setIntercept(undefined);
        await repo.recordObservation(taskId, (await repo.getSession(taskId))!);
        const [id] = await plan(taskId);
        const startedAt = Date.now();
        const r = await runCall(session, id, [click('#x')]);
        expect(statuses(r)).toEqual(['done']);
        expect(Date.now() - startedAt).toBeLessThan(1500);
        expect(d.state.paused).toBe(false);
    });

    it('인계를 취소한 뒤 늦게 닿은 pause 는 서버가 resume 으로 푼다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble();
        const session = sessionOf(taskId, d);
        const [a] = await plan(taskId);
        await settle(await runCall(session, a, [goto('/a')]));
        // pause 가 데몬에 닿기 직전에 사용자가 인계를 취소했다
        d.setIntercept(async (c) => {
            if (c.op !== 'pause') return undefined;
            d.setIntercept(undefined);
            expect(await releaseBrowser(taskId, 2, portsOf(d))).toBe('cancelled');
            return undefined;
        });
        const out = await takeOverBrowser(taskId, {}, portsOf(d));
        expect(out).toMatchObject({ kind: 'ok', view: { control: 'agent', epoch: 2 } });
        expect(d.state.paused).toBe(false);
    });
});

describeDb('결과 조회', () => {
    it('missing 이 이어지면 쉬어 가며 조회한다 — 쉬지 않고 되풀이하지 않는다', async () => {
        const taskId = await newTask();
        // run 이 거듭 유실돼 데몬은 missing 만 답한다(조회는 기다리지 않고 바로 돌아온다)
        let lost = 0;
        const d = createDaemonDouble({ intercept: (c) => (c.op === 'run' && ++lost <= 5 ? LOST : undefined) });
        const [id] = await plan(taskId);
        const startedAt = Date.now();
        const r = await runCall(sessionOf(taskId, d), id, [goto('/a')]);
        expect(statuses(r)).toEqual(['done']);
        expect(Date.now() - startedAt).toBeGreaterThanOrEqual(4 * 100);
    });

    it('전송 실패가 이어져도 상한까지 쉬어 가며 조회한다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble({ intercept: (c) => (c.op === 'result' || c.op === 'cancel' ? LOST : undefined) });
        const [id] = await plan(taskId);
        await runCall(sessionOf(taskId, d), id, [goto('/a')]);
        // 상한 2.5초 + 취소 뒤 0.5초, 간격 0.1초 — 쉬지 않으면 수천 번이 된다
        expect(d.state.attempts.filter((op) => op === 'result').length).toBeLessThan(45);
        expect((await repo.getCall(taskId, id))!.state).toBe('failed');
    });

    it('취소한 뒤에는 데몬이 받은 적 없는 run 을 다시 보내지 않는다 — 취소가 실행을 일으키지 않는다', async () => {
        const taskId = await newTask();
        const ac = new AbortController();
        const d = createDaemonDouble({ intercept: (c) => {
            if (c.op !== 'run' || ac.signal.aborted) return undefined;
            ac.abort();
            return LOST;
        } });
        const [id] = await plan(taskId);
        await runCall(sessionOf(taskId, d), id, [goto('/a'), click('#x')], { signal: ac.signal });
        expect(d.state.ops).toContain('cancel');
        expect(d.state.executed).toEqual([]);
        // 첫 run 이 늦게라도 닿을 수 있어 미실행으로 단정하지 않는다
        expect(await repo.getCall(taskId, id)).toMatchObject({ state: 'unknown', unresolved: true });
    });

    it('ack 전에 같은 id 로 다른 액션이 들어오면 앞 결과를 주지 않고 오류로 끝낸다 — 데몬에 묻지도 않는다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble();
        const session = sessionOf(taskId, d);
        const [id] = await plan(taskId);
        const actions = [goto('/a'), click('#x')];
        expect(statuses(await runCall(session, id, actions))).toEqual(['done', 'done']);
        const asked = d.state.attempts.length;
        const other = await runCall(session, id, [goto('/form')]);
        expect(other.text).toContain(BROWSER_SPEC_MISMATCH_MESSAGE);
        expect(other.payload).toBeNull();
        expect(d.state.attempts).toHaveLength(asked);
        expect(d.state.executed).toEqual([id]);
        expect((await repo.getCall(taskId, id))!.spec_hash).toBe(hashBrowserSpec({ actions }));
        // 같은 액션이면 저장된 결과를 다시 받는다
        expect(statuses(await runCall(session, id, actions))).toEqual(['done', 'done']);
    });
});

describeDb('소유 번호·세대가 겹쳐 바뀔 때', () => {
    it('돌려주기 도중 에이전트가 소유 번호를 올려도 세대가 같으면 다시 읽어 돌려준다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble();
        await takeOverBrowser(taskId, {}, portsOf(d));
        let bumped = false;
        const racing: HandoverPorts = {
            ...portsOf(d),
            repo: Object.assign(Object.create(repo) as typeof repo, {
                release: async (t: string, fence: { epoch: number; owner_generation: string }) => {
                    if (!bumped) { bumped = true; await repo.claimOwner(taskId, fence.owner_generation); }
                    return repo.release(t, fence);
                },
            }),
        };
        expect(await releaseBrowser(taskId, 1, racing)).toBe('released');
        expect(await repo.getSession(taskId)).toMatchObject({ control: 'agent', released_epoch: 1 });
        // 다른 세대는 다시 해도 충돌이다
        expect(await releaseBrowser(taskId, 7, portsOf(d))).toBe('conflict');
    });

    it('에이전트의 init 이 stale_epoch 로 거절되면 실패가 아니라 경합이다 — 세션을 다시 읽어 사용자 제어로 다룬다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble();
        // 에이전트가 init 을 보내기 직전에 사용자가 넘겨받아 세대를 올리고 데몬을 멈췄다
        d.setIntercept(async (c, fence) => {
            if (c.op !== 'init' || fence.epoch !== 1) return undefined;
            d.setIntercept(undefined);
            await takeOverBrowser(taskId, {}, portsOf(d));
            return undefined;
        });
        const [id] = await plan(taskId);
        const r = await runCall(sessionOf(taskId, d), id, [goto('/a'), click('#x')]);
        expect(r.payload?.notRunReason).toBe('user_control');
        expect(await repo.getCall(taskId, id)).toMatchObject({ state: 'not_run', reason: 'user_control' });
    });

    it('넘겨받기를 시작하는 순간 소유 번호가 올라가도 넘겨받는다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble();
        const [a] = await plan(taskId);
        await settle(await runCall(sessionOf(taskId, d), a, [goto('/a')]));
        let bumped = false;
        const racing: HandoverPorts = {
            ...portsOf(d),
            repo: Object.assign(Object.create(repo) as typeof repo, {
                beginTakeover: async (t: string, fence: { epoch: number; owner_generation: string }) => {
                    if (!bumped) { bumped = true; await repo.claimOwner(taskId, fence.owner_generation); }
                    return repo.beginTakeover(t, fence);
                },
            }),
        };
        expect(await takeOverBrowser(taskId, {}, racing)).toMatchObject({ kind: 'ok', view: { control: 'user', epoch: 2 } });
    });
});

describeDb('끝나지 않은 호출 대조', () => {
    it('이전 서버가 선점만 하고 보내지 못한 호출은 미실행으로 닫는다 — 결과 불명으로도, running 으로도 남기지 않는다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble();
        const [a] = await plan(taskId);
        await settle(await runCall(sessionOf(taskId, d), a, [goto('/a')]));
        const row = (await repo.getSession(taskId))!;
        const [orphan] = await plan(taskId);
        const spec = { actions: [click('#x')] };
        expect(await repo.startCall({ taskId, callId: orphan, epoch: row.epoch, owner_generation: row.owner_generation, instanceId: row.instance_id!, specHash: hashBrowserSpec(spec), firstAction: spec.actions[0], hasWrite: true })).toBe('started');
        const [next] = await plan(taskId);
        expect(statuses(await runCall(sessionOf(taskId, d), next, [click('#y')]))).toEqual(['done']);
        expect(await repo.getCall(taskId, orphan)).toMatchObject({ state: 'not_run', unresolved: false });
        expect(d.state.executed).toEqual([a, next]);
    });
});

describeDb('반환과 사용자 입력(고칠 것 4)', () => {
    it('반환은 이미 보낸 입력이 데몬에서 끝난 뒤에 확정된다 — resume 을 잃어도 늦은 입력이 반환 뒤에 실행되지 않는다', async () => {
        const taskId = await newTask();
        const d = createDaemonDouble({ intercept: (c) => (c.op === 'resume' ? LOST : undefined) });
        let open!: () => void;
        const gate = new Promise<void>((resolve) => { open = resolve; });
        let inFlight = false;
        let released = false;
        let inputAfterRelease: boolean | undefined;
        const ports: HandoverPorts = {
            ...portsOf(d),
            send: async (t, fence, command) => {
                if (command.op === 'input') { inFlight = true; await gate; inputAfterRelease = released; }
                return d.port.send(t, fence, command);
            },
        };
        const took = await takeOverBrowser(taskId, {}, ports);
        if (took.kind !== 'ok') throw new Error('넘겨받기 실패');
        const typing = sendBrowserInput(taskId, took.view.epoch, { op: 'type', text: '가' }, ports);
        while (!inFlight) await new Promise((resolve) => setTimeout(resolve, 10));
        const releasing = releaseBrowser(taskId, took.view.epoch, ports).then((r) => { released = true; return r; });
        await new Promise((resolve) => setTimeout(resolve, 150));
        open();
        expect(await typing).toMatchObject({ kind: 'reply', ok: true });
        expect(await releasing).toBe('released');
        expect(inputAfterRelease).toBe(false);
        expect(d.state.inputs).toHaveLength(1);
        // 반환 뒤의 입력은 데몬에 닿지 않는다
        expect(await sendBrowserInput(taskId, took.view.epoch, { op: 'type', text: '나' }, ports)).toEqual({ kind: 'conflict' });
        expect(d.state.inputs).toHaveLength(1);
    });
});
