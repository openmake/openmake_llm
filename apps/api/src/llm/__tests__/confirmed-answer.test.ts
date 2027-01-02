/** 끊긴 글에서 답으로 확인된 글만 남기기 — 태그가 없거나 코드로 적은 태그면 받은 글 그대로다 */
import { confirmedAnswerOf } from '../reasoning-tag-parser';

it.each([
    ['빈 글', ' ', ''],
    ['여는 태그의 앞부분만', '<thin', ''],
    ['닫히지 않은 추론', '<think>생각', ''],
    ['답 뒤의 닫히지 않은 추론', '답<think>생각', '답'],
    ['답 뒤의 여는 태그 앞부분', '답 <thi', '답 '],
    ['닫힌 추론 뒤의 답', '<think>생각</think>답', '답'],
    ['닫힌 추론 뒤에 다시 연 추론', '<think>하나</think>답<think>둘', '답'],
    ['여는 태그 없이 닫힌 추론', '생각</think>답', '답'],
    ['태그 없는 글', '  if (a < b) {\n    답\n', '  if (a < b) {\n    답\n'],
    ['코드로 적은 태그', '`<think>` 태그는 추론을 감쌉니다', '`<think>` 태그는 추론을 감쌉니다'],
    ['코드 블록 안의 태그', '```html\n<think>\n예시', '```html\n<think>\n예시'],
])('%s', (_name, partial, expected) => { expect(confirmedAnswerOf(partial)).toBe(expected); });
