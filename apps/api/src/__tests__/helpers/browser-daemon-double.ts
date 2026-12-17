/**
 * 공유 브라우저 데몬 대역 — browser-daemon-core.mjs 의 소유 번호·세대·초기화·일시 정지 규칙을 그대로 흉내 낸다.
 * 브라우저는 없다(run 은 곧바로 끝난 결과를 남긴다). 장애는 intercept 로 넣는다. jest(CJS)는 .mjs 를 불러올 수 없어 따로 둔다.
 */
import type { BrowserDaemonCommand, BrowserDaemonFence, BrowserDaemonOutcome } from '../../services/task-sandbox/browser-daemon-client';

interface DoubleCall { specHash: string; actions: readonly unknown[]; state: 'queued' | 'done' | 'acked'; epoch: number }
export interface DaemonDouble {
    instanceId: string;
    epoch: number;
    owner: bigint;
    initialized: boolean;
    paused: boolean;
    alive: boolean;
    calls: Map<string, DoubleCall>;
    /** 실제로 실행된 호출 id(순서대로) */
    executed: string[];
    /** 데몬이 받은 명령(장애로 막힌 것 제외) */
    ops: string[];
    /** 서버가 보낸 명령(막힌 것 포함) */
    attempts: string[];
    inits: Array<{ url?: string; storageState?: unknown }>;
    storageState: unknown;
    inputs: unknown[];
}

export type DoubleFault = (command: BrowserDaemonCommand, fence: BrowserDaemonFence, daemon: DaemonDouble) => BrowserDaemonOutcome | undefined | Promise<BrowserDaemonOutcome | undefined>;

const STATE_OPS = new Set(['init', 'run', 'pause', 'resume', 'reset', 'input']);
export const LOST: BrowserDaemonOutcome = { kind: 'unknown', reason: 'transport' };

export function createDaemonDouble(opts: { intercept?: DoubleFault; pageUrl?: string } = {}) {
    let serial = 0;
    const fresh = (): DaemonDouble => ({
        instanceId: `inst-${++serial}`, epoch: 0, owner: 0n, initialized: false, paused: false, alive: true, calls: new Map(),
        executed: [], ops: [], attempts: [], inits: [], storageState: { cookies: [], origins: [] }, inputs: [],
    });
    let d = fresh();
    let intercept = opts.intercept;
    let page = opts.pageUrl ?? 'http://127.0.0.1:8090/start';

    const reply = (body: Record<string, unknown>): BrowserDaemonOutcome => ({
        kind: 'reply', reply: { ok: true, instanceId: d.instanceId, epoch: d.epoch, ownerGeneration: String(d.owner), ...body },
    });
    const fail = (error: string) => reply({ ok: false, error });
    const drain = () => {
        if (d.paused) return;
        for (const [id, call] of d.calls) {
            if (call.state !== 'queued') continue;
            call.state = 'done';
            if (call.epoch >= d.epoch) d.executed.push(id);
        }
    };

    function receive(fence: BrowserDaemonFence, command: BrowserDaemonCommand): BrowserDaemonOutcome {
        const owner = BigInt(fence.ownerGeneration);
        if (owner < d.owner) return fail('stale_owner');
        if (STATE_OPS.has(command.op) && fence.epoch < d.epoch) return fail('stale_epoch');
        d.owner = owner;
        d.ops.push(command.op);
        switch (command.op) {
            case 'ping': return reply({ initialized: d.initialized, paused: d.paused, busy: false, browserAlive: true, tabs: 1 });
            case 'init':
                d.epoch = fence.epoch;
                if (d.initialized) return reply({ already: true });
                d.initialized = true;
                d.inits.push({ url: command.url, storageState: command.storageState });
                if (command.url) page = command.url;
                return reply({});
            case 'run': {
                if (!d.initialized) return fail('not_initialized');
                const prev = d.calls.get(command.callId);
                if (prev) return prev.specHash === command.specHash ? reply({ accepted: true, duplicate: true }) : fail('hash_mismatch');
                d.epoch = fence.epoch;
                d.calls.set(command.callId, { specHash: command.specHash, actions: command.actions, state: 'queued', epoch: fence.epoch });
                drain();
                return reply({ accepted: true });
            }
            case 'result': {
                const call = d.calls.get(command.callId);
                if (!call) return reply({ state: 'missing' });
                if (call.state === 'acked') return reply({ state: 'done', acked: true });
                if (call.state === 'queued') return reply({ state: 'running' });
                const results = call.actions.map((a, i) => ({ i, type: (a as { type?: string }).type, ok: true, status: 'done' }));
                return reply({ state: 'done', specHash: call.specHash, result: { ok: true, finalUrl: page, results } });
            }
            case 'ack': {
                const call = d.calls.get(command.callId);
                if (call?.state === 'done') call.state = 'acked';
                return reply({ acked: true });
            }
            case 'cancel': return reply({ state: d.calls.get(command.callId)?.state ?? 'missing' });
            case 'pause': d.epoch = fence.epoch; d.paused = true; return reply({ idle: true });
            case 'resume': d.epoch = fence.epoch; d.paused = false; drain(); return reply({ released: true });
            case 'reset':
                d.epoch = fence.epoch;
                d.instanceId = `inst-${++serial}`;
                d.calls.clear();
                d.initialized = true;
                return reply({});
            case 'input':
                if (!d.paused) return fail('not_paused');
                if (!d.initialized) return fail('not_initialized');
                d.inputs.push(command.input);
                return reply({ url: page, title: '' });
            case 'shot': return d.initialized ? reply({ image: 'aW1n', url: page, title: '화면' }) : fail('not_initialized');
            case 'observe': return d.initialized ? reply({ screen: { url: page, title: '화면', elements: [] } }) : fail('not_initialized');
            case 'state': return d.initialized ? reply({ storageState: d.storageState }) : fail('not_initialized');
            case 'close': d.alive = false; return reply({});
        }
    }

    const send = async (_taskId: string, fence: BrowserDaemonFence, command: BrowserDaemonCommand): Promise<BrowserDaemonOutcome> => {
        d.attempts.push(command.op);
        const forced = await intercept?.(command, fence, d);
        if (forced) return forced;
        if (!d.alive) return { kind: 'unavailable', reason: 'no_container' };
        return receive(fence, command);
    };
    /** 실제 ensureBrowserDaemon 처럼 — 없으면 새로 띄우고 ping 으로 상태를 받는다 */
    const ensure = async (taskId: string, fence: BrowserDaemonFence) => {
        const started = !d.alive;
        if (started) d = fresh();
        const out = await send(taskId, fence, { op: 'ping' });
        if (out.kind !== 'reply' || !out.reply.ok) throw new Error('브라우저 데몬이 명령을 거절했습니다');
        return { instanceId: out.reply.instanceId, epoch: out.reply.epoch, started, initialized: d.initialized, paused: d.paused };
    };
    return {
        port: { send, ensure },
        get state(): DaemonDouble { return d; },
        /** 컨테이너가 사라졌다 */
        kill: () => { d.alive = false; },
        setIntercept: (next: DoubleFault | undefined) => { intercept = next; },
    };
}
