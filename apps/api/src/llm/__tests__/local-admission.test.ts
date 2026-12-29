import { LocalAdmission } from '../local-admission';
import { LOCAL_ADMISSION } from '../../config/llm-priority';
import { buildSchedulingFields } from '../scheduling-fields';

const flush = () => new Promise(resolve => setImmediate(resolve));

test('대화용 여유 슬롯을 보존하고 대기 중인 일괄 요청은 순서대로 처리한다', async () => {
    const gate = new LocalAdmission(2, 1, 5000);
    const release = await gate.acquire('background');
    let started = false;
    const next = gate.acquire('fanout').then(done => { started = true; return done; });
    const chat = await gate.acquire('interactive');
    await flush();
    expect(started).toBe(false);
    release();
    (await next)();
    chat();
});

test.each([true, false])('우선순위와 오래 대기한 작업 보호 (aging=%s)', async aged => {
    const gate = new LocalAdmission(1, 1, aged ? 0 : 5000);
    const release = await gate.acquire('unspecified');
    const order: string[] = [];
    const all = (['background', 'interactive', 'agent_turn'] as const).map(async kind => {
        const done = await gate.acquire(kind);
        order.push(kind);
        done();
    });
    release();
    await Promise.all(all);
    expect(order).toEqual(aged ? ['background', 'interactive', 'agent_turn'] : ['interactive', 'agent_turn', 'background']);
});

test('대기 중 취소와 슬롯 배정 직후 취소 모두 다음 요청을 막지 않는다', async () => {
    const gate = new LocalAdmission(1, 1, 5000);
    const release = await gate.acquire('background');
    const a = new AbortController(), b = new AbortController();
    const first = gate.acquire('interactive', a.signal);
    const second = gate.acquire('fanout', b.signal);
    const next = gate.acquire('background');
    a.abort();
    release();
    b.abort();
    await expect(first).rejects.toThrow();
    await expect(second).rejects.toThrow();
    (await next)();
});

test('호스트별 조정값은 로컬 요청의 두 필드에만 적용한다', () => {
    const saved = LOCAL_ADMISSION.OFFSET;
    try {
        LOCAL_ADMISSION.OFFSET = 4;
        const opts = { external: false, saltMode: 'off', priorityEnabled: true, requestClass: 'background', saltKey: '' } as const;
        expect(buildSchedulingFields(opts)).toEqual({ priority: 7, extra_body: { priority: 7 } });
        expect(buildSchedulingFields({ ...opts, external: true })).toEqual({});
    } finally {
        LOCAL_ADMISSION.OFFSET = saved;
    }
});

test('여유 슬롯은 유예 시간이 지나고 진행 중인 대화가 없을 때만 한 개 빌린다', async () => {
    jest.useFakeTimers();
    try {
        const gate = new LocalAdmission(3, 1, 5000, 150);
        const release = await gate.acquire('background');
        let started = 0;
        const run = () => gate.acquire('fanout').then(done => { started++; return done; });
        const next = run(), last = run();
        await jest.advanceTimersByTimeAsync(100);
        expect(started).toBe(0);
        const chat = await gate.acquire('interactive');
        await jest.advanceTimersByTimeAsync(100);
        expect(started).toBe(0);
        chat();
        const second = await next;
        expect(started).toBe(1);
        second();
        (await last)();
        release();
    } finally { jest.useRealTimers(); }
});
