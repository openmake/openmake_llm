/** 길이로 끝난 답의 안내문 — 사람에게만 보이고 다음 턴의 모델에는 가지 않는다 */
import { getOutputLimitNotice, withoutLimitNotices } from '../chat-output-limit';

it.each(['ko', 'en', 'ja', 'zh', 'es', 'de', 'fr'])('앞 답에 붙은 %s 안내문을 뺀다 — 뒤에 이어 붙은 글은 남긴다', (lang) => {
    for (const end of ['length', 'time_limit', 'repetition'] as const) for (const artifact of [false, true]) {
        const notice = getOutputLimitNotice(end, lang, artifact);
        expect(withoutLimitNotices([{ role: 'assistant', content: `앞 답\n\n${notice}` }])).toEqual([{ role: 'assistant', content: '앞 답' }]);
        expect(withoutLimitNotices([{ role: 'assistant', content: `앞 답\n\n${notice}\n\n출처 1` }])?.[0].content).toMatch(/^앞 답\s+출처 1$/);
    }
});

it('답이 앞에서 같은 글을 옮겨 적었으면 끝에 붙은 것만 뺀다', () => {
    const notice = getOutputLimitNotice('length', 'ko');
    expect(withoutLimitNotices([{ role: 'assistant', content: `안내는 "${notice}" 입니다\n\n${notice}` }])?.[0].content).toBe(`안내는 "${notice}" 입니다`);
});

it('사용자의 글과 보통 답은 그대로다', () => {
    const history = [{ role: 'user', content: getOutputLimitNotice('length', 'ko') }, { role: 'assistant', content: '보통 답 ' }];
    expect(withoutLimitNotices(history)).toEqual(history);
    expect(withoutLimitNotices(undefined)).toBeUndefined();
});
