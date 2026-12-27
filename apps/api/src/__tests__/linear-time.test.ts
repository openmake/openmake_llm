/**
 * 글 길이에 비례하는지 재는 도구(utils/linear-time) — 장비가 잠깐 바빠 튄 값에는 걸리지 않고, 제곱 시간인 코드는 여전히 걸린다.
 */
import { slowerThanLinear } from './utils/linear-time';

/** 진짜 시계 대신 `run` 이 쓴 시간만큼 가는 시계 — 장비 속도와 무관하게 같은 결과가 나온다 */
function withFakeClock(costMs: (chars: number, call: number) => number): { run: (text: string) => void; calls: () => number } {
    let now = 0;
    let calls = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => now);
    return { run: (text) => { now += costMs(text.length, calls++); }, calls: () => calls };
}
afterEach(() => jest.restoreAllMocks());

const LENGTH = 1000;
const linear = (chars: number): number => (chars / LENGTH) * 60;

it('처음 잴 때만 한도를 넘으면 다시 재서 지나간다', () => {
    // 두 배인 글을 재는 첫 세 번이 모두 느렸다(12-27 CI: 34ms → 110ms)
    const { run, calls } = withFakeClock((chars, call) => linear(chars) * (call < 3 ? 2 : 1));
    expect(slowerThanLinear(run, 'a', LENGTH)).toBeNull();
    expect(calls()).toBeGreaterThan(4); // 다시 쟀다
});

it('비례하는 코드는 한 번만 잰다', () => {
    const { run, calls } = withFakeClock(linear);
    expect(slowerThanLinear(run, 'a', LENGTH)).toBeNull();
    expect(calls()).toBe(4); // 긴 글 3번, 짧은 글 1번(100ms 아래면 더 재지 않는다)
});

it('잴 때마다 한도를 넘으면 까닭을 돌려준다', () => {
    const { run } = withFakeClock((chars) => (chars / LENGTH) ** 2 * 60);
    expect(slowerThanLinear(run, 'ab', LENGTH)).toBe('"ab" 1000자 60ms → 두 배 240ms (4.0배)');
});

it('되풀이해 훑는 진짜 정규식은 진짜 시계로 재도 걸린다', () => {
    // 제곱(4배)은 한도(3배)와 가까워, 짧은 글을 재는 동안만 바빠도 놓친다 — 4배를 가리는 것은 위의 가짜 시계 시험이 본다. 여기서는 글이
    // 두 배면 수천 배 걸리는 것을 써서, 짧은 글(0.1ms 안팎)이 몇십 ms 튀어도 비가 한도 아래로 내려가지 않는다.
    const exponential = /(a+)+b/;
    expect(slowerThanLinear((text) => exponential.test(text), 'a', 13)).toMatch(/두 배/);
});
