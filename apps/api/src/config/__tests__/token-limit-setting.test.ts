/** 토큰 한도 설정 — 비우면 "제한 없음"(0)으로 저장하고, 숫자가 아닌 값은 받지 않는다. */
import { SETTING_DEFS_BY_KEY } from '../system-settings-registry';

describe.each(['LLM_HOURLY_TOKEN_LIMIT', 'LLM_WEEKLY_TOKEN_LIMIT'])('%s', (key) => {
    const validate = SETTING_DEFS_BY_KEY.get(key)!.validate;
    it.each([['', '0'], ['  ', '0'], ['0', '0'], [' 1000 ', '1000']])('%j → %j', (raw, saved) => {
        expect(validate.parse(raw)).toBe(saved);
    });
    it.each(['-1', '1.5', 'abc'])('%j 는 거절', (raw) => {
        expect(validate.safeParse(raw).success).toBe(false);
    });
});
