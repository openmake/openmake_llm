/**
 * statsWindows — 관리자 "오늘 요청" 카드의 지난주 대비 창(시안 v2 AD2). 무DB 순수 함수.
 */
jest.mock('../../data/models/unified-database', () => ({ getPool: jest.fn() }));

import { statsWindows } from '../admin-conversations.controller';

describe('statsWindows', () => {
    it('오늘 0시 · 지난주 같은 요일 0시 · 지난주 같은 시각(서버 시각 기준)', () => {
        const now = new Date(2026, 11, 13, 15, 42, 7, 500); // 12월 13일 15:42:07.500 (서버 지역 시각)
        const w = statsWindows(now);
        expect(w.todayStart).toEqual(new Date(2026, 11, 13, 0, 0, 0, 0));
        expect(w.prevWeekStart).toEqual(new Date(2026, 11, 6, 0, 0, 0, 0));
        expect(w.prevWeekNow).toEqual(new Date(2026, 11, 6, 15, 42, 7, 500));
        expect(now.getHours()).toBe(15); // 입력을 바꾸지 않는다
    });

    it('달·해가 바뀌는 주도 달력 날짜로 거슬러 간다', () => {
        const w = statsWindows(new Date(2027, 0, 3, 9, 0, 0, 0));
        expect(w.prevWeekStart).toEqual(new Date(2026, 11, 27, 0, 0, 0, 0));
        expect(w.prevWeekNow).toEqual(new Date(2026, 11, 27, 9, 0, 0, 0));
    });
});
