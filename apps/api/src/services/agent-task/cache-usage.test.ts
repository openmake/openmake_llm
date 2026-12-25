import { CacheUsageTally } from './cache-usage';
import { assertWithinLimits } from './types';

describe('CacheUsageTally — 작업의 캐시 적중 프롬프트 토큰 누적', () => {
    it('서버가 한 번도 값을 주지 않으면 저장할 것이 없다(0 으로 꾸미지 않는다)', () => {
        const tally = new CacheUsageTally();
        tally.add({ prompt_tokens: 100, completion_tokens: 5 });
        tally.add(undefined);
        expect(tally.snapshot()).toEqual({});
    });

    it('값을 준 호출의 적중 토큰과 그 호출의 입력 토큰을 함께 누적한다', () => {
        const tally = new CacheUsageTally();
        tally.add({ prompt_tokens: 100, cached_prompt_tokens: 0 });
        tally.add({ prompt_tokens: 150, cached_prompt_tokens: 100 });
        expect(tally.snapshot()).toEqual({ cachedPromptTokens: 100, cacheReportedPromptTokens: 250 });
    });

    it('값을 주지 않은 호출은 분모(입력 토큰)에도 넣지 않는다 — 적중률이 낮게 보이지 않게', () => {
        const tally = new CacheUsageTally();
        tally.add({ prompt_tokens: 100, cached_prompt_tokens: 60 });
        tally.add({ prompt_tokens: 900 });
        expect(tally.snapshot()).toEqual({ cachedPromptTokens: 60, cacheReportedPromptTokens: 100 });
    });

    it('예산에는 적중분만 낮게 세고, 서버가 값을 주지 않으면 전액이다', () => {
        const tally = new CacheUsageTally();
        tally.add({ prompt_tokens: 900, completion_tokens: 100 });
        expect(tally.budgetTokens(1000)).toBe(1000);
        tally.add({ prompt_tokens: 1000, completion_tokens: 50, cached_prompt_tokens: 800 });
        expect(tally.budgetTokens(2050)).toBe(2050 - 720); // 800 의 0.9
    });

    it('적중분을 입력보다 많게 보고해도 예산이 그보다 더 줄지 않는다', () => {
        const tally = new CacheUsageTally();
        tally.add({ prompt_tokens: 100, cached_prompt_tokens: 5000 });
        expect(tally.snapshot()).toEqual({ cachedPromptTokens: 100, cacheReportedPromptTokens: 100 });
        // 견주는 것은 호출마다다 — 누적으로 견주면 이 5000 이 다음 호출의 새 입력을 깎는다
        tally.add({ prompt_tokens: 10_000, cached_prompt_tokens: 0 });
        expect(tally.budgetTokens(10_100)).toBe(10_100 - 90);
    });

    it('거의 다 적중이어도 실제 누적의 둘째 상한(기본 3배)까지만 간다', () => {
        const tally = new CacheUsageTally();
        tally.add({ prompt_tokens: 3_000_000, cached_prompt_tokens: 3_000_000 });
        const check = (total: number) => () => assertWithinLimits(new AbortController().signal, Date.now(), 0, tally.budgetTokens(total));
        expect(check(3_000_000)).not.toThrow();
        expect(check(3_000_001)).toThrow('token_limit');
        // 서브에이전트에 넘기는 남은 예산(상한 - 이 수)을 다 써도 실제 누적은 둘째 상한을 넘지 않는다
        for (const total of [0, 900_000, 2_000_000, 3_000_000]) expect(total + (1_000_000 - tally.budgetTokens(total))).toBeLessThanOrEqual(3_000_000);
    });

    it('운영에서 산출물 없이 끝난 실행(2026-12-25)을 새 규칙으로 세면 25만이다', () => {
        const tally = new CacheUsageTally();
        tally.add({ prompt_tokens: 685_903, cached_prompt_tokens: 607_302 });
        expect(749_859 - Math.floor(607_302 * 0.9)).toBe(203_288); // 적중분만 낮춘 값
        expect(tally.budgetTokens(749_859)).toBe(249_953); // 실제 누적의 3분의 1이 더 커서 둘째 상한 쪽이 가깝다
    });

    it('재개는 저장된 값에서 이어 센다 — 저장된 값이 없으면(NULL) 없는 채로 시작', () => {
        const resumed = new CacheUsageTally();
        resumed.restore({ cached_prompt_tokens: 40, cache_reported_prompt_tokens: 100 });
        resumed.add({ prompt_tokens: 50, cached_prompt_tokens: 50 });
        expect(resumed.snapshot()).toEqual({ cachedPromptTokens: 90, cacheReportedPromptTokens: 150 });

        // 호출별로 견주기 전에 저장된 행 — 적중분이 입력보다 많으면 입력까지만 믿는다
        const old = new CacheUsageTally();
        old.restore({ cached_prompt_tokens: 5000, cache_reported_prompt_tokens: 100 });
        expect(old.snapshot()).toEqual({ cachedPromptTokens: 100, cacheReportedPromptTokens: 100 });

        const empty = new CacheUsageTally();
        empty.restore({ cached_prompt_tokens: null, cache_reported_prompt_tokens: null });
        empty.restore(undefined);
        expect(empty.snapshot()).toEqual({});
    });
});
