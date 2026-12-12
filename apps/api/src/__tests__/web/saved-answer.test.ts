/** 이어받을 스트림이 없을 때 저장된 답변으로 채우기(apps/web/lib/saved-answer.ts) — 순수 함수라 api Jest 에서 검증한다. */
// apps/api tsconfig rootDir 밖 파일이라 require 로 런타임만 불러온다(ts-jest 가 변환)
export {};
interface Msg { role: string; content: string; notice?: boolean; streaming?: boolean; dbId?: string; agentTask?: unknown; sources?: unknown[]; servedModel?: string; reasoning?: string; elapsedMs?: number }
interface Saved { id?: number; role: string; content: string; sources?: unknown[]; model?: string; thinking?: string; responseTimeMs?: number }
const { mergeSavedAnswer, savedElapsed } = require('../../../../web/lib/saved-answer') as {
    mergeSavedAnswer: (local: readonly Msg[], saved: readonly Saved[]) => Msg[] | null;
    savedElapsed: (m: { role: string; responseTimeMs?: unknown }) => { elapsedMs?: number };
};
const u = (content: string): Msg => ({ role: 'user', content });

describe('mergeSavedAnswer', () => {
    it('끊겨서 잘린 답변을 저장본으로 바꾼다(출처·모델 포함)', () => {
        const next = mergeSavedAnswer(
            [u('토론해줘'), { role: 'assistant', content: '앞부분', streaming: true }, { role: 'system', content: '안내', notice: true }],
            [{ id: 1, role: 'user', content: '토론해줘' }, { id: 2, role: 'assistant', content: '앞부분과 끝', sources: [{}], model: 'm' }],
        );
        expect(next).toHaveLength(3);
        expect(next?.[1]).toMatchObject({ content: '앞부분과 끝', streaming: false, dbId: '2', servedModel: 'm' });
        expect(next?.[1].sources).toHaveLength(1);
        expect(next?.[2].notice).toBe(true);
    });
    it('한 글자도 받지 못했으면 질문 뒤에 답변을 넣는다', () => {
        const next = mergeSavedAnswer([u('q')], [{ id: 1, role: 'user', content: 'q' }, { id: 2, role: 'assistant', content: 'a' }]);
        expect(next?.map((m) => m.content)).toEqual(['q', 'a']);
    });
    it('답변이 저장되지 않았으면 화면을 바꾸지 않는다', () => {
        expect(mergeSavedAnswer([u('q'), { role: 'assistant', content: '일부' }], [{ id: 1, role: 'user', content: 'q' }])).toBeNull();
        expect(mergeSavedAnswer([u('q')], [])).toBeNull();
    });
    it('저장된 마지막 답변이 다른 질문의 것이면 바꾸지 않는다', () => {
        expect(mergeSavedAnswer(
            [u('q1'), { role: 'assistant', content: 'a1' }, u('q2'), { role: 'assistant', content: '일부' }],
            [{ id: 1, role: 'user', content: 'q1' }, { id: 2, role: 'assistant', content: 'a1' }],
        )).toBeNull();
    });
    it('이미 화면에 있는 지난 답변(dbId)이나 에이전트 작업 카드는 덮지 않는다', () => {
        const saved = [{ id: 1, role: 'user', content: '계속' }, { id: 2, role: 'assistant', content: 'a' }];
        expect(mergeSavedAnswer([u('계속'), { role: 'assistant', content: 'a', dbId: '2' }, u('계속')], saved)).toBeNull();
        expect(mergeSavedAnswer([u('계속'), { role: 'assistant', content: '', agentTask: {} }], saved)).toBeNull();
    });
    it('저장된 답변 소요 시간(responseTimeMs)을 elapsedMs 로 채운다 — 동작 줄 "모델 · 9.2초"(D11)', () => {
        const next = mergeSavedAnswer([u('q')], [{ id: 1, role: 'user', content: 'q' }, { id: 2, role: 'assistant', content: 'a', model: 'm', responseTimeMs: 9200 }]);
        expect(next?.[1]).toMatchObject({ servedModel: 'm', elapsedMs: 9200 });
    });
});

describe('savedElapsed — 다시 연 대화의 답 소요 시간', () => {
    it('assistant 의 양수 저장값만 elapsedMs 로 싣는다', () => {
        expect(savedElapsed({ role: 'assistant', responseTimeMs: 9200 })).toEqual({ elapsedMs: 9200 });
    });
    it('저장값이 없거나 0·음수·숫자가 아니면 싣지 않는다(가짜 시간 금지)', () => {
        expect(savedElapsed({ role: 'assistant' })).toEqual({});
        expect(savedElapsed({ role: 'assistant', responseTimeMs: 0 })).toEqual({});
        expect(savedElapsed({ role: 'assistant', responseTimeMs: -5 })).toEqual({});
        expect(savedElapsed({ role: 'assistant', responseTimeMs: '9200' })).toEqual({});
        expect(savedElapsed({ role: 'assistant', responseTimeMs: Number.NaN })).toEqual({});
    });
    it('사용자 메시지에는 싣지 않는다', () => {
        expect(savedElapsed({ role: 'user', responseTimeMs: 9200 })).toEqual({});
    });
});
