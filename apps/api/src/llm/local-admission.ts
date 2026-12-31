/** 로컬 모델의 대화 슬롯을 보호한다. 대기 시간이 임계 이상이면 도착 순으로 배정한다. */
import { LLM_REQUEST_PRIORITY } from '../config/llm-priority';
import type { Pressure } from './engine-pressure';
import type { LlmRequestClass } from './request-metrics';

type Release = () => void;
interface Entry {
    bulk: boolean;
    interactive: boolean;
    priority: number;
    since: number;
    grant: (release: Release) => void;
}

export class LocalAdmission {
    private active = 0;
    private workers = 0;
    private pressure: Pressure = 'normal';
    private sampling = false;
    private poll?: ReturnType<typeof setTimeout>;
    private sampledAt = -Infinity;
    private settledAt = -Infinity;
    private warmup?: ReturnType<typeof setTimeout>;
    private bulk = 0;
    private timer?: ReturnType<typeof setTimeout>;
    private readonly queue: Entry[] = [];

    constructor(readonly limit: number, readonly bulkLimit: number, readonly agingMs: number, readonly borrowMs = 0,
        private readonly probe?: () => Promise<Pressure>) {}

    private sample(): void {
        if (!this.probe || this.sampling || this.poll) return;
        if (!this.queue.length && !this.active) return;
        const delay = this.sampledAt + 2000 - performance.now();
        if (delay > 0) {
            this.poll = setTimeout(() => { this.poll = undefined; this.sample(); }, Math.ceil(delay));
            this.poll.unref();
            return;
        }
        this.sampling = true;
        this.sampledAt = performance.now();
        // A burst before the first sample may start one worker immediately.
        // Never hold interactive requests for telemetry or delay other workers beyond 100 ms.
        if (this.sampledAt - this.settledAt > 6000) {
            this.warmup = setTimeout(() => { this.warmup = undefined; this.dispatch(); }, 100);
        }
        void this.probe().then(value => { this.pressure = value; }, () => { this.pressure = 'normal'; })
            .finally(() => {
                clearTimeout(this.warmup);
                this.warmup = undefined;
                this.settledAt = performance.now();
                this.sampling = false;
                this.dispatch();
            });
    }

    async acquire(kind: LlmRequestClass, signal?: AbortSignal): Promise<Release> {
        if (signal?.aborted) throw new Error('취소됨');
        const release = await new Promise<Release>((resolve, reject) => {
            const cancel = () => {
                const index = this.queue.indexOf(entry);
                if (index >= 0) this.queue.splice(index, 1);
                reject(new Error('취소됨'));
                this.dispatch();
            };
            const entry: Entry = {
                interactive: kind === 'interactive',
                bulk: kind === 'background' || kind === 'fanout',
                priority: LLM_REQUEST_PRIORITY[kind] ?? LLM_REQUEST_PRIORITY.unspecified,
                since: performance.now(),
                grant: done => {
                    signal?.removeEventListener('abort', cancel);
                    resolve(done);
                },
            };
            signal?.addEventListener('abort', cancel, { once: true });
            this.queue.push(entry);
            this.dispatch();
        });
        if (signal?.aborted) {
            release();
            throw new Error('취소됨');
        }
        return release;
    }

    private dispatch(): void {
        clearTimeout(this.timer);
        if (performance.now() - this.sampledAt > 6000) this.pressure = 'normal';
        this.sample();
        const restricted = !!this.warmup || this.pressure !== 'normal';
        const fraction = this.pressure === 'saturated' ? 0.25 : 0.5;
        const workerLimit = this.warmup ? 1 : restricted ? Math.max(1, Math.floor(this.limit * fraction)) : this.limit;
        const bulkLimit = restricted ? Math.max(1, Math.floor(this.bulkLimit * fraction)) : this.bulkLimit;
        while (this.active < this.limit) {
            const cutoff = performance.now() - this.agingMs;
            let index = -1;
            for (let i = 0; i < this.queue.length; i++) {
                const item = this.queue[i];
                if (!item.interactive && this.workers >= workerLimit) continue;
                if (item.bulk && this.bulk >= bulkLimit) continue;
                if (item.since <= cutoff) { index = i; break; }
                if (index < 0 || item.priority < this.queue[index].priority) index = i;
            }
            if (index < 0) {
                // 대화가 모두 끝나면 대기한 일괄 요청 하나만 남는 슬롯을 빌릴 수 있다.
                if (restricted || !this.borrowMs || !this.queue.length || this.active !== this.bulk || this.bulk !== this.bulkLimit) return;
                const remaining = this.queue[0].since + this.borrowMs - performance.now();
                if (remaining > 0) {
                    this.timer = setTimeout(() => this.dispatch(), Math.ceil(remaining));
                    return;
                }
                index = 0;
            }
            const [entry] = this.queue.splice(index, 1);
            this.active++;
            if (!entry.interactive) this.workers++;
            if (entry.bulk) this.bulk++;
            let held = true;
            entry.grant(() => {
                if (!held) return;
                held = false;
                this.active--;
                if (!entry.interactive) this.workers--;
                if (entry.bulk) this.bulk--;
                this.dispatch();
            });
        }
    }
}
