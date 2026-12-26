/** 스킬을 만들어 달라는 말의 판정 — 조사와 꾸밈말이 어떻게 놓여도 같고, 공백이 아주 길어도 금방 끝난다. */
import { isSkillAuthorIntent } from '../skill-author-intent';

it.each(['스킬 만들어줘', '스킬을 만들어줘', '스킬 하나 만들어줘', '스킬을 하나 새로 만들어줘', '스킬  을\n하나   새로  등록해줘', '스킬생성', '이걸 스킬로 저장해줘'])('만들어 달라는 말이다 — %j', (text) => {
    expect(isSkillAuthorIntent(text)).toBe(true);
});

it.each(['스킬이 뭐야?', '스킬 목록 보여줘', '스킬 새로 하나 만들어줘', '스킬을을 만들어줘', '만들어 둔 스킬'])('만들어 달라는 말이 아니다 — %j', (text) => {
    expect(isSkillAuthorIntent(text)).toBe(false);
});

it('공백이 아주 길어도 금방 판정한다', () => {
    for (const lead of ['스킬', '스킬을', '스킬 하나', '스킬을 하나 새로']) for (const space of [' ', '\n', '\u3000']) {
        const text = `${lead}${space.repeat(100_000)}x`;
        const started = performance.now();
        expect([lead, isSkillAuthorIntent(text)]).toEqual([lead, false]);
        expect([lead, performance.now() - started < 1_000]).toEqual([lead, true]);
    }
});
