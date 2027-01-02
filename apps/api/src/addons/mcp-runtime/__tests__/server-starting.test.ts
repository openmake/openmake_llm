/** 시작을 정한 시간까지만 기다리기 — 0 이면 끝까지 기다리고, 기다림이 끝난 뒤의 실패는 따로 알린다 */
import { settledWithin } from '../server-starting';

const after = <T>(ms: number, end: () => T): Promise<T> => new Promise((resolve, reject) => { setTimeout(() => { try { resolve(end()); } catch (e) { reject(e); } }, ms); });
const fail = (): never => { throw new Error('시작 실패'); };

it('그 안에 끝나면 결과를, 실패하면 그 실패를 그대로 준다', async () => {
    const late = jest.fn();
    await expect(settledWithin(after(5, () => 'ok'), 500, late)).resolves.toEqual({ value: 'ok' });
    await expect(settledWithin(after(5, fail), 500, late)).rejects.toThrow('시작 실패');
    expect(late).not.toHaveBeenCalled();
});

it('넘으면 null 이고, 그 뒤의 실패는 한 번 알린다', async () => {
    const late = jest.fn();
    await expect(settledWithin(after(40, fail), 5, late)).resolves.toBeNull();
    expect(late).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 80));
    expect(late.mock.calls).toEqual([[expect.objectContaining({ message: '시작 실패' })]]);
});

it('0 이면 끝까지 기다린다', async () => {
    await expect(settledWithin(after(40, () => 'ok'), 0, jest.fn())).resolves.toEqual({ value: 'ok' });
});
