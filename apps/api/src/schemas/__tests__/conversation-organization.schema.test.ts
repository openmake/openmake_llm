import { CONVERSATION_FOLDER_COLORS } from '@openmake/config';
import { createFolderSchema, normalizeTags, parseSessionListFilter, sessionOrganizationSchema, updateFolderSchema } from '../conversation-organization.schema';
import { sessionFilterClause } from '../../data/conversation-sessions';
import { CONVERSATION_LIMITS } from '../../config/runtime-limits';

describe('대화 폴더·태그 입력(157)', () => {
    it('normalizeTags — trim·# 제거·공백 접기·소문자·중복·빈값·길이·개수 상한', () => {
        expect(normalizeTags(['  #Work ', 'work', 'AI  Research', '', 'x'.repeat(CONVERSATION_LIMITS.TAG_MAX_CHARS + 1)])).toEqual(['work', 'ai research']);
        const many = Array.from({ length: 20 }, (_, i) => `t${i}`);
        expect(normalizeTags(many)).toHaveLength(CONVERSATION_LIMITS.MAX_TAGS_PER_SESSION);
    });

    it('parseSessionListFilter — 형식이 맞는 folderId·정규화한 tag 만', () => {
        expect(parseSessionListFilter({ folderId: 'none', tag: ' #E2E ' })).toEqual({ folderId: 'none', tag: 'e2e' });
        expect(parseSessionListFilter({ folderId: "x'; DROP", tag: '' })).toEqual({});
        expect(parseSessionListFilter({ folderId: ['a'] })).toEqual({});
    });

    it('sessionFilterClause — 파라미터 번호가 시작 번호부터 이어지고 값만 바인딩', () => {
        expect(sessionFilterClause({ folderId: 'f1', tag: 'ai' }, 3)).toEqual({ sql: ' AND cs.folder_id = $3 AND $4 = ANY(cs.tags)', params: ['f1', 'ai'] });
        expect(sessionFilterClause({ folderId: 'none', tag: 'ai' }, 4)).toEqual({ sql: ' AND cs.folder_id IS NULL AND $4 = ANY(cs.tags)', params: ['ai'] });
        expect(sessionFilterClause(undefined, 3)).toEqual({ sql: '', params: [] });
    });

    it('sessionFilterClause — excludeSessionIds 는 SQL WHERE(<> ALL)로 빼서 LIMIT 전에 적용된다', () => {
        expect(sessionFilterClause({ excludeSessionIds: ['a', 'b'] }, 3)).toEqual({ sql: ' AND cs.id <> ALL($3)', params: [['a', 'b']] });
        // 폴더·태그와 함께 쓰면 파라미터 번호가 이어진다
        expect(sessionFilterClause({ folderId: 'f1', excludeSessionIds: ['x'] }, 3)).toEqual({ sql: ' AND cs.folder_id = $3 AND cs.id <> ALL($4)', params: ['f1', ['x']] });
        // 빈 배열은 절을 만들지 않는다
        expect(sessionFilterClause({ excludeSessionIds: [] }, 3)).toEqual({ sql: '', params: [] });
    });

    it('폴더 색(227) — 정해진 이름 · null 만, 16진수 · 모르는 이름은 거절. 색만 바꾸는 수정도 받는다', () => {
        for (const color of CONVERSATION_FOLDER_COLORS) {
            expect(createFolderSchema.safeParse({ name: '업무', color }).success).toBe(true);
            expect(updateFolderSchema.safeParse({ color }).success).toBe(true);
        }
        expect(createFolderSchema.safeParse({ name: '업무', color: null }).success).toBe(true);
        expect(createFolderSchema.safeParse({ name: '업무' }).success).toBe(true);
        expect(updateFolderSchema.safeParse({ color: null }).success).toBe(true);
        for (const bad of ['#5b84ff', '5b84ff', 'Blue', 'rgb(1,2,3)', 'navy', '']) {
            expect(createFolderSchema.safeParse({ name: '업무', color: bad }).success).toBe(false);
            expect(updateFolderSchema.safeParse({ color: bad }).success).toBe(false);
        }
    });

    it('고정(227) — pinned 는 불린만', () => {
        expect(sessionOrganizationSchema.safeParse({ pinned: true }).success).toBe(true);
        expect(sessionOrganizationSchema.safeParse({ pinned: false }).success).toBe(true);
        expect(sessionOrganizationSchema.safeParse({ pinned: 'true' }).success).toBe(false);
        expect(sessionOrganizationSchema.safeParse({ pinned: 1 }).success).toBe(false);
    });

    it('스키마 — folderId null 허용(미분류로), 폴더 수정은 name·position 중 하나 필요', () => {
        expect(sessionOrganizationSchema.safeParse({ folderId: null }).success).toBe(true);
        expect(sessionOrganizationSchema.safeParse({ folderId: '' }).success).toBe(false);
        expect(updateFolderSchema.safeParse({}).success).toBe(false);
        expect(updateFolderSchema.safeParse({ position: 2 }).success).toBe(true);
        expect(updateFolderSchema.safeParse({ name: '  ' }).success).toBe(false);
    });
});
