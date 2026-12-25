/**
 * 끊긴 호출의 토큰 어림.
 */
import { MODEL_POOL_CONFIG } from '../../../config/model-pool';
import { estimateMessageTokens, estimateTokens } from '../../../llm/model-pool';
import type { ChatMessage } from '../../../llm/types';
import { estimateCall, estimateText } from '../token-estimate';

const TEXTS = ['', 'hello world', '회의를 세 시로 옮겨 주세요', '日本語のテキスト', 'ＡＢＣ', 'naïve café — ½', '{"id":1,"path":"src/a.ts"}', '이모지 🙂 섞임'];
const user = (content: string): ChatMessage => ({ role: 'user', content });
const tool = (content: string): ChatMessage => ({ role: 'tool', content });

// 묶어 두지 않고 갈라진 것을 알기만 한다. 라우팅용 값을 일부러 바꿨으면 이 시험의 기대를 고치고, 평가의 값을 따라 바꿀지는 따로 정한다(Ring 0)
test('라우팅용 추정기(llm/model-pool)에서 베낀 값이 지금은 그쪽과 같다', () => {
    for (const text of TEXTS) expect(estimateText(text)).toBe(estimateTokens(text));
    const messages = [...TEXTS.map(user), { ...user('그림'), images: ['a', 'b'] }];
    expect(estimateCall(messages, undefined, '')).toBe(estimateMessageTokens(messages));
    expect(estimateCall([{ ...user(''), images: ['a'] }], undefined, '')).toBe(MODEL_POOL_CONFIG.tokensPerImage + 4);
});

test.each([
    ['JSON 객체', '{"ok":true,"path":"src/a.ts"}', true],
    ['상한에서 잘린 JSON', '[\n  {"ok":true,"path":"src/a.t', true],
    ['로그', '[INFO] server started on port 3000', false],
    ['한국어 글', '파일을 찾지 못했습니다. 경로를 확인해 주세요.', false],
])('도구 결과는 JSON 일 때만 올려 센다 — %s', (_name, content, raised) => {
    const plain = estimateText(content);
    expect(estimateCall([tool(content)], undefined, '')).toBe(4 + (raised ? Math.ceil(plain * 1.7) : plain));
    // 사람과 모델의 글은 JSON 이어도 올리지 않는다 — 대부분이 산문이다
    expect(estimateCall([user(content)], undefined, '')).toBe(4 + plain);
});
