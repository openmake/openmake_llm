/** 끊긴 답에서 저장할 글 — 추론 태그의 글자가 있으면 본문을 남기지 않고, 없으면 받은 글 그대로다(아티팩트 마크업만 걷는다) */
import { visiblePartialAnswer } from '../interrupted-answer';

it.each([
    '<think>생각', '<think>생각</think>답', '생각</think>답', '답<think>다시', '답 `42`<think>다시',
    '표시는 `<think>` 입니다', '```\n<think>예시</think>\n```\n끝', '예시 `x </think> y` 끝', '``a ` </think>`` 끝', '답<think>표시 `</think>` 뒤도 추론',
    '<THINK>생각', '< think >생각', '생각</ Think >답', '생각<\n/think>답', '<think type="a">생각', '<think/>답', '생각 < /think>답',
    '생각</t', '생각</thi', '답 <thin', '<th', '생각</think', '답<T',
    '앞 <artifact id="a" kind="code" title="t">\n<think>\n</artifact> 뒤',
])('태그의 글자가 있으면 비운다: %j', (received) => { expect(visiblePartialAnswer(received)).toBe(''); });

it.each([
    '하나 둘', '  앞뒤 빈칸 \n', '1 < 2 이고 a<b', '<b>굵게</b> <table><tr><th>머리</th></tr></table>', 'I think so', 'x <', '예시 <ThinkPad> 모델', 'if (x < thinkingBudget) {', '조건은 x < t', 'x < think', 'x <\nthin', 'a < think)', '<thead>', '`code` 와 ```\n열린 블록',
])('없으면 받은 글 그대로다: %j', (received) => { expect(visiblePartialAnswer(received)).toBe(received); });

it('아티팩트 마크업만 걷는다', () => {
    expect(visiblePartialAnswer('앞\n<artifact id="a" kind="code" title="t">\nprint(1)')).toBe('앞');
});
