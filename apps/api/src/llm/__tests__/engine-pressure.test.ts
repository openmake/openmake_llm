import { EnginePressure, pressureProbe, type Pressure } from '../engine-pressure';
import { LocalAdmission } from '../local-admission';

const idle = { requestsRunning: 0, requestsWaiting: 0, kvCacheUsagePct: 4, preemptionsTotal: 0 };
afterEach(() => { jest.useRealTimers(); });

test('queue, occupancy, KV pressure, preemption deltas and stale recovery', () => {
    const p = new EnginePressure(12);
    expect(p.observe({ ...idle, requestsRunning: 8 }, 0)).toBe('normal');
    expect(p.observe({ ...idle, requestsRunning: 9 }, 1)).toBe('busy');
    expect(p.observe({ ...idle, requestsWaiting: 1 }, 2)).toBe('saturated');
    expect(p.observe(idle, 3)).toBe('saturated');
    expect(p.observe(idle, 4)).toBe('normal');
    expect(p.observe({ ...idle, kvCacheUsagePct: 75 }, 5)).toBe('busy');
    expect(p.observe({ ...idle, kvCacheUsagePct: 90 }, 6)).toBe('saturated');
    expect(p.observe({}, 6007)).toBe('normal');
    expect(p.observe({ ...idle, preemptionsTotal: 20 }, 6008)).toBe('normal');
    expect(p.observe({ ...idle, preemptionsTotal: 21 }, 6009)).toBe('saturated');
    expect(p.observe({ ...idle, requestsWaiting: -1 }, 11999)).toBe('saturated');
    expect(p.read(12010)).toBe('normal');
});

test('only a configured HTTP origin is contacted and stale errors fall back', async () => {
    jest.useFakeTimers();
    const fetcher = jest.fn().mockResolvedValueOnce(new Response(
        'vllm:num_requests_running 12\nvllm:num_requests_waiting 0\nvllm:kv_cache_usage_perc 0.1'
    )).mockRejectedValue(new Error('offline'));
    expect(pressureProbe('http://host/tokenize', 0, fetcher)).toBeUndefined();
    expect(pressureProbe('file:///tmp/invalid', 12, fetcher)).toBeUndefined();
    expect(pressureProbe('http://user:password@host', 12, fetcher)).toBeUndefined();
    const changes = jest.fn();
    const read = pressureProbe('http://host:8002/tokenize?test=1', 12, fetcher, changes)!;
    await expect(read()).resolves.toBe('saturated');
    expect(fetcher).toHaveBeenCalledWith('http://host:8002/metrics', expect.objectContaining({ redirect: 'error' }));
    await expect(read()).resolves.toBe('saturated');
    await jest.advanceTimersByTimeAsync(6001);
    await expect(read()).resolves.toBe('normal');
    expect(changes.mock.calls).toEqual([['saturated'], ['unavailable']]);
});

test.each([[12,8,3,2],[2,1,1,1]])('saturated host %i keeps chat capacity and resumes queued work', async (limit, bulk, workers, cap) => {
    jest.useFakeTimers();
    let pressure: Pressure = 'saturated';
    const probe = jest.fn(async () => pressure);
    const gate = new LocalAdmission(limit, bulk, 5000, 150, probe);
    const first = await gate.acquire('interactive');
    await jest.advanceTimersByTimeAsync(0);
    first();
    const started: string[] = [];
    const held: Array<() => void> = [];
    const requests = (['fanout','background','background','agent_turn','agent_turn'] as const).map(async kind => {
        const release = await gate.acquire(kind);
        started.push(kind);
        held.push(release);
    });
    await jest.advanceTimersByTimeAsync(500);
    expect(started).toHaveLength(workers);
    expect(started.filter(s => s !== 'agent_turn')).toHaveLength(cap);
    const chat = await gate.acquire('interactive');
    chat();
    expect(probe).toHaveBeenCalledTimes(1);
    pressure = 'normal';
    await jest.advanceTimersByTimeAsync(1500);
    expect(started.length).toBeGreaterThan(workers);
    for (let i = 0; i < requests.length; i++) {
        held.shift()!();
        await jest.advanceTimersByTimeAsync(0);
    }
    await Promise.all(requests);
    await jest.advanceTimersByTimeAsync(8000);
    expect(probe).toHaveBeenCalledTimes(2);
});

test('first burst does not wait for telemetry on chat, and delayed metrics cannot stall the queue', async () => {
    jest.useFakeTimers();
    let resolve!: (pressure: Pressure) => void;
    const probe = jest.fn(() => new Promise<Pressure>(done => { resolve = done; }));
    const gate = new LocalAdmission(12, 8, 5000, 150, probe);
    const first = await gate.acquire('agent_turn');
    let started = false;
    const other = gate.acquire('fanout').then(done => { started = true; return done; });
    const chat = await gate.acquire('interactive');
    await jest.advanceTimersByTimeAsync(99);
    expect(started).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(started).toBe(true);
    resolve('saturated');
    await jest.advanceTimersByTimeAsync(0);
    first();
    chat();
    (await other)();
    expect(probe).toHaveBeenCalledTimes(1);
});

test('saturation drains excess in flight without cancellation and honors queued aborts', async () => {
    jest.useFakeTimers();
    let sample: Pressure = 'normal';
    const gate = new LocalAdmission(12, 8, 5000, 150, async () => sample);
    const held = await Promise.all(Array.from({length: 8}, () => gate.acquire('background')));
    sample = 'saturated';
    await jest.advanceTimersByTimeAsync(2000);
    const abort = new AbortController();
    const canceled = gate.acquire('agent_turn', abort.signal);
    abort.abort();
    await expect(canceled).rejects.toThrow();
    let started = false;
    const next = gate.acquire('fanout').then(done => { started = true; return done; });
    for (const release of held.slice(0, 6)) release();
    await jest.advanceTimersByTimeAsync(200);
    expect(started).toBe(false);
    held[6]();
    (await next)();
    held[7]();
});

test('busy host caps agent work at half while interactive calls can fill spare slots', async () => {
    jest.useFakeTimers();
    const gate = new LocalAdmission(12, 8, 5000, 150, async () => 'busy');
    const held = await Promise.all(Array.from({ length: 6 }, () => gate.acquire('agent_turn')));
    let admitted = false;
    const queued = gate.acquire('agent_turn').then(done => { admitted = true; return done; });
    const chats = await Promise.all(Array.from({ length: 6 }, () => gate.acquire('interactive')));
    await jest.advanceTimersByTimeAsync(200);
    expect(admitted).toBe(false);
    for (const done of chats) done();
    await jest.advanceTimersByTimeAsync(200);
    expect(admitted).toBe(false);
    for (const done of held) done();
    (await queued)();
});

test('under pressure one waiting bulk task cannot borrow the last chat slot', async () => {
    jest.useFakeTimers();
    const gate = new LocalAdmission(2, 1, 5000, 150, async () => 'busy');
    const release = await gate.acquire('background');
    let admitted = false;
    const bulk = gate.acquire('fanout').then(done => { admitted = true; return done; });
    await jest.advanceTimersByTimeAsync(1000);
    expect(admitted).toBe(false);
    const chat = await gate.acquire('interactive');
    release();
    (await bulk)();
    chat();
});
