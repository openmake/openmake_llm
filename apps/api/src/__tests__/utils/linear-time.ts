/**
 * 글이 길어질 때 걸리는 시간이 글 길이에 비례하는가 — 정규식이 같은 자리를 되풀이해 훑지 않는지 본다.
 *
 * 벽시계를 한 번 재서 한도와 견주면 느린 장비에서는 괜찮은 코드가 걸리고, 빠른 장비에서는 제곱인 코드가 지나간다. 그래서 여러 번 잰
 * 가장 빠른 값으로, 길이를 두 배로 늘렸을 때 몇 배가 되는지를 본다(비례하면 2배, 제곱이면 4배).
 *
 * 그래도 장비가 한쪽 길이를 재는 내내 바쁘면 비가 한도를 넘는다. 한도를 넘으면 처음부터 다시 재고, 잴 때마다 넘을 때만 비례하지
 * 않는다고 본다 — 제곱인 코드는 몇 번을 재도 4배다.
 */
const RUNS = 3;
/** 이보다 빨리 끝나면 몇 배인지 재지 않는다 — 짧은 시간의 비는 잡음이다 */
const TOO_FAST_TO_COMPARE_MS = 100;
const MAX_RATIO = 3;
/** 한도를 넘었을 때 처음 잰 것까지 모두 몇 번 재는가 */
const ATTEMPTS = 3;

function fastest(run: () => unknown): number {
    let best = Infinity;
    for (let i = 0; i < RUNS && best > TOO_FAST_TO_COMPARE_MS; i++) {
        const startedAt = performance.now();
        run();
        best = Math.min(best, performance.now() - startedAt);
    }
    return best;
}

function measureOnce(run: (text: string) => unknown, unit: string, length: number): string | null {
    const textOf = (chars: number): string => unit.repeat(Math.ceil(chars / unit.length));
    const long = fastest(() => run(textOf(length * 2)));
    if (long <= TOO_FAST_TO_COMPARE_MS) return null;
    const short = fastest(() => run(textOf(length)));
    const ratio = long / short;
    return ratio > MAX_RATIO ? `${JSON.stringify(unit)} ${length}자 ${short.toFixed(0)}ms → 두 배 ${long.toFixed(0)}ms (${ratio.toFixed(1)}배)` : null;
}

/** `unit` 을 이어 `length` 자로 만든 글과 그 두 배인 글에 `run` 을 돌린다. 잴 때마다 비례하지 않으면 마지막 까닭을, 괜찮으면 null 을 돌려준다 */
export function slowerThanLinear(run: (text: string) => unknown, unit: string, length: number): string | null {
    let reason: string | null = null;
    for (let i = 0; i < ATTEMPTS; i++) {
        reason = measureOnce(run, unit, length);
        if (reason === null) return null;
    }
    return reason;
}
