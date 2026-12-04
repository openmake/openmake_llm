/** 보내지 못한 메시지를 입력창에 되돌릴 때의 병합 규칙(apps/web/lib/composer-restore.ts) — 순수 함수라 api Jest 에서 검증한다. */
// apps/api tsconfig rootDir 밖 파일이라 require 로 런타임만 불러온다(ts-jest 가 변환)
export {}; // 모듈로 만들어 다른 테스트 파일의 전역 타입 이름과 겹치지 않게 한다(followup-queue.test.ts 의 Item)
interface Item { id: string; name: string }
const { mergeRestoredText, mergeRestoredAttachments, RESTORED_TEXT_SEPARATOR } = require('../../../../web/lib/composer-restore') as {
    mergeRestoredText: (restored: string, current: string) => string;
    mergeRestoredAttachments: (restored: Item[], current: Item[]) => Item[];
    RESTORED_TEXT_SEPARATOR: string;
};

describe('mergeRestoredText', () => {
    it('입력창이 비었으면 되돌린 본문을 그대로 넣는다', () => {
        expect(mergeRestoredText('보내지 못한 질문', '')).toBe('보내지 못한 질문');
        expect(mergeRestoredText('보내지 못한 질문', '  \n ')).toBe('보내지 못한 질문');
    });
    it('그 사이 새로 쓴 글을 덮어쓰지 않는다 — 되돌린 본문(먼저 쓴 것) 뒤에 빈 줄을 두고 잇는다', () => {
        expect(RESTORED_TEXT_SEPARATOR).toBe('\n\n');
        expect(mergeRestoredText('첫 질문', '새로 쓰던 글')).toBe('첫 질문\n\n새로 쓰던 글');
    });
    it('새로 쓰던 글은 쓴 그대로 둔다(끝 공백·줄바꿈 포함)', () => {
        expect(mergeRestoredText('첫 질문', '쓰는 중 ')).toBe('첫 질문\n\n쓰는 중 ');
    });
    it('같은 글을 다시 써 두었으면 두 번 넣지 않는다', () => {
        expect(mergeRestoredText('같은 질문', '같은 질문')).toBe('같은 질문');
        expect(mergeRestoredText('같은 질문', '같은 질문\n')).toBe('같은 질문\n');
    });
    it('첨부만 보냈던 메시지(본문 없음)는 입력창의 글을 건드리지 않는다', () => {
        expect(mergeRestoredText('', '새로 쓰던 글')).toBe('새로 쓰던 글');
        expect(mergeRestoredText('', '')).toBe('');
    });
});

describe('mergeRestoredAttachments', () => {
    const a = { id: 'a', name: 'a.txt' };
    const b = { id: 'b', name: 'b.png' };
    const c = { id: 'c', name: 'c.txt' };
    it('되돌린 첨부를 넣는다', () => {
        expect(mergeRestoredAttachments([a, b], [])).toEqual([a, b]);
    });
    it('그 사이 새로 붙인 첨부는 지우지 않고 되돌린 첨부 뒤에 잇는다', () => {
        expect(mergeRestoredAttachments([a], [c])).toEqual([a, c]);
    });
    it('같은 첨부(id)는 한 번만', () => {
        expect(mergeRestoredAttachments([a, b], [b, c])).toEqual([a, b, c]);
    });
    it('되돌릴 첨부가 없으면 입력창의 첨부를 그대로 둔다', () => {
        expect(mergeRestoredAttachments([], [c])).toEqual([c]);
    });
});
