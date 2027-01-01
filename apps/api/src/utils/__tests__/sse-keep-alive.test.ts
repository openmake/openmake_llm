import { EventEmitter } from 'events';
import type { Response } from 'express';
import { startSseKeepAlive } from '../sse-keep-alive';

const COMMENT = ': keep-alive\n\n';

function fakeRes(state: { destroyed?: boolean; writableEnded?: boolean } = {}) {
    const sent: string[] = [];
    const res = Object.assign(new EventEmitter(), {
        destroyed: false, writableEnded: false, writableNeedDrain: false,
        write: (text: string) => { sent.push(text); return true; },
        ...state,
    });
    return { res, sent, sse: startSseKeepAlive(res as unknown as Response, 15_000) };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

describe('startSseKeepAlive', () => {
    it('조용한 동안 15초마다 주석 줄을 보낸다', () => {
        const { sent } = fakeRes();
        jest.advanceTimersByTime(14_999);
        expect(sent).toEqual([]);
        jest.advanceTimersByTime(1);
        expect(sent).toEqual([COMMENT]);
        jest.advanceTimersByTime(25_000);
        expect(sent).toEqual([COMMENT, COMMENT]);
    });

    it('마지막으로 보낸 때부터 잰다 — 이벤트가 이어지면 주석이 끼지 않는다', () => {
        const { sent, sse } = fakeRes();
        for (let i = 0; i < 5; i++) { jest.advanceTimersByTime(10_000); sse.write(`data: ${i}\n\n`); }
        expect(sent).toEqual([0, 1, 2, 3, 4].map((i) => `data: ${i}\n\n`));
        jest.advanceTimersByTime(15_000);
        expect(sent.at(-1)).toBe(COMMENT);
    });

    it('멈춘 뒤에는 보내지 않고, 뒤의 write 가 타이머를 다시 켜지 않는다', () => {
        const { res, sent, sse } = fakeRes();
        sse.stop();
        sse.write('data: [DONE]\n\n');
        expect(jest.getTimerCount()).toBe(0);
        expect(res.listenerCount('close')).toBe(0);
        jest.advanceTimersByTime(60_000);
        expect(sent).toEqual(['data: [DONE]\n\n']);
    });

    it('연결이 닫히면 타이머가 남지 않는다', () => {
        const { res, sent } = fakeRes();
        res.emit('close');
        expect(jest.getTimerCount()).toBe(0);
        jest.advanceTimersByTime(60_000);
        expect(sent).toEqual([]);
    });

    it.each(['destroyed', 'writableEnded'] as const)('close 를 듣기 전에 끝난 응답(%s)에는 쓰지 않고 멈춘다', (state) => {
        const { res, sent } = fakeRes();
        res[state] = true;
        jest.advanceTimersByTime(15_000);
        expect(sent).toEqual([]);
        expect(jest.getTimerCount()).toBe(0);
    });

    it.each(['destroyed', 'writableEnded'] as const)('시작할 때 이미 끝난 응답(%s)에는 타이머도 리스너도 걸지 않고 쓰지 않는다', (state) => {
        const { res, sent, sse } = fakeRes({ [state]: true });
        expect(jest.getTimerCount()).toBe(0);
        expect(res.listenerCount('close')).toBe(0);
        sse.write('data: 1\n\n');
        sse.stop();
        jest.advanceTimersByTime(60_000);
        expect(sent).toEqual([]);
        expect(jest.getTimerCount()).toBe(0);
    });

    it.each(['destroyed', 'writableEnded'] as const)('도중에 끝난 응답(%s)에는 이벤트도 쓰지 않는다', (state) => {
        const { res, sent, sse } = fakeRes();
        sse.write('data: 1\n\n');
        res[state] = true;
        sse.write('data: 2\n\n');
        expect(sent).toEqual(['data: 1\n\n']);
    });

    it('받는 쪽이 밀려 있으면 더 쌓지 않고, 풀리면 다시 보낸다', () => {
        const { res, sent } = fakeRes();
        res.writableNeedDrain = true;
        jest.advanceTimersByTime(30_000);
        expect(sent).toEqual([]);
        res.writableNeedDrain = false;
        jest.advanceTimersByTime(15_000);
        expect(sent).toEqual([COMMENT]);
    });
});
