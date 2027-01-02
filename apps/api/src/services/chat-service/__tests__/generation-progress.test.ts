/**
 * 만드는 중 알림 — 조각은 오는데 화면에 나오는 글이 없을 때만, 조용한 구간마다 한 번, 내용 없이 알린다.
 */
import { createGenerationProgress } from '../generation-progress';
import { GENERATION_PROGRESS_QUIET_MS as QUIET } from '../../../config/runtime-limits-thinking';

let sent: unknown[];
const setup = () => {
    const shown: string[] = [];
    const progress = createGenerationProgress((e) => sent.push(e));
    return { shown, progress, onToken: progress.track((token, thinking) => shown.push(token || thinking || '')) };
};
const event = (making: string) => ({ type: 'generation_progress', message: '', metadata: { making } });
/** ms 동안 100ms 마다 조각이 온다 */
const chunks = (on: { onChunk?: () => void }, ms: number) => { for (let t = 0; t <= ms; t += 100) { on.onChunk?.(); jest.advanceTimersByTime(100); } };

beforeEach(() => { jest.useFakeTimers(); sent = []; });
afterEach(() => { jest.useRealTimers(); });

it('글 없는 조각이 이어지면 한 번 알리고, 도구 호출이 시작되면 그렇게 바꿔 알린다', () => {
    const on = setup().progress.call();
    chunks(on, QUIET - 200);
    expect(sent).toEqual([]);
    chunks(on, QUIET * 3);
    expect(sent).toEqual([event('answer')]);
    on.onToolCallStart?.();
    chunks(on, QUIET * 3);
    expect(sent).toEqual([event('answer'), event('tool')]);
});

it.each([['글', '가', undefined], ['추론', '', '생각']])('%s이 계속 나가면 알리지 않고, 멈췄다가 다시 조용해지면 새로 알린다', (_name, token, thinking) => {
    const { progress, onToken, shown } = setup();
    const on = progress.call();
    for (let i = 0; i < 50; i += 1) { on.onChunk?.(); onToken(token, thinking); jest.advanceTimersByTime(100); }
    expect(sent).toEqual([]);
    expect(shown).toHaveLength(50);
    chunks(on, QUIET * 2);
    on.onChunk?.(); onToken(token, thinking);
    chunks(on, QUIET * 2);
    expect(sent).toEqual([event('answer'), event('answer')]);
});

it('빈 글은 나간 것으로 치지 않는다', () => {
    const { progress, onToken } = setup();
    const on = progress.call();
    for (let t = 0; t <= QUIET; t += 100) { on.onChunk?.(); onToken('', undefined); jest.advanceTimersByTime(100); }
    on.onChunk?.();
    expect(sent).toEqual([event('answer')]);
});

it('모델이 아무것도 보내지 않은 시간은 세지 않는다', () => {
    const { progress, onToken } = setup();
    const on = progress.call();
    on.onChunk?.(); onToken('가');
    jest.advanceTimersByTime(QUIET * 10);
    on.onChunk?.();
    expect(sent).toEqual([]);
});

it('호출이 바뀌면 처음부터 다시 잰다', () => {
    const { progress } = setup();
    const first = progress.call();
    first.onToolCallStart?.();
    chunks(first, QUIET * 2);
    const started = jest.fn();
    const second = progress.call(started);
    chunks(second, QUIET - 200);
    expect(sent).toEqual([event('tool')]);
    chunks(second, 400);
    expect(sent).toEqual([event('tool'), event('answer')]);
    second.onToolCallStart?.();
    expect(started).toHaveBeenCalledTimes(1);
});
