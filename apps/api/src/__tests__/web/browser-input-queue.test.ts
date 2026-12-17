/** 넘겨받은 브라우저의 입력 줄(apps/web/lib/browser-input-queue.ts) — 순수 클래스라 api Jest 에서 검증한다. */
// apps/api tsconfig rootDir 밖 파일이라 require 로 런타임만 불러온다(ts-jest 가 변환)
export {}; // 모듈로 만들어 다른 테스트 파일의 전역 타입 이름과 겹치지 않게 한다
type SendResult = { kind: 'ok' } | { kind: 'failed'; message: string } | { kind: 'conflict' };
type FlushResult = SendResult['kind'] | 'dropped';
interface Queue<T> { pending: number; push(item: T): void; drop(): void; flush(): Promise<FlushResult> }
const { SerialInputQueue } = require('../../../../web/lib/browser-input-queue') as {
    SerialInputQueue: new <T>(
        send: (item: T) => Promise<SendResult>,
        merge: (last: T, next: T) => T | null,
        onSettled: (result: SendResult, dropped: number) => void,
    ) => Queue<T>;
};

/** 보낸 것을 적고, 응답은 시험이 하나씩 푼다(늦게 끝나는 요청) */
function harness() {
    const sent: string[] = [];
    const replies: Array<(r: SendResult) => void> = [];
    const settled: Array<{ result: SendResult; dropped: number }> = [];
    const queue = new SerialInputQueue<string>(
        (item) => { sent.push(item); return new Promise<SendResult>((resolve) => { replies.push(resolve); }); },
        // 글자(한 글자짜리 소문자)끼리만 합친다 — 대문자는 "키"로 보고 합치지 않는다
        (last, next) => (/^[a-z]+$/.test(last) && /^[a-z]+$/.test(next) ? last + next : null),
        (result, dropped) => { settled.push({ result, dropped }); },
    );
    const flushMicrotasks = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    const reply = async (r: SendResult = { kind: 'ok' }) => {
        const next = replies.shift();
        if (!next) throw new Error('기다리는 요청이 없다');
        next(r);
        await flushMicrotasks();
    };
    return { queue, sent, settled, reply, flushMicrotasks };
}

describe('SerialInputQueue', () => {
    it('앞 요청이 끝난 뒤 다음을 보낸다 — 기다리는 동안 들어온 글자는 줄 끝 것과 합친다', async () => {
        const h = harness();
        h.queue.push('a');
        h.queue.push('b');
        h.queue.push('c');
        h.queue.push('Enter');
        h.queue.push('d');
        await h.flushMicrotasks();
        expect(h.sent).toEqual(['a']);
        expect(h.queue.pending).toBe(4);
        await h.reply();
        expect(h.sent).toEqual(['a', 'bc']);
        await h.reply();
        await h.reply();
        await h.reply();
        expect(h.sent).toEqual(['a', 'bc', 'Enter', 'd']);
        expect(h.queue.pending).toBe(0);
        expect(h.settled).toEqual([{ result: { kind: 'ok' }, dropped: 0 }]);
    });

    it('실패하면 남은 입력을 버리고 버린 수를 알린다 — 그 뒤 들어온 입력은 다시 보낸다', async () => {
        const h = harness();
        h.queue.push('a');
        h.queue.push('Enter');
        h.queue.push('Tab');
        await h.reply({ kind: 'failed', message: 'boom' });
        expect(h.sent).toEqual(['a']);
        expect(h.settled).toEqual([{ result: { kind: 'failed', message: 'boom' }, dropped: 2 }]);
        expect(h.queue.pending).toBe(0);
        h.queue.push('z');
        await h.flushMicrotasks();
        expect(h.sent).toEqual(['a', 'z']);
        await h.reply();
    });

    it('409 도 남은 입력을 버린다', async () => {
        const h = harness();
        h.queue.push('a');
        h.queue.push('Enter');
        await h.reply({ kind: 'conflict' });
        expect(h.sent).toEqual(['a']);
        expect(h.settled).toEqual([{ result: { kind: 'conflict' }, dropped: 1 }]);
    });

    it('send 가 던져도 사유 없는 실패로 보고 남은 입력을 버린다(예외 원문은 싣지 않는다)', async () => {
        const replies: string[] = [];
        const settled: SendResult[] = [];
        const queue = new SerialInputQueue<string>(
            async (item) => { replies.push(item); throw new Error('network'); },
            () => null,
            (result) => { settled.push(result); },
        );
        queue.push('a');
        queue.push('b');
        for (let i = 0; i < 10; i++) await Promise.resolve();
        expect(replies).toEqual(['a']);
        expect(settled).toEqual([{ kind: 'failed', message: '' }]);
    });

    it('drop() — 남은 입력을 버리고, 보내던 요청의 결과는 무시한다. 그 뒤 들어온 입력은 이어 보낸다', async () => {
        const h = harness();
        h.queue.push('a');
        h.queue.push('Enter');
        await h.flushMicrotasks();
        h.queue.drop();
        h.queue.push('Tab');
        await h.reply({ kind: 'failed', message: '이전 세대' });
        expect(h.sent).toEqual(['a', 'Tab']);
        expect(h.settled).toEqual([]);
        await h.reply();
        expect(h.settled).toEqual([{ result: { kind: 'ok' }, dropped: 0 }]);
    });

    it('flush() — 보내는 중인 것까지 끝나기를 기다리고 결과를 돌려준다', async () => {
        const h = harness();
        await expect(h.queue.flush()).resolves.toBe('ok');
        h.queue.push('a');
        h.queue.push('Enter');
        let done: FlushResult | null = null;
        void h.queue.flush().then((r) => { done = r; });
        await h.reply();
        expect(done).toBeNull();
        await h.reply();
        expect(done).toBe('ok');
    });

    it('flush() — 기다리는 동안 실패해 입력이 버려지면 failed, 버리면(drop) dropped', async () => {
        const h = harness();
        h.queue.push('a');
        h.queue.push('Enter');
        const failed = h.queue.flush();
        await h.reply({ kind: 'failed', message: 'boom' });
        await expect(failed).resolves.toBe('failed');

        h.queue.push('b');
        const dropped = h.queue.flush();
        h.queue.drop();
        await expect(dropped).resolves.toBe('dropped');
        await h.reply();
    });
});
