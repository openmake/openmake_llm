/** 로컬 모델의 대화 슬롯을 보호한다. 대기 시간이 임계 이상이면 도착 순으로 배정한다. */
import { LLM_REQUEST_PRIORITY } from '../config/llm-priority';
import type { LlmRequestClass } from './request-metrics';

type Release = () => void;
interface Entry {
    bulk: boolean;
    priority: number;
    since: number;
    grant: (release: Release) => void;
}

export class LocalAdmission {
    private active = 0;
    private bulk = 0;
    private timer?: ReturnType<typeof setTimeout>;
    private readonly queue: Entry[] = [];

    constructor(readonly limit: number, readonly bulkLimit: number, readonly agingMs: number, readonly borrowMs = 0) {}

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
        while (this.active < this.limit) {
            const cutoff = performance.now() - this.agingMs;
            let index = -1;
            for (let i = 0; i < this.queue.length; i++) {
                const item = this.queue[i];
                if (item.bulk && this.bulk >= this.bulkLimit) continue;
                if (item.since <= cutoff) { index = i; break; }
                if (index < 0 || item.priority < this.queue[index].priority) index = i;
            }
            if (index < 0) {
                // 대화가 모두 끝나면 대기한 일괄 요청 하나만 남는 슬롯을 빌릴 수 있다.
                if (!this.borrowMs || !this.queue.length || this.active !== this.bulk || this.bulk !== this.bulkLimit) return;
                const remaining = this.queue[0].since + this.borrowMs - performance.now();
                if (remaining > 0) {
                    this.timer = setTimeout(() => this.dispatch(), Math.ceil(remaining));
                    return;
                }
                index = 0;
            }
            const [entry] = this.queue.splice(index, 1);
            this.active++;
            if (entry.bulk) this.bulk++;
            let held = true;
            entry.grant(() => {
                if (!held) return;
                held = false;
                this.active--;
                if (entry.bulk) this.bulk--;
                this.dispatch();
            });
        }
    }
}
