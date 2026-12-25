/**
 * 끊긴 호출의 토큰 어림.
 */
import { estimateMessageTokens, estimateTokens } from '../../../llm/model-pool';
import type { ChatMessage } from '../../../llm/types';
import { estimateCall, estimateText } from '../token-estimate';

const TEXTS = ['', 'hello world', '회의를 세 시로 옮겨 주세요', '日本語のテキスト', 'ＡＢＣ', 'naïve café — ½', '{"id":1,"path":"src/a.ts"}', '이모지 🙂 섞임'];
const user = (content: string): ChatMessage => ({ role: 'user', content });
const tool = (content: string): ChatMessage => ({ role: 'tool', content });

// 묶어 두지 않고 갈라진 것을 알기만 한다. 라우팅용 값을 일부러 바꿨으면 이 시험의 기대를 고치고, 평가의 값을 따라 바꿀지는 따로 정한다(Ring 0)
test('라우팅용 추정기(llm/model-pool)에서 베낀 값이 지금은 그쪽과 같다', () => {
    for (const text of TEXTS) expect(estimateText(text)).toBe(estimateTokens(text));
    const messages = TEXTS.map(user);
    expect(estimateCall(messages, undefined, '')).toBe(estimateMessageTokens(messages));
});

test('이미지는 환경 변수(LLM_POOL_TOKENS_PER_IMAGE)와 상관없이 장마다 1,500 이다', () => {
    expect(estimateCall([{ ...user(''), images: ['a', 'b'] }], undefined, '')).toBe(4 + 2 * 1500);
});

test.each([
    ['JSON', '{"ok":true,"path":"src/a.ts"}'], ['숫자 배열', '[1,2,3,4,5,6]'], ['빈 배열', '[]'], ['앞에 글이 붙은 JSON', 'Result: {"ok":true}'],
    ['울타리 친 JSON', '```json\n{"ok":true}\n```'], ['XML', '<files><file name="a.ts"/></files>'], ['base64', 'aGVsbG8gd29ybGQgaGVsbG8='], ['한국어 글', '파일을 찾지 못했습니다.'],
])('도구 결과는 모양을 가리지 않고 올려 센다 — %s', (_name, content) => {
    const plain = estimateText(content);
    expect(estimateCall([tool(content)], undefined, '')).toBe(4 + Math.ceil(plain * 1.7));
    // 사람과 모델의 글은 그대로다 — 대부분이 산문이다
    expect(estimateCall([user(content)], undefined, '')).toBe(4 + plain);
});
