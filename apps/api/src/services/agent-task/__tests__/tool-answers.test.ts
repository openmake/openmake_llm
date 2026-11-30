/**
 * 도구가 사용자에게 보이라고 한 조각 — 대화에 실려 있다가 작업 결과 끝에 한 번씩만 붙는다.
 */
import { carryToolAnswers, withToolAnswers } from '../tool-answers';
import { foldOldToolResults } from '../context-fold';
import { toOpenAIMessages } from '../../../llm/openai-request';
import type { ChatMessage } from '../../../llm/types';

const LINK = '**pw** 설치할 준비가 됐습니다.\n\n[설치 확인](/install/plan-1)';
const tool = (toolAnswers?: string[], content = 'ok'): ChatMessage => ({ role: 'tool', content, tool_name: 'install_extension', tool_call_id: 'c1', ...(toolAnswers ? { toolAnswers } : {}) });

it('본문에 없는 조각만 끝에 붙인다', () => {
    expect(withToolAnswers('준비했습니다.', [tool([LINK]), tool(['둘'])])).toBe(`준비했습니다.\n\n${LINK}\n\n둘`);
    expect(withToolAnswers(`${LINK}\n끝`, [tool([LINK])])).toBe(`${LINK}\n끝`);
    expect(withToolAnswers('', [tool([LINK]), tool([LINK])])).toBe(LINK);
    for (const none of [undefined, [], [tool()]]) expect(withToolAnswers('본문', none)).toBe('본문');
});

it('메시지를 버릴 때 조각을 넘긴다 — 같은 것은 한 번만', () => {
    expect(carryToolAnswers([tool([LINK]), { role: 'user', content: '', toolAnswers: [LINK, '둘'] }, tool()])).toEqual({ toolAnswers: [LINK, '둘'] });
    expect(carryToolAnswers([tool()])).toEqual({});
});

it('오래된 결과를 접어도 남고, 모델에는 보내지 않는다', () => {
    const conversation: ChatMessage[] = [
        { role: 'user', content: '설치해줘' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'install_extension', arguments: {} } }] },
        tool([LINK], '가'.repeat(5000)), { role: 'assistant', content: '다음' },
    ];
    expect(foldOldToolResults(conversation, { keepTurns: 1, minChars: 100, headChars: 40, minBatchSavedChars: 0 }).folded).toBe(1);
    expect(withToolAnswers('끝', conversation)).toContain('/install/plan-1');
    expect(JSON.stringify(toOpenAIMessages(conversation))).not.toContain('/install/plan-1');
});
