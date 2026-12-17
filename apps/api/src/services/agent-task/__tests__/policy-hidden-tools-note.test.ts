/**
 * 승인 정책 "건너뜀"으로 외부 MCP 서버 도구를 숨긴 실행의 system 안내 — 붙이는 조건(2026-12-18).
 * 결함: 모델이 숨긴 도구를 셸로 흉내 내고 원인을 "서버 미연결"로 잘못 답했다. 이유를 system 에 한 번 알린다.
 */
import { appendPolicyHiddenToolsNote } from '../policy-hidden-tools-note';
import { getPolicyHiddenMcpToolsNote } from '../../../prompts/agent-task-prompt';
import type { ChatMessage } from '../../../llm/types';

const NOTE = getPolicyHiddenMcpToolsNote();
const fresh = (): ChatMessage[] => [{ role: 'system', content: 'SYSTEM' }, { role: 'user', content: '목표' }];
const count = (s: string, sub: string): number => s.split(sub).length - 1;

describe('appendPolicyHiddenToolsNote', () => {
    it('새 대화 + 서버 도구를 숨김 → system 끝에 정확히 한 번 붙인다', () => {
        const c = fresh();
        expect(appendPolicyHiddenToolsNote(c, { resume: false, serverToolsHidden: true })).toBe(true);
        expect(c[0].content).toBe(`SYSTEM${NOTE}`);
        // 같은 실행에서 다시 불려도 두 번 붙지 않는다
        expect(appendPolicyHiddenToolsNote(c, { resume: false, serverToolsHidden: true })).toBe(false);
        expect(count(c[0].content, NOTE)).toBe(1);
        expect(c[1]).toEqual({ role: 'user', content: '목표' });
    });

    it('재개·분기(resume)는 체크포인트 system 을 그대로 둔다', () => {
        const c = fresh();
        expect(appendPolicyHiddenToolsNote(c, { resume: true, serverToolsHidden: true })).toBe(false);
        expect(c[0].content).toBe('SYSTEM');
    });

    it('숨긴 서버 도구가 없으면 붙이지 않는다', () => {
        const c = fresh();
        expect(appendPolicyHiddenToolsNote(c, { resume: false, serverToolsHidden: false })).toBe(false);
        expect(c[0].content).toBe('SYSTEM');
    });

    it('첫 메시지가 문자열 system 이 아니면 건드리지 않는다', () => {
        const parts = [{ type: 'text', text: 'SYSTEM' }];
        const nonString = [{ role: 'system', content: parts }, { role: 'user', content: '목표' }] as unknown as ChatMessage[];
        expect(appendPolicyHiddenToolsNote(nonString, { resume: false, serverToolsHidden: true })).toBe(false);
        expect(nonString[0].content).toBe(parts);

        const noSystem: ChatMessage[] = [{ role: 'user', content: '목표' }];
        expect(appendPolicyHiddenToolsNote(noSystem, { resume: false, serverToolsHidden: true })).toBe(false);
        expect(noSystem).toEqual([{ role: 'user', content: '목표' }]);

        expect(appendPolicyHiddenToolsNote([], { resume: false, serverToolsHidden: true })).toBe(false);
    });
});

describe('getPolicyHiddenMcpToolsNote', () => {
    it('원인(정책 "건너뜀")·대체 금지·다시 실행하는 방법을 담은 고정 문장이다', () => {
        expect(NOTE).toContain('"건너뜀"');
        expect(NOTE).toContain('외부 MCP 서버 도구를 쓸 수 없습니다');
        expect(NOTE).toContain('대신하거나 흉내 내지 말고');
        expect(NOTE).toContain('자동이나 수동으로 바꿔 다시 실행하면 쓸 수 있다');
        expect(NOTE).toContain('최종 답변');
        expect(NOTE.startsWith('\n')).toBe(true); // 앞 문단과 붙지 않게 줄을 바꾸고 시작한다
        expect(getPolicyHiddenMcpToolsNote()).toBe(NOTE); // 가변값이 없어 프롬프트 캐시가 갈리지 않는다
    });
});
