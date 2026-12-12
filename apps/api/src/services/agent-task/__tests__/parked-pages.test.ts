/**
 * 주차 작업 끝까지 읽기(하네스 A3) — 쪽 넘김·커서·중복 제거·총량 상한.
 */
import { listParkedTasksPaged } from '../parked-pages';
import type { ParkedListOptions, ParkedTaskRow } from '../../../data/repositories/agent-task-park-repository';

const row = (i: number, over: Partial<ParkedTaskRow> = {}): ParkedTaskRow => ({
    id: `t${String(i).padStart(4, '0')}`, workspace_path: null, reason: 'hitl_parked', waited_ms: '1',
    has_decision: false, has_live_pending: false, cursor_updated_at: '2026-12-12 10:00:00.000001+09', ...over,
});

/** 저장소처럼 (cursor, id) 순·커서·한도를 지키는 대역 */
function lister(rows: ParkedTaskRow[]) {
    const calls: Array<{ limit?: number; opts?: ParkedListOptions }> = [];
    return {
        calls,
        listParkedTasks: async (limit = 200, opts: ParkedListOptions = {}) => {
            calls.push({ limit, opts });
            return rows
                .filter((r) => !opts.reason || r.reason === opts.reason)
                .filter((r) => !opts.after || (r.cursor_updated_at ?? '') > opts.after.updatedAt || (r.cursor_updated_at === opts.after.updatedAt && r.id > opts.after.id))
                .slice(0, limit);
        },
    };
}

describe('listParkedTasksPaged', () => {
    it('쪽 크기를 넘으면 마지막 행의 (updated_at, id) 커서로 다음 쪽을 읽는다 — 같은 시각 250건도 한 번씩', async () => {
        const rows = Array.from({ length: 250 }, (_, i) => row(i));
        const l = lister(rows);
        const out = await listParkedTasksPaged(l, { pageSize: 100, maxRows: 10_000 });
        expect(out.map((r) => r.id)).toEqual(rows.map((r) => r.id));
        expect(l.calls).toHaveLength(3);
        expect(l.calls[1].opts?.after).toEqual({ updatedAt: rows[99].cursor_updated_at, id: rows[99].id });
    });

    it('사유를 저장소로 넘긴다', async () => {
        const l = lister([row(1, { reason: 'model_wait' }), row(2)]);
        const out = await listParkedTasksPaged(l, { reason: 'model_wait', pageSize: 10 });
        expect(out.map((r) => r.id)).toEqual(['t0001']);
        expect(l.calls[0].opts).toEqual({ reason: 'model_wait' });
    });

    it('커서가 없는 행(대역·구버전)에서 멈춘다 — 같은 쪽을 되풀이해 읽지 않는다', async () => {
        const rows = Array.from({ length: 5 }, (_, i) => row(i, { cursor_updated_at: undefined }));
        const l = { calls: 0, listParkedTasks: async () => { l.calls++; return rows; } };
        const out = await listParkedTasksPaged(l, { pageSize: 5 });
        expect(out).toHaveLength(5);
        expect(l.calls).toBe(1);
    });

    it('총량 상한에서 멈춘다', async () => {
        const l = lister(Array.from({ length: 50 }, (_, i) => row(i)));
        const out = await listParkedTasksPaged(l, { pageSize: 10, maxRows: 25 });
        expect(out).toHaveLength(25);
    });
});
