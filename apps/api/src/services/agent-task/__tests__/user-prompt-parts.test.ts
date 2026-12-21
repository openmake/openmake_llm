/**
 * 새 작업 system 에 사용자별 고정 조각을 끼우는 자리·조건 (2026-12-21).
 *
 * 자리: 공통 정적 앞부분(head) 바로 뒤, 목표에 따라 바뀌는 부분 앞. 재개·분기는 체크포인트 system 그대로(모으지도 않는다).
 * 조각은 이 작업의 도구 이름으로 모은다 — 통합이 부를 수 없는 것을 스스로 거른다.
 */
import { insertUserSystemPromptParts } from '../user-prompt-parts';
import type { ChatMessage } from '../../../llm/types';

const HEAD = 'STATIC-HEAD';
const TAIL = '\n\nGOAL-DEPENDENT';
const fresh = (): ChatMessage[] => [{ role: 'system', content: `${HEAD}${TAIL}\n\nSANDBOX-GUIDE` }, { role: 'user', content: '목표' }];
const base = { resume: false, staticHead: HEAD, userId: 'u1', toolNames: ['a', 'b'] };

describe('insertUserSystemPromptParts', () => {
    it('조각을 head 바로 뒤(목표에 따라 바뀌는 부분 앞)에 통합 순서대로 끼우고, 이 작업의 도구 이름으로 모은다', async () => {
        const conversation = fresh();
        const collect = jest.fn(async () => ['PART-1', 'PART-2']);
        expect(await insertUserSystemPromptParts(conversation, base, collect)).toBe(true);
        expect(collect).toHaveBeenCalledWith({ userId: 'u1', toolNames: ['a', 'b'] });
        expect(conversation[0].content).toBe(`${HEAD}\n\nPART-1\n\nPART-2${TAIL}\n\nSANDBOX-GUIDE`);
        expect(conversation).toHaveLength(2); // 대화 중간에 system 을 끼우지 않는다
        expect(conversation[1]).toEqual({ role: 'user', content: '목표' });
    });

    it('같은 사용자·같은 상태의 두 작업은 목표가 달라도 조각까지 앞부분이 같다', async () => {
        const a: ChatMessage[] = [{ role: 'system', content: `${HEAD}\n\n보고서 안내` }, { role: 'user', content: '보고서' }];
        const b: ChatMessage[] = [{ role: 'system', content: `${HEAD}\n\n다른 학습` }, { role: 'user', content: '다른 일' }];
        const collect = async () => ['PART'];
        await insertUserSystemPromptParts(a, base, collect);
        await insertUserSystemPromptParts(b, base, collect);
        const prefix = `${HEAD}\n\nPART`;
        expect(String(a[0].content).startsWith(prefix)).toBe(true);
        expect(String(b[0].content).startsWith(prefix)).toBe(true);
    });

    it('재개·분기는 체크포인트 system 그대로 — 모으지도 않는다', async () => {
        const conversation: ChatMessage[] = [{ role: 'system', content: 'OLD SYSTEM' }, { role: 'user', content: '목표' }];
        const collect = jest.fn(async () => ['PART']);
        expect(await insertUserSystemPromptParts(conversation, { ...base, resume: true, staticHead: '' }, collect)).toBe(false);
        expect(collect).not.toHaveBeenCalled();
        expect(conversation[0].content).toBe('OLD SYSTEM');
    });

    it('조각이 없으면 그대로 둔다', async () => {
        const conversation = fresh();
        const before = conversation[0].content;
        expect(await insertUserSystemPromptParts(conversation, base, async () => [])).toBe(false);
        expect(conversation[0].content).toBe(before);
    });

    it('모으기가 던지면 그대로 두고 작업은 계속한다', async () => {
        const conversation = fresh();
        const before = conversation[0].content;
        expect(await insertUserSystemPromptParts(conversation, base, async () => { throw new Error('boom'); })).toBe(false);
        expect(conversation[0].content).toBe(before);
    });

    it('앞부분이 head 가 아니면 끝에 붙인다', async () => {
        const conversation: ChatMessage[] = [{ role: 'system', content: 'SOMETHING ELSE' }, { role: 'user', content: '목표' }];
        await insertUserSystemPromptParts(conversation, base, async () => ['PART']);
        expect(conversation[0].content).toBe('SOMETHING ELSE\n\nPART');
    });

    it('첫 메시지가 문자열 system 이 아니면 건드리지 않는다', async () => {
        const conversation: ChatMessage[] = [{ role: 'user', content: '목표' }];
        const collect = jest.fn(async () => ['PART']);
        expect(await insertUserSystemPromptParts(conversation, base, collect)).toBe(false);
        expect(collect).not.toHaveBeenCalled();
    });
});
