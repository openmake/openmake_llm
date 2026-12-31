import { parsePromText, toNodeSnapshot, type NodeGpuSnapshot } from '../cluster/prom-text-parser';

export type Pressure = 'normal' | 'busy' | 'saturated';

/** Shared engine pressure. Two quiet samples are needed to reopen capacity. */
export class EnginePressure {
    private current: Pressure = 'normal';
    private quiet = 0;
    private last = -Infinity;
    private preemptions?: number;

    constructor(private readonly capacity: number) {}

    read(now: number): Pressure {
        if (now - this.last > 6000) {
            this.current = 'normal';
            this.preemptions = undefined;
            this.quiet = 0;
        }
        return this.current;
    }

    observe(s: NodeGpuSnapshot, now: number): Pressure {
        this.read(now);
        const { requestsRunning: running, requestsWaiting: waiting, kvCacheUsagePct: kv, preemptionsTotal: count } = s;
        if (running === undefined || waiting === undefined || kv === undefined ||
            !Number.isSafeInteger(running) || running < 0 || !Number.isSafeInteger(waiting) || waiting < 0 ||
            !Number.isFinite(kv) || kv < 0 || kv > 100) return this.current;
        this.last = now;
        const preempted = count !== undefined && this.preemptions !== undefined && count > this.preemptions;
        this.preemptions = count;
        if (preempted || waiting > 0 || kv >= 90 || running >= this.capacity) {
            this.current = 'saturated';
            this.quiet = 0;
        } else if (kv >= 75 || running >= this.capacity * 0.75) {
            if (this.current === 'normal') this.current = 'busy';
            this.quiet = 0;
        } else if (kv < 65 && running <= this.capacity * 0.5) {
            if (++this.quiet >= 2) this.current = 'normal';
        } else {
            this.quiet = 0;
        }
        return this.current;
    }
}

/** Only poll the configured tokenizer's origin while the local queue is in use. */
export function pressureProbe(tokenizer: string | undefined, capacity: number, fetcher = fetch,
    onChange?: (state: Pressure | 'unavailable') => void) {
    if (!tokenizer || !Number.isSafeInteger(capacity) || capacity < 2) return undefined;
    let url: URL;
    try { url = new URL(tokenizer); } catch { return undefined; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return undefined;
    const endpoint = url.origin + '/metrics';
    const pressure = new EnginePressure(capacity);
    let previous: Pressure | 'unavailable' | undefined;
    function report(state: Pressure | 'unavailable') {
        if (state !== previous) onChange?.(state);
        previous = state;
    }
    return async (): Promise<Pressure> => {
        try {
            const response = await fetcher(endpoint, { redirect: 'error', signal: AbortSignal.timeout(1000) });
            if (response.ok) {
                const snapshot = toNodeSnapshot(parsePromText(await response.text()));
                if (snapshot.requestsRunning !== undefined && snapshot.requestsWaiting !== undefined && snapshot.kvCacheUsagePct !== undefined) {
                    const state = pressure.observe(snapshot, performance.now());
                    report(state);
                    return state;
                }
            }
            if (!response.ok) await response.body?.cancel();
        } catch { /* A failed scrape must not interrupt generation. */ }
        report('unavailable');
        return pressure.read(performance.now());
    };
}
