/**
 * 평균의 붓스트랩 구간 — PURE, 결정적. 값을 복원 추출해 평균을 되풀이해 내고 양쪽 꼬리를 자른다. 시드가 같으면 같은 구간이다.
 *
 * 짝 비교(evaluation/paired-comparison)와 승격 게이트(rsi/gate)가 함께 쓴다. rsi/ 는 평가기 안쪽을 불러올 수 없어 여기에 둔다.
 * 승격 판정이 이 셈에 달려 있어 Ring 0 에 고정한다(scripts/ci/rsi-ring0.mjs).
 *
 * @module utils/bootstrap
 */

/** 되풀이 수 기본값 */
export const BOOTSTRAP_ITERS_DEFAULT = 2000;
/** 95% 구간의 한쪽 꼬리 */
export const CI_TAIL = 0.025;

/** mulberry32 — 시드 고정 의사 난수 [0,1) */
function seededRandom(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** 값의 순서가 다르면 구간도 조금 다르다 — 견줄 것끼리는 같은 순서로 준다. 값이 없으면 [0, 0] */
export function bootstrapMeanInterval(values: readonly number[], opts: { seed: number; iterations?: number; tail?: number }): [number, number] {
    if (values.length === 0) return [0, 0];
    const { seed, iterations = BOOTSTRAP_ITERS_DEFAULT, tail = CI_TAIL } = opts;
    const rand = seededRandom(seed);
    const means: number[] = [];
    for (let i = 0; i < iterations; i++) {
        let sum = 0;
        for (let j = 0; j < values.length; j++) sum += values[Math.floor(rand() * values.length)];
        means.push(sum / values.length);
    }
    means.sort((a, b) => a - b);
    return [means[Math.floor(tail * iterations)], means[Math.max(0, Math.ceil((1 - tail) * iterations) - 1)]];
}
