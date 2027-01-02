/** 다 쓰지 못한 글에 추론 태그가 있는가 */
import { mentionsReasoningTag } from '../reasoning-tag-parser';

it.each([
    '<think>생각', '생각</think>답', '표시는 `<think>` 입니다', '<THINK>생각', '< think >생각', '생각<\n/think>답', '<think type="a">생각', '<think/>답',
    '생각</t', '생각</thi', '답 <thin', '<th', '생각</think',
])('있다: %j', (text) => { expect(mentionsReasoningTag(text)).toBe(true); });

it.each([
    '하나 둘', '1 < 2 이고 a<b', '<table><thead><tr><th>머리</th></tr>', 'I think so', 'x <', '예시 <ThinkPad> 모델', 'if (x < thinkingBudget) {', '조건은 x < t', 'x < think',
])('없다: %j', (text) => { expect(mentionsReasoningTag(text)).toBe(false); });
