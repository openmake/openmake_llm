/**
 * 공유 브라우저 실행 흐름(단위 C) — 임시 PostgreSQL 의 실제 호출 기록과 함께.
 *   - 데몬 대역: 실행하지 않는 판정(행 없음·체크포인트 없음), ack·화면 본 세대 시점, 같은 호출 재진입.
 *   - 실제 데몬(OMK_BROWSER_LIVE_TEST=1): 로컬 이미지 + 저장소의 .mjs 를 붙여 chromium 으로 인계·재개·취소를 확인한다.
 * 컨테이너 이름은 omk-test-browser-*, 끝나면 지운다. 필요: TEST_DATABASE_URL, (실제 데몬) DOCKER_CONTEXT=<로컬 시험용 context>.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import request from 'supertest';
import { Client, Pool } from 'pg';

// docker context 는 명령줄에서 준다(DOCKER_CONTEXT=…) — 시험 안에서 바꾼 process.env 는 서버 코드가 띄우는 docker CLI 에 닿지 않는다
// 시험 사이트(데몬과 같은 컨테이너 안 127.0.0.1:8090)만 목적지 검사의 예외로 연다
process.env.SSRF_ALLOWED_HOSTS = '127.0.0.1:8090';

jest.mock('../../../config/agent-task-browser-web', () => {
    const actual = jest.requireActual('../../../config/agent-task-browser-web');
    return {
        ...actual,
        BROWSER_CALL: { ...actual.BROWSER_CALL, CAPACITY_WAIT_MS: 300, CONTROL_WAIT_MS: 1500, CALL_TIMEOUT_MS: 30_000, CANCEL_GRACE_MS: 20_000, POLL_MS: 100, TAKEOVER_PAUSE_WAIT_MS: 500 },
        BROWSER_DAEMON: { ...actual.BROWSER_DAEMON, CONTAINER_PREFIX: 'omk-test-browser-' },
    };
});

// HTTP 시험도 같은 임시 스키마와 격리된 데몬을 쓴다. 작업 소유자와 설정만 고정한다.
jest.mock('../../../data/models/unified-database', () => ({
    getPool: () => pool,
    getUnifiedDatabase: () => ({
        getAgentTask: async (id: string) => ({ id, user_id: 'u1', status: 'running', executor: 'sandbox', workspace_path: __dirname }),
    }),
}));
jest.mock('../../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn() }) }));
jest.mock('../../../config/task-sandbox', () => {
    const actual = jest.requireActual('../../../config/task-sandbox');
    return { ...actual, getTaskSandboxConfig: () => ({ ...actual.getTaskSandboxConfig(), enabled: true, browserEnabled: true, browserPersist: false }) };
});
import * as daemonClient from '../../../services/task-sandbox/browser-daemon-client';
import { browserSessionRouter } from '../../../routes/agent-task-browser-session.routes';
import { answerHandoffQuestion } from '../../../services/task-sandbox/browser-handoff-answer';
import { AgentTaskApprovalRepository } from '../../../data/repositories/agent-task-approval-repository';
import { AgentTaskBrowserRepository } from '../../../data/repositories/agent-task-browser-repository';
import { SharedBrowserSession, resetBrowserSlotsForTest, type BrowserDaemonPort } from '../../../services/task-sandbox/browser-session-service';
import {
    BrowserFrameHubs, frameVisibleTo, type BrowserHubEvent, type BrowserStreamSession,
} from '../../../services/task-sandbox/browser-frame-hub';
import { openBrowserStream, type BrowserStreamSink } from '../../../services/task-sandbox/browser-stream-connection';
import { runBrowserActions, type UnresolvedWriteGate } from '../../../services/task-sandbox/browser-call-runner';
import { sendBrowserDaemonCommand, type BrowserDaemonOutcome } from '../../../services/task-sandbox/browser-daemon-client';
import { takeOverBrowser, continueBrowserTakeover, releaseBrowser, sendBrowserInput, type HandoverPorts } from '../../../services/task-sandbox/browser-handover';
import { BROWSER_STREAM } from '../../../config/agent-task-live-view';
import { newBrowserCallId } from '../../../services/agent-task/browser-turn';
import { AGENT_TASK_SHUTDOWN_ABORT } from '../../../services/agent-task/shutdown-drain';
import { runWithToolCallContext, type BrowserCallContext } from '../../../utils/tool-call-context';
import { BROWSER_NOT_RUN_PREFIX, BROWSER_POLL_STOPPED_MESSAGE, BROWSER_RESULT_LOST_NOTICE, BROWSER_SPEC_MISMATCH_MESSAGE } from '../../../prompts/agent-task-browser-session';
import { hashBrowserSpec } from '../../../utils/browser-call-rules';
import { inheritBrowser, type ContinuationPorts } from '../../../services/task-sandbox/browser-continuation';
import { readLoginState, writeLoginState } from '../../../services/task-sandbox/browser-login-state';
import { getTaskSandboxConfig } from '../../../config/task-sandbox';

const connectionString = process.env.TEST_DATABASE_URL;
const LIVE = process.env.OMK_BROWSER_LIVE_TEST === '1';
const describeDb = connectionString ? describe : describe.skip;
const describeLive = connectionString && LIVE ? describe : describe.skip;
const schema = 'shared_browser_' + randomUUID().replaceAll('-', '');
const REPO_ROOT = resolve(__dirname, '../../../../../..');
const readMigration = (file: string) => readFileSync(resolve(REPO_ROOT, 'db/migrations', file), 'utf8');
const SITE = 'http://127.0.0.1:8090';

type Action = Record<string, unknown> & { type: string };
const goto = (path: string): Action => ({ type: 'goto', url: `${SITE}${path}` });
const click = (selector: string): Action => ({ type: 'click', selector });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const denyGate: UnresolvedWriteGate = { ask: async () => ({ decision: 'denied', waitedMs: 0 }) };

let pool: Pool;
let repo: AgentTaskBrowserRepository;

async function newTask(): Promise<string> {
    const taskId = `t${randomBytes(5).toString('hex')}`;
    await pool.query('INSERT INTO agent_tasks VALUES ($1, $2)', [taskId, 'running']);
    return taskId;
}
async function plan(taskId: string, n = 1): Promise<string[]> {
    const ids = Array.from({ length: n }, () => newBrowserCallId());
    await repo.planCalls(taskId, ids);
    return ids;
}

interface Ran { text: string; payload: Record<string, unknown> | null; ctx: BrowserCallContext; notRun: boolean }
async function run(
    session: SharedBrowserSession, callId: string, actions: Action[],
    opts: { checkpointSaved?: boolean; signal?: AbortSignal; gate?: UnresolvedWriteGate } = {},
): Promise<Ran> {
    const ctx: BrowserCallContext = { callId, userId: 'u1', checkpointSaved: opts.checkpointSaved ?? true, onWaited: () => undefined };
    const exec = await runWithToolCallContext({ browserCall: ctx }, () => runBrowserActions({ actions }, { signal: opts.signal }, {
        session, gate: opts.gate ?? denyGate, writeShot: async () => undefined,
    }));
    let payload: Record<string, unknown> | null = null;
    try { payload = JSON.parse(exec.stdout) as Record<string, unknown>; } catch { payload = null; }
    return { text: `${exec.stdout}\n${exec.stderr}`, payload, ctx, notRun: ctx.settlement?.notRun === true };
}
/** 결과 스텝이 저장됐다고 보고 정리(ack·화면 본 세대)를 부른다 */
const settle = async (r: Ran) => { await r.ctx.settlement?.settle?.(); };
const statuses = (r: Ran) => ((r.payload?.results ?? []) as Array<{ status?: string }>).map((x) => x.status);

/**
 * 데몬 대역이 op 명령을 처음 받은 그 사건에 맞춰 중단한다. 고정 지연(setTimeout)으로 걸면 느린 CI 에서는 run 앞의 DB 왕복(8번)이
 * 그보다 길어 run 을 보내기도 전에 중단된다 — 사용자 취소면 실행하지 않음으로, 서버 종료면 행이 planned 인 채로 끝나 "기다리는 중"을 놓친다.
 * 중단은 그 명령을 보낸 흐름이 기다림에 들어간 뒤(setImmediate — 대기 중인 마이크로태스크가 다 돈 다음)에 건다.
 */
function abortOnFirst(port: BrowserDaemonPort, op: string, abort: () => void): BrowserDaemonPort {
    let fired = false;
    return {
        ...port,
        send: (taskId, fence, command) => {
            const out = port.send(taskId, fence, command);
            if (!fired && command.op === op) {
                fired = true;
                setImmediate(abort);
            }
            return out;
        },
    };
}

beforeAll(async () => {
    if (!connectionString) return;
    pool = new Pool({ connectionString, max: 6, options: `-c search_path=${schema}` });
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await pool.query('CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, status TEXT NOT NULL, error TEXT)');
    await pool.query('CREATE TABLE approvals (call_id TEXT PRIMARY KEY)');
    await pool.query(`CREATE TABLE agent_task_approvals (
        approval_id TEXT PRIMARY KEY, task_id TEXT, tool_name TEXT, args JSONB,
        status TEXT, expires_at TIMESTAMPTZ, decided_at TIMESTAMPTZ, decided_by TEXT,
        answer_text TEXT, consumed_at TIMESTAMPTZ
    )`);
    await pool.query(readMigration('231_agent_task_browser.sql'));
    await pool.query(readMigration('232_agent_task_browser_call_write.sql'));
    repo = new AgentTaskBrowserRepository(pool);
});
afterAll(async () => {
    if (!pool) return;
    // 시험 공용 설정(jest.setup-after-env)이 파일 끝에서 풀을 먼저 닫는다 — 스키마는 따로 연결해 지운다
    const client = new Client({ connectionString });
    await client.connect();
    try { await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await client.end(); }
});
beforeEach(() => resetBrowserSlotsForTest());

/** 데몬 대역 — 받은 명령을 기록하고 run 은 바로 끝난 결과를 돌려준다(ack 뒤에는 결과가 없다) */
function fakeDaemon() {
    const sent: Array<{ op: string; callId?: string }> = [];
    const results = new Map<string, unknown[]>();
    let epoch = 0;
    const reply = (body: Record<string, unknown>): BrowserDaemonOutcome => ({ kind: 'reply', reply: { ok: true, instanceId: 'fake-1', epoch, ...body } as never });
    const port: BrowserDaemonPort = {
        ensure: async () => ({ instanceId: 'fake-1', epoch, initialized: true, paused: false }),
        send: async (_taskId, fence, command) => {
            const cmd = command as { op: string; callId?: string; actions?: Action[] };
            sent.push({ op: cmd.op, callId: cmd.callId });
            epoch = Math.max(epoch, fence.epoch);
            if (cmd.op === 'run') results.set(cmd.callId!, cmd.actions!.map((a, i) => ({ i, type: a.type, ok: true, status: 'done' })));
            if (cmd.op === 'result') {
                const r = results.get(cmd.callId!);
                return reply(r ? { state: 'done', result: { ok: true, finalUrl: `${SITE}/counter`, results: r } } : { state: 'missing' });
            }
            if (cmd.op === 'ack') results.delete(cmd.callId!);
            if (cmd.op === 'observe') return reply({ screen: { url: `${SITE}/counter`, title: '카운터', elements: [] } });
            return reply({});
        },
    };
    return { sent, port, runs: () => sent.filter((s) => s.op === 'run').length };
}

describeDb('공유 브라우저 실행 흐름 — 호출 기록(데몬 대역)', () => {
    it('브라우저 질문 답을 저장한 직후 중단돼도 재시도는 원래 답으로 재개하고 소비 뒤에는 깨우지 않는다', async () => {
        const taskId = await newTask();
        const approvalId = randomUUID();
        const approvals = new AgentTaskApprovalRepository(pool);
        await pool.query(`INSERT INTO agent_task_approvals (approval_id, task_id, tool_name, args, status, expires_at)
            VALUES ($1, $2, 'ask_human', '{"handoff":"browser"}', 'pending', NOW() + interval '1 hour')`, [approvalId, taskId]);
        const session = await repo.openSession(taskId, { reason: 'takeover' });
        expect((await repo.listSessionsToCheck()).find((row) => row.task_id === taskId)?.handoff_pending).toBe(true);
        await repo.completeTakeover(taskId, session!);
        expect(await repo.release(taskId, session!)).toBe('released');
        expect(await approvals.answerBrowserHandoff(approvalId, taskId, '첫 답', 'u1')).toBe(true);
        // 저장 직후 서버가 멈춰 대기자를 깨우지 못했고 클라이언트가 반환을 다시 보냈다.
        expect(await repo.release(taskId, session!)).toBe('already_released');
        const resume = jest.fn().mockResolvedValue(true);
        const wake = jest.fn();
        const retry = () => answerHandoffQuestion({ taskId, approvalId, actorId: 'u1', text: '다른 답' }, { repo: approvals, wake, resume });
        expect(await retry()).toEqual({ answer: 'already_answered', resumed: true });
        expect((await approvals.getForTask(approvalId, taskId))?.answer_text).toBe('첫 답');
        await approvals.markConsumed(approvalId);
        expect(await retry()).toEqual({ answer: 'already_answered', resumed: false });
        expect(resume).toHaveBeenCalledTimes(1);
        expect(wake).not.toHaveBeenCalled();
    });

    it('행이 없으면(행 저장 실패) 실행하지 않는다 — record_failed', async () => {
        const taskId = await newTask();
        const d = fakeDaemon();
        const r = await run(new SharedBrowserSession(taskId, { repo, daemon: d.port }), newBrowserCallId(), [goto('/counter')]);
        expect(r.notRun).toBe(true);
        expect(r.payload?.notRunReason).toBe('record_failed');
        expect(d.runs()).toBe(0);
    });

    it('쓰기가 든 호출은 실행 전 체크포인트가 저장되지 않았으면 실행하지 않고 행을 not_run 으로 닫는다', async () => {
        const taskId = await newTask();
        const d = fakeDaemon();
        const [id] = await plan(taskId);
        const r = await run(new SharedBrowserSession(taskId, { repo, daemon: d.port }), id, [goto('/counter'), click('#inc')], { checkpointSaved: false });
        expect(r.notRun).toBe(true);
        expect(r.text).toContain(BROWSER_NOT_RUN_PREFIX);
        expect(await repo.getCall(taskId, id)).toMatchObject({ state: 'not_run', reason: 'record_failed' });
        expect(d.runs()).toBe(0);
    });

    it('읽기만 든 호출은 체크포인트가 없어도 실행한다', async () => {
        const taskId = await newTask();
        const d = fakeDaemon();
        const [id] = await plan(taskId);
        const r = await run(new SharedBrowserSession(taskId, { repo, daemon: d.port }), id, [goto('/counter'), { type: 'extractText' }], { checkpointSaved: false });
        expect(r.notRun).toBe(false);
        expect(d.runs()).toBe(1);
    });

    it('ack 와 화면 본 세대는 결과 스텝 저장(settle) 뒤에만 남는다', async () => {
        const taskId = await newTask();
        const d = fakeDaemon();
        const [id] = await plan(taskId);
        const r = await run(new SharedBrowserSession(taskId, { repo, daemon: d.port }), id, [goto('/counter')]);
        expect(statuses(r)).toEqual(['done']);
        expect(d.sent.some((s) => s.op === 'ack')).toBe(false);
        expect((await repo.getSession(taskId))!.observed_epoch).toBe(0);
        await settle(r);
        expect(d.sent.filter((s) => s.op === 'ack')).toEqual([{ op: 'ack', callId: id }]);
        expect((await repo.getSession(taskId))!.observed_epoch).toBe(1);
        expect((await repo.getSession(taskId))!.last_url).toBe(`${SITE}/counter`);
    });

    it('같은 호출이 다시 들어오면 보내지 않고 결과만 조회한다 — ack 뒤면 결과가 사라졌다고 알린다', async () => {
        const taskId = await newTask();
        const d = fakeDaemon();
        const session = new SharedBrowserSession(taskId, { repo, daemon: d.port });
        const [id] = await plan(taskId);
        const first = await run(session, id, [goto('/counter'), click('#inc')]);
        const again = await run(session, id, [goto('/counter'), click('#inc')]);
        expect(statuses(again)).toEqual(statuses(first));
        // 다른 액션으로 같은 id 를 쓰면 실행도 재사용도 하지 않는다 — 결과가 아직 남아 있을 때(ack 전)도
        const other = await run(session, id, [goto('/form')]);
        expect(other.text).toContain(BROWSER_SPEC_MISMATCH_MESSAGE);
        expect(other.text).not.toContain('"status":"done"');
        await settle(again);
        const late = await run(session, id, [goto('/counter'), click('#inc')]);
        expect(late.text).toContain(BROWSER_RESULT_LOST_NOTICE);
        expect(d.runs()).toBe(1);
        expect((await repo.getCall(taskId, id))!.spec_hash).toBe(hashBrowserSpec({ actions: [goto('/counter'), click('#inc')] }));
    });
});

describeDb('공유 브라우저 실행 흐름 — 결과를 오래 기다리는 중의 취소·종료(데몬 대역)', () => {
    /** result 를 cancel 이 올 때까지 붙잡는 데몬 — 기다림이 중단 신호를 무시하면 시험 시간 안에 끝나지 않는다 */
    function holdingDaemon() {
        const ops: string[] = [];
        let release: () => void = () => undefined;
        const cancelled = new Promise<void>((r) => { release = r; });
        const reply = (body: Record<string, unknown>): BrowserDaemonOutcome => ({ kind: 'reply', reply: { ok: true, instanceId: 'hold-1', epoch: 1, ...body } as never });
        const port: BrowserDaemonPort = {
            ensure: async () => ({ instanceId: 'hold-1', epoch: 1, initialized: true, paused: false }),
            send: async (_t, _f, command) => {
                ops.push(command.op);
                if (command.op === 'cancel') release();
                if (command.op === 'result') {
                    await Promise.race([cancelled, sleep(10_000)]);
                    return reply({ state: 'done', result: { ok: true, interrupted: 'cancelled', results: [{ i: 0, type: 'click', ok: true, status: 'not_run' }] } });
                }
                return reply({});
            },
        };
        return { ops, port };
    }

    // 중단은 결과 조회를 받은 그때 건다(run 은 이미 보냈다). run 을 보내기 전의 사용자 취소는 아래 막음 4 가 따로 묶는다(보내지 않고 실행하지 않음)
    it('서버 종료면 기다리던 조회를 버리고 곧바로 멈춘다 — cancel 을 보내지 않는다', async () => {
        const taskId = await newTask();
        const d = holdingDaemon();
        const [id] = await plan(taskId);
        const ac = new AbortController();
        const daemon = abortOnFirst(d.port, 'result', () => ac.abort(AGENT_TASK_SHUTDOWN_ABORT));
        const startedAt = Date.now();
        const r = await run(new SharedBrowserSession(taskId, { repo, daemon }), id, [click('#inc')], { signal: ac.signal });
        expect(r.text).toContain(BROWSER_POLL_STOPPED_MESSAGE);
        expect(Date.now() - startedAt).toBeLessThan(5_000);
        expect(d.ops).toEqual(['run', 'result']);
        expect((await repo.getCall(taskId, id))!.state).toBe('running');
    });

    it('사용자 취소면 기다리는 중에도 곧바로 cancel 을 보내고 멈춘 결과를 받는다', async () => {
        const taskId = await newTask();
        const d = holdingDaemon();
        const [id] = await plan(taskId);
        const ac = new AbortController();
        const daemon = abortOnFirst(d.port, 'result', () => ac.abort());
        const startedAt = Date.now();
        const r = await run(new SharedBrowserSession(taskId, { repo, daemon }), id, [click('#inc')], { signal: ac.signal });
        expect(Date.now() - startedAt).toBeLessThan(5_000);
        expect(d.ops).toEqual(['run', 'result', 'cancel', 'result']);
        expect(r.payload?.interrupted).toBe('cancelled');
        expect((await repo.getCall(taskId, id))!.state).toBe('done');
    });

    it('run 을 보내고 응답을 받기 전에 사용자 취소가 와도 cancel 을 보내 데몬이 받은 run 을 멈추게 한다', async () => {
        const taskId = await newTask();
        const d = holdingDaemon();
        const [id] = await plan(taskId);
        const ac = new AbortController();
        // 데몬이 run 을 받아 응답을 돌려주기 전에 취소된다 — 응답 뒤 조회에 들어가기 전에 취소를 보고 cancel 을 보내야 한다
        const daemon: BrowserDaemonPort = {
            ...d.port,
            send: async (t, fence, command) => {
                if (command.op === 'run') ac.abort();
                return d.port.send(t, fence, command);
            },
        };
        const startedAt = Date.now();
        const r = await run(new SharedBrowserSession(taskId, { repo, daemon }), id, [click('#inc')], { signal: ac.signal });
        expect(Date.now() - startedAt).toBeLessThan(5_000);
        expect(d.ops).toEqual(['run', 'cancel', 'result']);
        expect(r.payload?.interrupted).toBe('cancelled');
        expect((await repo.getCall(taskId, id))!.state).toBe('done');
    });
});

describeDb('공유 브라우저 — 병합 후 검토의 막음 1~5(데몬 대역)', () => {
    /** 결과를 시험이 정하는 데몬 대역 — click 의 결과 상태, 결과를 붙잡을 호출(실행 중), 화면 조회 때 끼어들 일 */
    function ctrlDaemon() {
        const sent: Array<{ op: string; callId?: string }> = [];
        const results = new Map<string, unknown[]>();
        const ctl = { instance: 'ctl-1', epoch: 0, clickStatus: 'done', hold: new Set<string>(), onObserve: async () => undefined as void };
        const reply = (body: Record<string, unknown>): BrowserDaemonOutcome => ({ kind: 'reply', reply: { ok: true, instanceId: ctl.instance, epoch: ctl.epoch, ...body } as never });
        const port: BrowserDaemonPort = {
            ensure: async () => ({ instanceId: ctl.instance, epoch: ctl.epoch, initialized: true, paused: false }),
            send: async (_taskId, fence, command) => {
                const cmd = command as { op: string; callId?: string; actions?: Action[] };
                sent.push({ op: cmd.op, callId: cmd.callId });
                ctl.epoch = Math.max(ctl.epoch, fence.epoch);
                if (cmd.op === 'run' && !ctl.hold.has(cmd.callId!)) {
                    results.set(cmd.callId!, cmd.actions!.map((a, i) => ({ i, type: a.type, ok: true, status: a.type === 'click' ? ctl.clickStatus : 'done' })));
                }
                if (cmd.op === 'result') {
                    if (ctl.hold.has(cmd.callId!)) { await sleep(20); return reply({ state: 'running' }); }
                    const r = results.get(cmd.callId!);
                    return reply(r ? { state: 'done', result: { ok: true, finalUrl: `${SITE}/form`, results: r } } : { state: 'missing' });
                }
                if (cmd.op === 'ack') results.delete(cmd.callId!);
                if (cmd.op === 'observe') {
                    await ctl.onObserve();
                    return reply({ screen: { url: `${SITE}/private`, title: '사용자 화면', elements: [{ ref: 'e1' }] } });
                }
                return reply({});
            },
        };
        /** 붙잡았던 호출을 끝낸다 */
        const complete = (callId: string) => {
            ctl.hold.delete(callId);
            results.set(callId, [{ i: 0, type: 'click', ok: true, status: 'done' }]);
        };
        return { sent, port, ctl, complete, runsOf: (id: string) => sent.filter((s) => s.op === 'run' && s.callId === id).length };
    }
    const submit = [goto('/form'), click('#submit')];

    it('1. 종결 저장에 실패하면 결과를 넘기지 않고 ack 도 보내지 않는다 — 다음 쓰기 전 대조가 미해결로 닫아 확인을 거친다', async () => {
        const taskId = await newTask();
        const d = ctrlDaemon();
        d.ctl.clickStatus = 'unknown';
        // 종결 저장만 한 번 실패한다(재조회는 성공해 running 을 본다)
        const flaky = new AgentTaskBrowserRepository(pool);
        const realFinish = flaky.finishCall.bind(flaky);
        let failOnce = true;
        flaky.finishCall = async (...args) => {
            if (failOnce) { failOnce = false; throw new Error('일시적 DB 오류'); }
            return realFinish(...args);
        };
        const session = new SharedBrowserSession(taskId, { repo: flaky, daemon: d.port });
        const [a, b] = await plan(taskId, 2);
        const first = await run(session, a, submit);
        expect(first.text).toContain(BROWSER_POLL_STOPPED_MESSAGE);
        await settle(first);
        expect(d.sent.some((s) => s.op === 'ack')).toBe(false);
        expect(await repo.getCall(taskId, a)).toMatchObject({ state: 'running', unresolved: false });
        // 같은 실행의 다음 제출 — 대조가 a 를 결과 불명 + 미해결로 닫고, 다시 쓰기 전에 사용자에게 묻는다(거절 → 실행하지 않음)
        const asked: string[][] = [];
        const gate: UnresolvedWriteGate = { ask: async ({ unresolvedIds }) => { asked.push([...unresolvedIds]); return { decision: 'denied', waitedMs: 0 }; } };
        const second = await run(session, b, submit, { gate });
        expect(asked).toEqual([[a]]);
        expect(second.payload?.notRunReason).toBe('unresolved_write');
        expect(await repo.getCall(taskId, a)).toMatchObject({ state: 'unknown', unresolved: true });
        expect(d.runsOf(b)).toBe(0);
    });

    it('2. 이전 실행의 쓰기가 아직 실행 중이면 다른 호출의 쓰기를 선점하지 않는다 — 읽기는 실행하고, 끝난 뒤의 쓰기는 보낸다', async () => {
        const taskId = await newTask();
        const d = ctrlDaemon();
        const [a, b, c, e] = await plan(taskId, 4);
        d.ctl.hold.add(a);
        // 이전 실행이 a 를 보내고 결과를 기다리던 중 서버가 내려갔다(행은 running, 데몬에서는 아직 실행 중)
        const ac = new AbortController();
        const stopping = abortOnFirst(d.port, 'result', () => ac.abort(AGENT_TASK_SHUTDOWN_ABORT));
        const first = await run(new SharedBrowserSession(taskId, { repo, daemon: stopping }), a, submit, { signal: ac.signal });
        expect(first.text).toContain(BROWSER_POLL_STOPPED_MESSAGE);
        expect(d.runsOf(a)).toBe(1);
        // 새 실행 — 대조가 a 를 닫지 못했으므로 다른 id 의 제출을 보내지 않는다
        const next = new SharedBrowserSession(taskId, { repo, daemon: d.port });
        const write = await run(next, b, submit);
        expect(write.payload?.notRunReason).toBe('prior_running');
        expect(write.text).toContain('앞서 보낸 브라우저 호출의 결과를 아직 확인하지 못해');
        expect(d.runsOf(b)).toBe(0);
        expect(await repo.getCall(taskId, b)).toMatchObject({ state: 'not_run', reason: 'prior_running' });
        const read = await run(next, c, [goto('/form'), { type: 'extractText' }]);
        expect(read.notRun).toBe(false);
        expect(d.runsOf(c)).toBe(1);
        // a 가 끝나면 다음 준비의 대조가 결과대로 닫고 다음 제출을 보낸다
        d.complete(a);
        const after = await run(next, e, submit);
        expect(after.notRun).toBe(false);
        expect(await repo.getCall(taskId, a)).toMatchObject({ state: 'done', unresolved: false });
        expect(d.runsOf(e)).toBe(1);
    });

    it('3. 브라우저를 쓰지 않은 중간 작업을 거쳐도 미해결 쓰기와 로그인 상태가 다음 작업까지 넘어간다', async () => {
        const [a, b, c] = [await newTask(), await newTask(), await newTask()];
        const base = await mkdtemp(join(tmpdir(), 'omk-browser-inherit-'));
        const cfg = { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), browserPersist: true };
        try {
            await repo.openSession(a, { reason: 'start' });
            const [callId] = await plan(a);
            await pool.query(`UPDATE agent_task_browser_calls SET state = 'unknown', unresolved = TRUE WHERE call_id = $1`, [callId]);
            expect(await writeLoginState(a, { cookies: [{ name: 'sid', value: 'x' }] }, cfg)).toBe(true);
            const ports: ContinuationPorts = { repo, cfg, stop: async () => true, sleep: async () => undefined };
            await inheritBrowser(a, b, ports);
            expect(await repo.getSession(b)).toBeUndefined(); // b 는 브라우저를 열지 않는다
            expect(await repo.listUnresolved(b)).toEqual([callId]);
            await inheritBrowser(b, c, ports);
            expect(await repo.listUnresolved(c)).toEqual([callId]);
            expect(await repo.listUnresolved(b)).toEqual([]);
            expect(await readLoginState(c, cfg)).toEqual({ cookies: [{ name: 'sid', value: 'x' }] });
        } finally {
            await rm(base, { recursive: true, force: true });
        }
    });

    it('4. 사용자 취소가 준비·선점 사이에 오면 첫 run 을 보내지 않고 실행하지 않음으로 닫는다', async () => {
        const taskId = await newTask();
        const d = ctrlDaemon();
        const [beforeClaim, afterClaim] = await plan(taskId, 2);
        // 준비(데몬 기동)를 기다리는 동안 취소
        const ac1 = new AbortController();
        const ensure = d.port.ensure;
        const cancelOnEnsure: BrowserDaemonPort = { ...d.port, ensure: async (...args) => { ac1.abort(); return ensure(...args); } };
        const r1 = await run(new SharedBrowserSession(taskId, { repo, daemon: cancelOnEnsure }), beforeClaim, submit, { signal: ac1.signal });
        expect(r1.payload?.notRunReason).toBe('task_ended');
        expect(await repo.getCall(taskId, beforeClaim)).toMatchObject({ state: 'not_run', reason: 'task_ended' });
        // 선점 트랜잭션을 기다리는 동안 취소 — 행은 running 이 됐지만 데몬은 받은 적이 없다
        const ac2 = new AbortController();
        const claiming = new AgentTaskBrowserRepository(pool);
        const realStart = claiming.startCall.bind(claiming);
        claiming.startCall = async (options) => { const out = await realStart(options); ac2.abort(); return out; };
        const r2 = await run(new SharedBrowserSession(taskId, { repo: claiming, daemon: d.port }), afterClaim, submit, { signal: ac2.signal });
        expect(r2.notRun).toBe(true);
        expect(await repo.getCall(taskId, afterClaim)).toMatchObject({ state: 'not_run', reason: 'task_ended' });
        expect(d.sent.filter((s) => s.op === 'run' || s.op === 'cancel')).toEqual([]);
    });

    it('고칠 것 16. 서버와 데몬이 함께 바뀌어 결과를 잃은 읽기 전용 호출은 미해결 쓰기로 남기지 않는다', async () => {
        const taskId = await newTask();
        const d = ctrlDaemon();
        const [readId, writeId] = await plan(taskId, 2);
        d.ctl.hold.add(readId);
        // 읽기 호출을 보내고 결과를 기다리던 중 서버가 내려갔다
        const ac = new AbortController();
        const stopping = abortOnFirst(d.port, 'result', () => ac.abort(AGENT_TASK_SHUTDOWN_ABORT));
        const first = await run(new SharedBrowserSession(taskId, { repo, daemon: stopping }), readId, [goto('/form'), { type: 'extractText' }], { signal: ac.signal });
        expect(first.text).toContain(BROWSER_POLL_STOPPED_MESSAGE);
        expect(d.runsOf(readId)).toBe(1);
        // 새 서버 — 데몬도 새로 떠 앞선 호출의 결과가 없다(실행 중이던 서버의 메모리도 없다)
        d.ctl.instance = 'ctl-2';
        d.ctl.hold.clear();
        const asked: string[][] = [];
        const gate: UnresolvedWriteGate = { ask: async ({ unresolvedIds }) => { asked.push([...unresolvedIds]); return { decision: 'denied', waitedMs: 0 }; } };
        const write = await run(new SharedBrowserSession(taskId, { repo, daemon: d.port }), writeId, submit, { gate });
        expect(await repo.getCall(taskId, readId)).toMatchObject({ state: 'failed', unresolved: false });
        expect(asked).toEqual([]);
        expect(write.notRun).toBe(false);
        expect(d.runsOf(writeId)).toBe(1);
    });

    it('5. 조회가 닿기 전에 사용자가 넘겨받으면 화면을 버린다 — 세대가 오른 응답도 버린다', async () => {
        const taskId = await newTask();
        const d = ctrlDaemon();
        const session = new SharedBrowserSession(taskId, { repo, daemon: d.port });
        const ready = await session.ensureReady();
        if (ready.kind !== 'ready') throw new Error(`준비 실패: ${ready.kind}`);
        expect(await session.observe(ready.session)).toMatchObject({ title: '사용자 화면' });
        // 데몬 응답 직전에 넘겨받기가 끝났다(세션 행: 사용자 제어·세대 오름)
        d.ctl.onObserve = async () => {
            await pool.query(`UPDATE agent_task_browser_sessions SET control = 'user', epoch = epoch + 1 WHERE task_id = $1`, [taskId]);
        };
        expect(await session.observe(ready.session)).toBeNull();
        // 행은 그대로인데 데몬의 세대만 앞서 있다(인계의 pause 가 먼저 닿음)
        await pool.query(`UPDATE agent_task_browser_sessions SET control = 'agent', epoch = epoch - 1 WHERE task_id = $1`, [taskId]);
        d.ctl.onObserve = async () => { d.ctl.epoch += 1; };
        expect(await session.observe(ready.session)).toBeNull();
    });
});

// ── 실제 데몬 ──
const MODULES = ['browser-daemon.mjs', 'browser-daemon-core.mjs', 'browser-actions.mjs', 'browser-flow.mjs', 'browser-frame-stream.mjs', 'guard-proxy.mjs', 'dialog-policy.mjs', 'field-value.mjs'];
const IMAGE = process.env.OMK_BROWSER_LIVE_IMAGE || 'openmake-task-runtime:local';
const RUNTIME_DIR = resolve(REPO_ROOT, 'infra/task-runtime');
const containerOf = (taskId: string) => `omk-test-browser-${taskId}`;
const started = new Set<string>();

function docker(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((done) => {
        // 서버 코드의 docker CLI 와 같은 대상을 보도록 --context 를 따로 주지 않는다(DOCKER_CONTEXT 를 그대로 물려받는다)
        const child = spawn('docker', args);
        let stdout = ''; let stderr = '';
        child.stdout.on('data', (b) => { stdout += b; });
        child.stderr.on('data', (b) => { stderr += b; });
        child.on('close', (code) => done({ code: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim() }));
    });
}
async function startContainer(taskId: string): Promise<void> {
    const name = containerOf(taskId);
    const mounts = MODULES.flatMap((f) => ['-v', `${resolve(RUNTIME_DIR, f)}:/opt/browser/${f}:ro`]);
    const r = await docker([
        'run', '-d', '--rm', '--init', '--name', name, '--network', 'bridge',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '1g', '--user', '1000:1000',
        '--read-only', '--tmpfs', '/tmp:rw,exec', '--tmpfs', '/run:rw', '-w', '/tmp', ...mounts,
        '-v', `${resolve(RUNTIME_DIR, '__fixtures__/browser-daemon-site.mjs')}:/opt/omk-test/site.mjs:ro`,
        '-e', 'BROWSER_GUARD_ALLOWED_HOSTS=127.0.0.1:8090', IMAGE, 'node', '/opt/browser/browser-daemon.mjs',
    ]);
    if (r.code !== 0) throw new Error(r.stderr);
    await docker(['exec', '-d', name, 'node', '/opt/omk-test/site.mjs']);
    started.add(taskId);
}
const livePort: BrowserDaemonPort = {
    send: (taskId, fence, command) => sendBrowserDaemonCommand(taskId, fence, command),
    ensure: async (taskId, fence) => {
        if (!started.has(taskId)) await startContainer(taskId);
        let last = '';
        for (let k = 0; k < 150; k++) {
            const out = await sendBrowserDaemonCommand(taskId, fence, { op: 'ping' });
            const site = await docker(['exec', containerOf(taskId), 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '--noproxy', '*', `${SITE}/__count`]);
            if (out.kind === 'reply' && out.reply.ok && site.stdout === '200') {
                return { instanceId: String(out.reply.instanceId), epoch: Number(out.reply.epoch), initialized: out.reply.initialized === true, paused: out.reply.paused === true };
            }
            last = `${JSON.stringify(out).slice(0, 200)} site=${site.stdout}`;
            await sleep(200);
        }
        throw new Error(`데몬 또는 시험 사이트가 뜨지 않았습니다 (${last})`);
    },
};
const handover = (port: BrowserDaemonPort = livePort): HandoverPorts => ({ repo, send: port.send, ensure: port.ensure });
async function counts(taskId: string): Promise<Record<string, number>> {
    const r = await docker(['exec', containerOf(taskId), 'curl', '-sS', '--noproxy', '*', `${SITE}/__count`]);
    return JSON.parse(r.stdout || '{}') as Record<string, number>;
}
/** 사용자 제어가 될 때까지 넘겨받기를 이어 간다 */
async function takeOver(taskId: string, ports: HandoverPorts = handover()): Promise<void> {
    let out = await takeOverBrowser(taskId, {}, ports);
    for (let k = 0; k < 60 && !(out.kind === 'ok' && out.view.control === 'user'); k++) {
        await sleep(200);
        out = await continueBrowserTakeover(taskId, ports);
    }
    expect(out).toMatchObject({ kind: 'ok', view: { control: 'user' } });
}
/** 브라우저를 열고 화면을 본 세션 하나 */
async function opened(taskId: string): Promise<SharedBrowserSession> {
    const session = new SharedBrowserSession(taskId, { repo, daemon: livePort });
    const [id] = await plan(taskId);
    await settle(await run(session, id, [goto('/counter')]));
    return session;
}

describeLive('공유 브라우저 실행 흐름 — 실제 데몬(chromium)', () => {
    jest.setTimeout(120_000);
    afterEach(async () => {
        for (const taskId of started) await docker(['rm', '-f', containerOf(taskId)]);
        started.clear();
    });

    it('HTTP로 에이전트의 화면을 넘겨받아 한 번 클릭하고 돌려준다 — 이전 반환을 재시도해도 새 조작은 유지된다', async () => {
        const taskId = await newTask();
        await opened(taskId);
        const app = express();
        app.use(express.json(), (req, _res, next) => {
            Object.assign(req, { user: { id: 'u1', role: 'user' } });
            next();
        }, browserSessionRouter);
        const api = request(app);
        const path = `/${taskId}/browser-session`;
        const ensure = jest.spyOn(daemonClient, 'ensureBrowserDaemon').mockImplementation(async (id, fence) => ({
            ...await livePort.ensure(id, fence), started: false,
        }));
        try {
            const start = await api.post(path).send({}).expect(201);
            const { epoch } = start.body.data;
            const shot = await api.get(path + '/screenshot').expect(200);
            expect(shot.body.data).toMatchObject({ control: 'user', epoch, url: SITE + '/counter', image: expect.any(String) });
            const input = { op: 'click', x: 16, y: 16, epoch };
            const clickResult = await api.post(path + '/input').send(input).expect(200);
            expect(clickResult.body.data.ok).toBe(true);
            await api.post(path + '/release').send({ epoch }).expect(200);
            expect((await repo.getSession(taskId))?.control).toBe('agent');
            const again = await api.post(path).send({}).expect(201);
            expect(again.body.data.epoch).toBeGreaterThan(epoch);
            await api.post(path + '/input').send(input).expect(409);
            const retry = await api.post(path + '/release').send({ epoch }).expect(200);
            expect(retry.body.data.released).toBe(true);
            await api.post(path + '/release').send({ epoch: again.body.data.epoch + 1 }).expect(409);
            expect((await repo.getSession(taskId))?.control).toBe('user');
            await api.post(path + '/release').send({ epoch: again.body.data.epoch }).expect(200);
            expect((await counts(taskId))['/inc']).toBe(1);
        } finally {
            ensure.mockRestore();
        }
    });

    it('페이지·상태가 호출 사이에 이어진다 — goto 없는 click 이 앞 호출의 페이지에서 돈다', async () => {
        const taskId = await newTask();
        const session = await opened(taskId);
        const [id] = await plan(taskId);
        const r = await run(session, id, [click('#inc')]);
        expect(r.text).toContain('"status":"done"');
        expect(statuses(r)).toEqual(['done']);
        expect((await counts(taskId))['/inc']).toBe(1);
    });

    it('호출 도중 넘겨받으면 진행 중 액션 뒤의 남은 액션은 실행하지 않는다', async () => {
        const taskId = await newTask();
        const session = await opened(taskId);
        const [id] = await plan(taskId);
        const pending = run(session, id, [goto('/late?ms=2500'), click('#late'), goto('/counter'), click('#inc')]);
        await sleep(900);
        await takeOver(taskId);
        const r = await pending;
        expect(statuses(r)).toEqual(['done', 'done', 'not_run', 'not_run']);
        expect(r.payload?.interrupted).toBe('user_takeover');
        expect(await counts(taskId)).toMatchObject({ '/clicked': 1 });
        expect((await counts(taskId))['/inc']).toBeUndefined();
    });

    it('돌려받은 뒤에는 화면을 볼 때까지 click 을, 인계 전 세대에서 계획된 goto 시작도 실행하지 않는다', async () => {
        const taskId = await newTask();
        const session = await opened(taskId);
        const [clickId, gotoId] = await plan(taskId, 2); // 인계 전에 계획됨(seen_epoch = 1)
        await takeOver(taskId);
        const epoch = (await repo.getSession(taskId))!.epoch;
        expect(await releaseBrowser(taskId, epoch, handover())).toBe('released');
        const stale = await run(session, clickId, [click('#inc')]);
        expect(stale.payload).toMatchObject({ notRunReason: 'stale_screen', screen: { url: `${SITE}/counter` } });
        const staleGoto = await run(session, gotoId, [goto('/form'), click('#send')]);
        expect(staleGoto.payload?.notRunReason).toBe('stale_screen');
        expect((await counts(taskId))['/inc']).toBeUndefined();
        await settle(stale); // 화면을 받은 결과가 저장됐다 — 그 세대를 본 것으로 친다
        const [nextId] = await plan(taskId);
        expect(statuses(await run(session, nextId, [click('#inc')]))).toEqual(['done']);
        expect((await counts(taskId))['/inc']).toBe(1);
    });

    it('늦게 닿은 run 은 같은 id 로 다시 보낸 run 과 겹쳐도 한 번만 실행된다', async () => {
        const taskId = await newTask();
        await opened(taskId);
        let held: Promise<unknown> | null = null;
        const lagging: BrowserDaemonPort = {
            ...livePort,
            send: async (t, fence, command) => {
                if (command.op === 'run' && !held) {
                    held = sleep(2500).then(() => livePort.send(t, fence, command));
                    return { kind: 'unknown', reason: 'timeout' };
                }
                return livePort.send(t, fence, command);
            },
        };
        const session = new SharedBrowserSession(taskId, { repo, daemon: lagging });
        const [id] = await plan(taskId);
        const r = await run(session, id, [click('#inc')]);
        expect(statuses(r)).toEqual(['done']);
        await held;
        await sleep(500);
        expect((await counts(taskId))['/inc']).toBe(1);
    });

    it('승인 뒤 실제로 실행되지 않은 쓰기는 앞선 미해결 표시를 풀지 않는다', async () => {
        const taskId = await newTask();
        const session = await opened(taskId);
        const row = (await repo.getSession(taskId))!;
        const [lost] = await plan(taskId);
        const spec = { actions: [click('#inc')] };
        expect(await repo.startCall({ taskId, callId: lost, epoch: row.epoch, owner_generation: row.owner_generation, instanceId: row.instance_id!, specHash: hashBrowserSpec(spec), firstAction: spec.actions[0], hasWrite: true })).toBe('started');
        await repo.finishCall(taskId, lost, row.owner_generation, { epoch: row.epoch, instanceId: row.instance_id!, specHash: hashBrowserSpec(spec) }, { state: 'unknown', unresolved: true });
        const [id] = await plan(taskId);
        // 사용자가 확인에 승인하는 사이 브라우저를 넘겨받았다 — 이 호출은 실행되지 않는다
        const gate: UnresolvedWriteGate = { ask: async () => { await takeOver(taskId); return { decision: 'approved', waitedMs: 0, consume: async () => true }; } };
        const r = await run(session, id, [click('#inc')], { gate });
        expect(r.payload?.notRunReason).toBe('user_control');
        expect(await repo.listUnresolved(taskId)).toEqual([lost]);
        expect((await counts(taskId))['/inc']).toBeUndefined();
    });

    it('ack 전에 서버가 내려가도 재개한 실행은 같은 호출의 결과를 받고, 클릭은 한 번만 나간다', async () => {
        const taskId = await newTask();
        await opened(taskId);
        const ac = new AbortController();
        const stopping: BrowserDaemonPort = {
            ...livePort,
            send: async (t, fence, command) => {
                const out = await livePort.send(t, fence, command);
                if (command.op === 'run') setTimeout(() => ac.abort(AGENT_TASK_SHUTDOWN_ABORT), 300);
                return out;
            },
        };
        const [id] = await plan(taskId);
        const actions = [goto('/late?ms=1500'), click('#late')];
        const stopped = await run(new SharedBrowserSession(taskId, { repo, daemon: stopping }), id, actions, { signal: ac.signal });
        expect(stopped.text).toContain(BROWSER_POLL_STOPPED_MESSAGE);
        expect((await repo.getCall(taskId, id))!.state).toBe('running');
        await sleep(2500);
        // 새 서버(새 실행) — 소유 번호를 올리고 같은 호출 id 로 다시 들어온다
        const resumed = new SharedBrowserSession(taskId, { repo, daemon: livePort });
        const r = await run(resumed, id, actions);
        expect(statuses(r)).toEqual(['done', 'done']);
        await settle(r);
        const after = await run(resumed, id, actions);
        expect(after.text).toContain(BROWSER_RESULT_LOST_NOTICE);
        expect((await counts(taskId))['/clicked']).toBe(1);
        expect((await repo.getCall(taskId, id))!.state).toBe('done');
    });

    it('사용자 취소는 데몬을 멈추게 하고(남은 액션 미실행), 서버 종료는 데몬을 그대로 두고 조회만 멈춘다', async () => {
        const actions = [goto('/late?ms=1500'), click('#late'), goto('/counter'), click('#inc')];
        const abortAfterRun = (reason?: unknown) => {
            const ac = new AbortController();
            const port: BrowserDaemonPort = {
                ...livePort,
                send: async (t, fence, command) => {
                    const out = await livePort.send(t, fence, command);
                    if (command.op === 'run') setTimeout(() => (reason === undefined ? ac.abort() : ac.abort(reason)), 300);
                    return out;
                },
            };
            return { ac, port };
        };
        const cancelTask = await newTask();
        await opened(cancelTask);
        const c = abortAfterRun();
        const [cancelId] = await plan(cancelTask);
        const cancelled = await run(new SharedBrowserSession(cancelTask, { repo, daemon: c.port }), cancelId, actions, { signal: c.ac.signal });
        expect(cancelled.payload?.interrupted).toBe('cancelled');
        expect(statuses(cancelled).slice(2)).toEqual(['not_run', 'not_run']);
        expect((await repo.getCall(cancelTask, cancelId))!.state).toBe('done');

        const stopTask = await newTask();
        await opened(stopTask);
        const s = abortAfterRun(AGENT_TASK_SHUTDOWN_ABORT);
        const [stopId] = await plan(stopTask);
        const stopped = await run(new SharedBrowserSession(stopTask, { repo, daemon: s.port }), stopId, actions, { signal: s.ac.signal });
        expect(stopped.text).toContain(BROWSER_POLL_STOPPED_MESSAGE);
        await sleep(3000);
        expect((await counts(stopTask))['/inc']).toBe(1);
        expect((await counts(cancelTask))['/inc']).toBeUndefined();
        expect((await repo.getCall(stopTask, stopId))!.state).toBe('running');
    });

    it('실시간 화면 — 허브가 실제 데몬의 흐름에서 받은 화면을 제어 상태대로 나누고, 닫으면 컨테이너 안 curl 까지 끝낸다', async () => {
        const taskId = await newTask();
        await opened(taskId);
        const hubs = new BrowserFrameHubs();
        const events: BrowserHubEvent[] = [];
        let session: BrowserStreamSession | null = null;
        const sub = hubs.subscribe(taskId, (ev) => {
            events.push(ev);
            if (ev.type === 'session') session = ev.session;
        });
        expect(sub.kind).toBe('ok');
        const visible = (view: 'live' | 'takeover') => events.some((ev) => ev.type === 'frame' && frameVisibleTo(view, ev.frame, session));
        const waitUntil = async (ok: () => boolean, what: string): Promise<void> => {
            for (let k = 0; k < 150 && !ok(); k++) await sleep(100);
            if (!ok()) throw new Error(`${what}: ${JSON.stringify(events.map((e) => (e.type === 'frame' ? { ...e.frame, image: e.frame.image.length } : e))).slice(0, 600)}`);
        };
        const execIds = async (): Promise<string> => (await docker(['exec', containerOf(taskId), 'sh', '-c',
            "for p in /proc/[0-9]*; do tr '\\0' '\\n' < \"$p/environ\" 2>/dev/null | grep '^OMK_EXEC_ID='; done; exit 0"])).stdout;
        try {
            await waitUntil(() => visible('live'), '에이전트가 쥔 동안 실시간 작업 화면에 보일 화면');
            expect(await execIds()).toContain('OMK_EXEC_ID=');
            // 넘겨받으면 화면이 그대로여도 데몬이 새 세대·paused 의 화면을 한 장 다시 보낸다
            await takeOver(taskId);
            await waitUntil(() => visible('takeover'), '넘겨받은 창에 보일 화면');
            const userEpoch = (await repo.getSession(taskId))!.epoch;
            const last = [...events].reverse().find((ev) => ev.type === 'frame');
            expect(last).toMatchObject({ type: 'frame', frame: { epoch: userEpoch, paused: true, url: SITE + '/counter' } });
        } finally {
            if (sub.kind === 'ok') sub.unsubscribe();
            hubs.closeAll();
        }
        // CLI 만 죽이면 컨테이너 안 curl 이 남는다 — 꼬리표로 찾아 끝냈는지 본다
        for (let k = 0; k < 50 && (await execIds()).includes('OMK_EXEC_ID='); k++) await sleep(200);
        expect(await execIds()).not.toContain('OMK_EXEC_ID=');
    });

    it('실시간 화면 — 보던 중 넘겨받고 돌려줘도(에이전트가 멈춘 채) 넘겨받은 창과 다시 연 실시간 창이 모두 화면을 받는다', async () => {
        const taskId = await newTask();
        await opened(taskId);
        const hubs = new BrowserFrameHubs();
        const sinks: SseSink[] = [];
        const open = (view: 'live' | 'takeover', epoch?: number): SseSink => {
            const sink = sseSink();
            sinks.push(sink);
            openBrowserStream({ userId: 'u1' }, sink, { taskId, view, epoch, hubs });
            return sink;
        };
        const waitFor = async (ok: () => boolean, what: string, sink: SseSink): Promise<void> => {
            for (let k = 0; k < 100 && !ok(); k++) await sleep(100);
            if (!ok()) throw new Error(`${what}: ${sink.describe()}`);
        };
        try {
            // 1) 에이전트가 쥔 동안 실시간 작업 화면이 흐른다
            const live = open('live');
            await waitFor(() => live.frames() > 0, '처음 연 실시간 창의 화면', live);
            // 2) 넘겨받는다 — 진행 중 액션을 기다리는 pause 처럼 넘겨받는 중(handing_over)이 제어 확인 한 번보다 길다.
            //    허브가 그 사이 handing_over 를 읽어 실시간 창은 끝나고, 넘겨받기를 마친 직후엔 그 값을 아직 쥐고 있다
            const slowPause: HandoverPorts = {
                ...handover(),
                send: async (id, fence, command) => {
                    if (command.op === 'pause') await sleep(BROWSER_STREAM.SESSION_RECHECK_MS + 500);
                    return livePort.send(id, fence, command);
                },
            };
            await takeOver(taskId, slowPause);
            const { epoch } = (await repo.getSession(taskId))!;
            await waitFor(() => live.ended() !== null, '넘겨받은 뒤 실시간 창의 끝', live);
            expect(live.ended()).toBe('control');
            expect(live.states().map((st) => st.control)).toEqual(['agent', 'handing_over']);
            // 3) 넘겨받은 창은 막 끝난 실시간 창의 허브에 바로 붙어도(다음 확인 전) control 로 끝나지 않고 화면을 받는다
            const takeover = open('takeover', epoch);
            await waitFor(() => takeover.frames() > 0 || takeover.ended() !== null, '넘겨받은 창의 화면', takeover);
            expect(takeover.ended()).toBeNull();
            expect(takeover.lastFrame()).toMatchObject({ epoch, url: SITE + '/counter', title: '카운터' });
            // 뒤로 가서 제목 없는 화면(about:blank)이 되면 그 화면에 앞 페이지의 제목을 싣지 않는다
            await sleep(1200);
            expect(await sendBrowserInput(taskId, epoch, { op: 'back' }, handover())).toMatchObject({ kind: 'reply', ok: true });
            await waitFor(() => takeover.lastFrame()?.url === 'about:blank', '뒤로 간 화면', takeover);
            await sleep(1500);
            expect(takeover.lastFrame()).toMatchObject({ url: 'about:blank', title: '' });
            // 4) 돌려준다(에이전트 실행은 멈춘 채 — 아무도 데몬을 다시 깨우지 않는다)
            expect(await releaseBrowser(taskId, epoch, handover(), { userRequest: true })).toBe('released');
            await waitFor(() => takeover.ended() !== null, '돌려준 뒤 넘겨받은 창의 끝', takeover);
            // 5) 다시 연 실시간 작업 화면이 화면을 받는다
            const again = open('live');
            await waitFor(() => again.frames() > 0 || again.ended() !== null, '돌려준 뒤 실시간 창의 화면', again);
            expect(again.ended()).toBeNull();
            expect(again.states().at(-1)).toEqual({ control: 'agent', epoch });
        } finally {
            for (const sink of sinks) sink.close();
            hubs.closeAll();
        }
    });

    it.each([
        ['그대로 둔 화면', false],
        ['뒤로 가서 제목 없는 화면(about:blank)', true],
    ])('실시간 화면 — 넘겨받은 동안 흐름이 끝났다가(허브 정리) 돌려준 뒤 새로 연 실시간 창이 화면을 받는다 — %s', async (_label, back) => {
        const taskId = await newTask();
        await opened(taskId);
        const hubs = new BrowserFrameHubs();
        const sinks: SseSink[] = [];
        const open = (view: 'live' | 'takeover', epoch?: number): SseSink => {
            const sink = sseSink();
            sinks.push(sink);
            openBrowserStream({ userId: 'u1' }, sink, { taskId, view, epoch, hubs });
            return sink;
        };
        const waitFor = async (ok: () => boolean, what: string, sink: SseSink): Promise<void> => {
            for (let k = 0; k < 100 && !ok(); k++) await sleep(100);
            if (!ok()) throw new Error(`${what}: ${sink.describe()}`);
        };
        try {
            const live = open('live');
            await waitFor(() => live.frames() > 0, '처음 연 실시간 창의 화면', live);
            await takeOver(taskId);
            const { epoch } = (await repo.getSession(taskId))!;
            await waitFor(() => live.ended() !== null, '넘겨받은 뒤 실시간 창의 끝', live);
            // 넘겨받은 창이 흐름 없이(주기 조회로) 지내는 동안 허브가 유예 뒤 exec 를 정리한다
            await sleep(BROWSER_STREAM.IDLE_GRACE_MS + 1500);
            expect(hubs.activeTasks).toBe(0);
            if (back) {
                const r = await sendBrowserInput(taskId, epoch, { op: 'back' }, handover());
                expect(r).toMatchObject({ kind: 'reply', ok: true });
            }
            expect(await releaseBrowser(taskId, epoch, handover(), { userRequest: true })).toBe('released');
            // 새 허브·새 exec — 데몬의 화면 흐름은 구독자가 0 이 됐다가 다시 붙는다
            const again = open('live');
            await waitFor(() => again.frames() > 0 || again.ended() !== null, '돌려준 뒤 새로 연 실시간 창의 화면', again);
            expect(again.ended()).toBeNull();
            expect(again.lastFrame()).toMatchObject({ epoch, url: back ? 'about:blank' : SITE + '/counter' });
        } finally {
            for (const sink of sinks) sink.close();
            hubs.closeAll();
        }
    });
});

interface SseSink extends BrowserStreamSink {
    frames: () => number;
    lastFrame: () => Record<string, unknown> | null;
    states: () => Array<Record<string, unknown>>;
    ended: () => string | null;
    describe: () => string;
    close: () => void;
}
/** 실시간 화면 응답 대역 — 받은 SSE 이벤트를 모은다. close() 는 브라우저가 창을 닫은 것과 같다 */
function sseSink(): SseSink {
    const events: Array<{ name: string; data: Record<string, unknown>; at: number }> = [];
    const handlers: Record<string, Array<() => void>> = { drain: [], close: [] };
    const openedAt = Date.now();
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        for (const fn of handlers.close) fn();
    };
    return {
        statusCode: 0,
        setHeader: () => undefined,
        flushHeaders: () => undefined,
        write(chunk: string) {
            const m = /^event: (\w+)\ndata: (.*)\n\n$/s.exec(chunk);
            if (m) events.push({ name: m[1], data: JSON.parse(m[2]) as Record<string, unknown>, at: Date.now() - openedAt });
            return true;
        },
        end: () => { close(); },
        on(event, fn) { handlers[event].push(fn); },
        frames: () => events.filter((e) => e.name === 'frame').length,
        lastFrame: () => [...events].reverse().find((e) => e.name === 'frame')?.data ?? null,
        states: () => events.filter((e) => e.name === 'state').map((e) => e.data),
        ended: () => (events.find((e) => e.name === 'end')?.data.reason as string | undefined) ?? null,
        describe: () => JSON.stringify(events.map((e) => (e.name === 'frame' ? { ...e, data: { ...e.data, image: String(e.data.image).length } } : e))).slice(0, 800),
        close,
    };
}
