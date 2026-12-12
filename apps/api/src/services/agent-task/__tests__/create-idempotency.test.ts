/**
 * 작업 생성 중복 방지 — 더블 클릭·네트워크 재전송으로 같은 에이전트 작업이 두 번 만들어져 두 번 실행되던 문제.
 * 클라이언트가 보낸 Idempotency-Key 를 사용자 단위로 기억해, 같은 키의 재요청은 새로 만들지 않고 처음 만든 작업을 돌려준다.
 */
import { EventEmitter } from 'events';
import {
    resolveDuplicateCreate, normalizedCreateKey, claimDelegatedTask, claimDelegatedTaskDurable, releaseDelegatedTask, resetCreateIdempotencyForTest,
} from '../create-idempotency';

function fakeRes(): EventEmitter & { statusCode: number } {
    return Object.assign(new EventEmitter(), { statusCode: 200 });
}
const KEY = '3f2b8c1e-0000-4000-8000-aaaaaaaaaaaa';

beforeEach(() => resetCreateIdempotencyForTest());

describe('resolveDuplicateCreate', () => {
    it('키가 없거나 형식이 틀리면 멱등 없이 진행한다', async () => {
        const load = jest.fn();
        expect(await resolveDuplicateCreate({ userId: 'u1', rawKey: undefined, taskId: 't1', res: fakeRes(), loadTask: load })).toBeNull();
        expect(await resolveDuplicateCreate({ userId: 'u1', rawKey: 'short', taskId: 't2', res: fakeRes(), loadTask: load })).toBeNull();
        expect(await resolveDuplicateCreate({ userId: 'u1', rawKey: 'short', taskId: 't3', res: fakeRes(), loadTask: load })).toBeNull();
        expect(load).not.toHaveBeenCalled();
    });

    it('같은 키의 재요청은 처음 만든 작업을 돌려준다', async () => {
        const first = await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't1', res: fakeRes(), loadTask: jest.fn() });
        expect(first).toBeNull();
        const task = { id: 't1', status: 'pending' };
        const again = await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't2', res: fakeRes(), loadTask: async (id) => (id === 't1' ? task : null) });
        expect(again).toEqual({ kind: 'duplicate', task });
    });

    it('동시에 온 두 요청 — 첫 요청이 아직 저장 전이면 두 번째는 처리 중으로 답한다(새로 만들지 않는다)', async () => {
        const a = resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't1', res: fakeRes(), loadTask: jest.fn() });
        const b = resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't2', res: fakeRes(), loadTask: async () => null });
        expect(await a).toBeNull();
        expect(await b).toEqual({ kind: 'in_flight', taskId: 't1' });
    });

    it('사용자가 다르면 같은 키라도 별개다', async () => {
        await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't1', res: fakeRes(), loadTask: jest.fn() });
        expect(await resolveDuplicateCreate({ userId: 'u2', rawKey: KEY, taskId: 't2', res: fakeRes(), loadTask: jest.fn() })).toBeNull();
    });

    it('생성이 실패(4xx·5xx)로 끝나면 키를 풀어 재시도가 새로 만들 수 있게 한다', async () => {
        const res = fakeRes();
        await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't1', res, loadTask: jest.fn() });
        res.statusCode = 400;
        res.emit('finish');
        expect(await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't2', res: fakeRes(), loadTask: jest.fn() })).toBeNull();
    });

    it('응답 없이 연결만 끊긴 경우(close)는 실패로 단정하지 않는다 — 저장 중일 수 있어 키를 유지한다', async () => {
        const res = fakeRes();
        await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't1', res, loadTask: jest.fn() });
        res.emit('close'); // finish 없이 종료 — 작업 행이 없다
        const again = await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't2', res: fakeRes(), loadTask: async () => null });
        expect(again).toEqual({ kind: 'in_flight', taskId: 't1' });
    });

    it('성공(201)으로 끝나면 키를 유지한다', async () => {
        const res = fakeRes();
        await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't1', res, loadTask: jest.fn() });
        res.statusCode = 201;
        res.emit('finish');
        const again = await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't2', res: fakeRes(), loadTask: async () => ({ id: 't1' }) });
        expect(again).toEqual({ kind: 'duplicate', task: { id: 't1' } });
    });
});

describe('resolveDuplicateCreate — DB 에 남은 키(재시작·다른 서버)', () => {
    it('메모리에는 없지만 DB 에 같은 키의 작업이 있으면 그 작업을 돌려준다', async () => {
        const stored = { id: 'old', status: 'completed' };
        const r = await resolveDuplicateCreate({
            userId: 'u1', rawKey: KEY, taskId: 't-new', res: fakeRes(), loadTask: jest.fn(),
            findByKey: async (userId, key) => (userId === 'u1' && key === KEY ? stored : null),
        });
        expect(r).toEqual({ kind: 'duplicate', task: stored });
    });

    it('DB 에서 찾은 뒤에는 같은 키의 다음 요청도 그 작업으로 답한다(새 id 를 기억하지 않는다)', async () => {
        const stored = { id: 'old' };
        await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't-new', res: fakeRes(), loadTask: jest.fn(), findByKey: async () => stored });
        const again = await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't-3', res: fakeRes(), loadTask: async (id) => (id === 'old' ? stored : null) });
        expect(again).toEqual({ kind: 'duplicate', task: stored });
    });

    it('DB 에도 없으면 그대로 생성 진행', async () => {
        const find = jest.fn(async () => null);
        expect(await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't1', res: fakeRes(), loadTask: jest.fn(), findByKey: find })).toBeNull();
        expect(find).toHaveBeenCalledWith('u1', KEY);
    });

    it('DB 조회 중에 같은 키의 요청이 또 와도 새로 만들지 않는다(조회 전에 먼저 기억)', async () => {
        let release: (v: null) => void = () => undefined;
        const slow = new Promise<null>((r) => { release = r; });
        const a = resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't1', res: fakeRes(), loadTask: jest.fn(), findByKey: () => slow });
        const b = await resolveDuplicateCreate({ userId: 'u1', rawKey: KEY, taskId: 't2', res: fakeRes(), loadTask: async () => null, findByKey: async () => null });
        expect(b).toEqual({ kind: 'in_flight', taskId: 't1' });
        release(null);
        expect(await a).toBeNull();
    });

    it('키 형식이 틀리면 DB 를 조회하지 않는다', async () => {
        const find = jest.fn();
        await resolveDuplicateCreate({ userId: 'u1', rawKey: 'bad', taskId: 't1', res: fakeRes(), loadTask: jest.fn(), findByKey: find });
        expect(find).not.toHaveBeenCalled();
    });
});

describe('normalizedCreateKey', () => {
    it('형식이 맞는 키만 돌려준다 — 저장·조회에 같은 값을 쓴다', () => {
        expect(normalizedCreateKey(` ${KEY} `)).toBe(KEY);
        expect(normalizedCreateKey('short')).toBeUndefined();
        expect(normalizedCreateKey(undefined)).toBeUndefined();
    });
});

describe('claimDelegatedTask — 채팅에서 위임한 작업', () => {
    it('같은 사용자가 같은 목표를 짧은 시간 안에 다시 위임하면 처음 작업 id 를 돌려준다', () => {
        expect(claimDelegatedTask('u1', '엑셀 만들어줘', 12, 't1', 1000)).toBeNull();
        expect(claimDelegatedTask('u1', '엑셀 만들어줘', 12, 't2', 1500)).toBe('t1');
        expect(claimDelegatedTask('u1', '  엑셀 만들어줘  ', 12, 't3', 1600)).toBe('t1'); // 앞뒤 공백 무시
    });

    it('목표·턴 수·사용자가 다르면 별개다', () => {
        claimDelegatedTask('u1', '엑셀 만들어줘', 12, 't1', 1000);
        expect(claimDelegatedTask('u1', 'CSV 만들어줘', 12, 't2', 1100)).toBeNull();
        expect(claimDelegatedTask('u1', '엑셀 만들어줘', 20, 't3', 1100)).toBeNull();
        expect(claimDelegatedTask('u2', '엑셀 만들어줘', 12, 't4', 1100)).toBeNull();
    });

    it('창이 지나면 새 작업으로 본다', () => {
        claimDelegatedTask('u1', '엑셀 만들어줘', 12, 't1', 1000);
        expect(claimDelegatedTask('u1', '엑셀 만들어줘', 12, 't2', 1000 + 10 * 60 * 1000)).toBeNull();
    });

    it('위임이 실패하면 풀어서 다시 위임할 수 있다', () => {
        claimDelegatedTask('u1', '엑셀 만들어줘', 12, 't1', 1000);
        releaseDelegatedTask('u1', '엑셀 만들어줘', 12);
        expect(claimDelegatedTask('u1', '엑셀 만들어줘', 12, 't2', 1100)).toBeNull();
    });
});

describe('claimDelegatedTaskDurable — DB 에 남은 위임 키(재시작 뒤·다른 서버)', () => {
    const WINDOW = 60 * 1000; // AGENT_TASK_DELEGATE_DEDUPE_WINDOW_MS 기본값
    const NOW = 100 * WINDOW + 5000; // 구간 100 의 5초 지점
    const base = { userId: 'u1', goal: '엑셀 만들어줘', maxTurns: 12 };
    type Row = { id: string; created_at: Date };

    it('메모리에 있으면 DB 를 보지 않고 처음 작업 id 를 돌려준다', async () => {
        const findByKey = jest.fn(async () => null);
        await claimDelegatedTaskDurable({ ...base, taskId: 't1', findByKey, now: NOW });
        findByKey.mockClear();
        const r = await claimDelegatedTaskDurable({ ...base, taskId: 't2', findByKey, now: NOW + 100 });
        expect(r.priorTaskId).toBe('t1');
        expect(findByKey).not.toHaveBeenCalled();
    });

    it('처음이면 저장에 쓸 키를 돌려준다 — 같은 구간·같은 위임이면 같은 키', async () => {
        const a = await claimDelegatedTaskDurable({ ...base, taskId: 't1', findByKey: async () => null, now: NOW });
        resetCreateIdempotencyForTest();
        const b = await claimDelegatedTaskDurable({ ...base, taskId: 't2', findByKey: async () => null, now: NOW + 1000 });
        expect(a.priorTaskId).toBeNull();
        expect(a.createKey).toMatch(/^dlg-[a-f0-9]{32}-100$/);
        expect(b.createKey).toBe(a.createKey);
    });

    it('메모리가 비어도(재시작·다른 서버) DB 에 같은 구간 키가 있으면 그 작업을 돌려준다', async () => {
        const first = await claimDelegatedTaskDurable({ ...base, taskId: 't1', findByKey: async () => null, now: NOW });
        resetCreateIdempotencyForTest(); // 재시작
        const stored: Record<string, Row> = { [first.createKey!]: { id: 't1', created_at: new Date(NOW) } };
        const r = await claimDelegatedTaskDurable({ ...base, taskId: 't2', findByKey: async (_u, k) => stored[k] ?? null, now: NOW + 2000 });
        expect(r.priorTaskId).toBe('t1');
        // 찾은 뒤에는 메모리에도 기억한다
        expect(claimDelegatedTask('u1', '엑셀 만들어줘', 12, 't3', NOW + 3000)).toBe('t1');
    });

    it('구간 경계를 넘어도 창 안이면 직전 구간 키로 찾는다', async () => {
        const first = await claimDelegatedTaskDurable({ ...base, taskId: 't1', findByKey: async () => null, now: 101 * WINDOW - 1000 });
        resetCreateIdempotencyForTest();
        const stored: Record<string, Row> = { [first.createKey!]: { id: 't1', created_at: new Date(101 * WINDOW - 1000) } };
        const r = await claimDelegatedTaskDurable({ ...base, taskId: 't2', findByKey: async (_u, k) => stored[k] ?? null, now: 101 * WINDOW + 1000 });
        expect(r.priorTaskId).toBe('t1');
    });

    it('직전 구간 키가 있어도 창보다 오래됐으면 새 작업이다', async () => {
        const first = await claimDelegatedTaskDurable({ ...base, taskId: 't1', findByKey: async () => null, now: 100 * WINDOW + 1000 });
        resetCreateIdempotencyForTest();
        const stored: Record<string, Row> = { [first.createKey!]: { id: 't1', created_at: new Date(100 * WINDOW + 1000) } };
        const r = await claimDelegatedTaskDurable({ ...base, taskId: 't2', findByKey: async (_u, k) => stored[k] ?? null, now: 101 * WINDOW + 30 * 1000 });
        expect(r.priorTaskId).toBeNull();
        expect(r.createKey).toMatch(/-101$/);
    });

    it('DB 조회가 실패해도 위임을 막지 않는다', async () => {
        const r = await claimDelegatedTaskDurable({ ...base, taskId: 't1', findByKey: async () => { throw new Error('db down'); }, now: NOW });
        expect(r.priorTaskId).toBeNull();
        expect(r.createKey).toBeDefined();
    });
});

/**
 * 첨부 내용·요청 범위(하네스 C1, 운영 1.173.6 재현) — 같은 이름에 값만 바꾼 CSV 를 같은 문장으로 다시 위임하자
 * 첫 작업 번호가 돌아왔다. 키가 목표·턴 수만 봤기 때문이다. 첨부 내용 지문과 채팅 요청 id 를 키에 넣는다.
 */
describe('위임 키 — 첨부 내용 지문과 채팅 요청 범위', () => {
    const WINDOW = 60 * 1000;
    const NOW = 100 * WINDOW + 5000;
    const csv = (content: string) => ({ files: [{ name: 'sample-audit.csv', type: 'text/csv', content }] });
    const A = csv('id,code\n1,PINE85\n');
    const B = csv('id,code\n1,LEAF42\n');
    const REQ = '7c0e1a52-0000-4000-8000-bbbbbbbbbbbb';
    type Row = { id: string; created_at: Date };

    it('같은 이름·다른 내용의 파일이면 같은 목표라도 새 작업이다', () => {
        expect(claimDelegatedTask('u1', '첨부 값을 읽어줘', 4, 't1', 1000, { attachments: A })).toBeNull();
        expect(claimDelegatedTask('u1', '첨부 값을 읽어줘', 4, 't2', 1500, { attachments: B })).toBeNull();
        // 같은 내용을 다시 보내면 처음 작업
        expect(claimDelegatedTask('u1', '첨부 값을 읽어줘', 4, 't3', 1600, { attachments: A })).toBe('t1');
    });

    it('이미지 한 장만 바뀌어도 새 작업이다 — 순서만 바뀐 같은 첨부는 같은 작업', () => {
        const img1 = 'data:image/png;base64,AAAA';
        const img2 = 'data:image/png;base64,BBBB';
        expect(claimDelegatedTask('u1', '그림 비교', 4, 't1', 1000, { attachments: { images: [img1, img2] } })).toBeNull();
        expect(claimDelegatedTask('u1', '그림 비교', 4, 't2', 1100, { attachments: { images: [img2, img1] } })).toBe('t1');
        expect(claimDelegatedTask('u1', '그림 비교', 4, 't3', 1200, { attachments: { images: [img1, 'data:image/png;base64,CCCC'] } })).toBeNull();
    });

    it('같은 요청 id 의 재전송은 같은 작업, 다른 요청 id 는 새 작업', () => {
        expect(claimDelegatedTask('u1', '정리해줘', 4, 't1', 1000, { attachments: A, requestId: REQ })).toBeNull();
        expect(claimDelegatedTask('u1', '정리해줘', 4, 't2', 1100, { attachments: A, requestId: REQ })).toBe('t1');
        expect(claimDelegatedTask('u1', '정리해줘', 4, 't3', 1200, { attachments: A, requestId: 'another-request-0001' })).toBeNull();
    });

    it('첨부·요청 id 가 없으면 종전 키와 같다(기존 위임·DB 행과 호환)', async () => {
        const { createHash } = await import('crypto');
        const legacy = createHash('sha256').update('12\n엑셀 만들어줘').digest('hex').slice(0, 32);
        const r = await claimDelegatedTaskDurable({ userId: 'u1', goal: '엑셀 만들어줘', maxTurns: 12, taskId: 't1', findByKey: async () => null, now: NOW });
        expect(r.createKey).toBe(`dlg-${legacy}-100`);
    });

    it('요청 id 가 있으면 DB 키에 시간 구간이 없다 — 재시작 뒤 창이 지나도 같은 요청은 같은 작업', async () => {
        const first = await claimDelegatedTaskDurable({ userId: 'u1', goal: '정리해줘', maxTurns: 4, taskId: 't1', attachments: A, requestId: REQ, findByKey: async () => null, now: NOW });
        expect(first.createKey).toMatch(/^dlg-[a-f0-9]{32}-r$/);
        resetCreateIdempotencyForTest(); // 재시작
        const stored: Record<string, Row> = { [first.createKey!]: { id: 't1', created_at: new Date(NOW) } };
        const later = NOW + 30 * WINDOW; // 창(60초)을 한참 지나서
        const again = await claimDelegatedTaskDurable({ userId: 'u1', goal: '정리해줘', maxTurns: 4, taskId: 't2', attachments: A, requestId: REQ, findByKey: async (_u, k) => stored[k] ?? null, now: later });
        expect(again.priorTaskId).toBe('t1');
        // 찾은 뒤엔 메모리도 같은 키로 기억한다(메모리·DB 키 일치)
        expect(claimDelegatedTask('u1', '정리해줘', 4, 't3', later + 100, { attachments: A, requestId: REQ })).toBe('t1');
    });

    it('재시작 뒤 같은 요청이라도 첨부 내용이 다르면 DB 의 이전 작업을 돌려주지 않는다', async () => {
        const first = await claimDelegatedTaskDurable({ userId: 'u1', goal: '정리해줘', maxTurns: 4, taskId: 't1', attachments: A, requestId: REQ, findByKey: async () => null, now: NOW });
        resetCreateIdempotencyForTest();
        const stored: Record<string, Row> = { [first.createKey!]: { id: 't1', created_at: new Date(NOW) } };
        const r = await claimDelegatedTaskDurable({ userId: 'u1', goal: '정리해줘', maxTurns: 4, taskId: 't2', attachments: B, requestId: REQ, findByKey: async (_u, k) => stored[k] ?? null, now: NOW + 1000 });
        expect(r.priorTaskId).toBeNull();
        expect(r.createKey).not.toBe(first.createKey);
    });

    it('요청 id 없이 첨부만 있으면 종전처럼 60초 창 + 구간 키(지문 포함)', async () => {
        const a = await claimDelegatedTaskDurable({ userId: 'u1', goal: '정리해줘', maxTurns: 4, taskId: 't1', attachments: A, findByKey: async () => null, now: NOW });
        resetCreateIdempotencyForTest();
        const b = await claimDelegatedTaskDurable({ userId: 'u1', goal: '정리해줘', maxTurns: 4, taskId: 't2', attachments: B, findByKey: async () => null, now: NOW });
        expect(a.createKey).toMatch(/-100$/);
        expect(b.createKey).toMatch(/-100$/);
        expect(a.createKey).not.toBe(b.createKey);
    });

    it('실패한 위임을 풀 때도 같은 범위로 푼다', () => {
        claimDelegatedTask('u1', '정리해줘', 4, 't1', 1000, { attachments: A, requestId: REQ });
        releaseDelegatedTask('u1', '정리해줘', 4, { attachments: A, requestId: REQ });
        expect(claimDelegatedTask('u1', '정리해줘', 4, 't2', 1100, { attachments: A, requestId: REQ })).toBeNull();
    });
});
