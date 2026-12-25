import { bootstrapMeanInterval } from '../bootstrap';
import { comparePaired } from '../../evaluation/paired-comparison';

describe('평균의 붓스트랩 구간', () => {
    const values = [0, 0, 1, 0, -1 / 3, 1, 0, 0, 2 / 3, 0];

    it('시드가 같으면 같은 구간이고, 평균을 감싼다', () => {
        const [low, high] = bootstrapMeanInterval(values, { seed: 7 });
        expect(bootstrapMeanInterval(values, { seed: 7 })).toEqual([low, high]);
        expect(bootstrapMeanInterval(values, { seed: 8, iterations: 50 })).not.toEqual(bootstrapMeanInterval(values, { seed: 7, iterations: 50 }));
        const mean = values.reduce((a, b) => a + b, 0) / values.length;
        expect(low).toBeLessThan(mean);
        expect(high).toBeGreaterThan(mean);
    });

    it('꼬리를 좁히면 구간이 넓어지고, 값이 모두 같으면 폭이 없다', () => {
        const [wide, narrow] = [0.005, 0.2].map((tail) => bootstrapMeanInterval(values, { seed: 7, tail }));
        expect(wide[1] - wide[0]).toBeGreaterThan(narrow[1] - narrow[0]);
        expect(bootstrapMeanInterval([-1, -1, -1], { seed: 7 })).toEqual([-1, -1]);
        expect(bootstrapMeanInterval([], { seed: 7 })).toEqual([0, 0]);
    });

    it('짝 비교가 내는 구간과 같다', () => {
        const rates = (side: number[]) => Object.fromEntries(side.map((v, i) => [`k${i}`, v]));
        const paired = comparePaired(rates(values.map(() => 0)), rates(values), { seed: 7, iterations: 500 });
        expect(paired.ci).toEqual(bootstrapMeanInterval(values, { seed: 7, iterations: 500 }));
    });
});
