/**
 * 증거 원장 — 꺼져 있으면 아무것도 하지 않고, 켜져 있어도 실패가 밖으로 나가지 않는지.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const query = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query }) }));

import { applySettingsOverlay } from '../../config/env';
import { appendEvidence, recordEvidence, toEvidenceRow } from '../evidence-ledger';
import type { EvidenceEvent } from '../evidence-types';

const rowOf = (...args: Parameters<typeof toEvidenceRow>) => toEvidenceRow(...args)!;
const event: EvidenceEvent = {
    surface: 'chat', signalType: 'tool_error', outcome: 'failure', scope: { type: 'agent', id: 'writer' },
    userId: '7', agentId: 'writer', modelId: 'm1', taskRef: 'req-1', payload: { tool: 'web_search', error_kind: 'timeout', count: 2 },
};
const settle = () => new Promise((r) => setImmediate(r));

describe('증거 원장', () => {
    beforeEach(() => { query.mockReset(); query.mockResolvedValue({ rows: [], rowCount: 1 }); });
    afterEach(() => applySettingsOverlay({}));

    describe('RSI_ENABLED 가 꺼져 있으면', () => {
        it('쓰지 않고, 이벤트 조립도 하지 않는다', async () => {
            const build = jest.fn(() => [event]);
            recordEvidence(build);
            expect(await appendEvidence([event])).toBe(0);
            await settle();
            expect(build).not.toHaveBeenCalled();
            expect(query).not.toHaveBeenCalled();
        });
    });

    describe('켜져 있으면', () => {
        beforeEach(() => applySettingsOverlay({ RSI_ENABLED: 'true' }));

        it('한 문장으로 넣는다', async () => {
            expect(await appendEvidence([event, event])).toBe(1);
            expect(query).toHaveBeenCalledTimes(1);
            const [sql, params] = query.mock.calls[0];
            expect(sql).toContain('INSERT INTO rsi_evidence');
            expect(JSON.parse(params[0])).toHaveLength(2);
        });

        it('사용자를 모르는 신호는 넣지 않는다', async () => {
            expect(await appendEvidence([undefined, null, '', 'guest', 'anonymous', 'anon-1'].map((userId) => ({ ...event, userId })))).toBe(0);
            expect(query).not.toHaveBeenCalled();
        });

        it.each([
            ['DB 가 실패해도', () => { query.mockRejectedValue(new Error('no table')); return [event]; }],
            ['조립이 던져도', () => { throw new Error('bug'); }],
            ['조립이 비동기로 실패해도', () => Promise.reject(new Error('lookup failed'))],
        ])('%s 부른 쪽은 모른다', async (_name, build) => {
            expect(() => recordEvidence(build as () => EvidenceEvent[])).not.toThrow();
            await settle();
        });
    });

    it('증거를 넣는 길은 하나다 — 마스킹을 건너뛰는 두 번째 길이 생기면 실패한다', () => {
        const root = resolve(__dirname, '../..');
        const sources = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.includes('__tests__'));
        const having = (re: RegExp) => sources.filter((f) => re.test(readFileSync(join(root, f), 'utf8')));
        expect(having(/(INSERT\s+INTO|UPDATE|COPY)\s+rsi_evidence\b/i)).toEqual(['data/repositories/rsi-evidence-repository.ts']);
        expect(having(/RsiEvidenceRepository\b[\s\S]*\.insertMany\(/)).toEqual(['rsi/evidence-ledger.ts']);
    });

    it('시작한 때가 시각이 아니면 남기지 않는다 — 난 때로 대신하면 고지를 보기 전에 시작한 일이 지나간다', () => {
        expect(toEvidenceRow({ ...event, startedAt: new Date(NaN) })).toBeNull();
        const [ts, startedAt] = [new Date('2026-12-02T00:00:00Z'), new Date('2026-12-01T00:00:00Z')];
        expect(rowOf({ ...event, ts, startedAt }).started_at).toBe(startedAt.toISOString());
        // 난 때보다 뒤에 시작할 수는 없다
        expect(rowOf({ ...event, ts, startedAt: new Date('2026-12-03T00:00:00Z') }).started_at).toBe(ts.toISOString());
    });

    it('지문은 같은 종류면 같다 — 횟수·작업·사용자·키 순서는 보지 않고, 도구와 범위는 본다', () => {
        const hash = (over: Partial<EvidenceEvent>) => rowOf({ ...event, ...over }).hash;
        const base = hash({});
        expect(hash({ taskRef: 'req-2', userId: '8', payload: { count: 9, error_kind: 'timeout', tool: 'web_search' } })).toBe(base);
        expect(hash({ payload: { tool: 'bash', error_kind: 'timeout' } })).not.toBe(base);
        expect(hash({ scope: { type: 'agent', id: 'coder' } })).not.toBe(base);
    });

    it('앞선 시각은 지금으로 고치고, 열쇠는 해시로만 남긴다', () => {
        const now = new Date('2026-12-25T00:00:00Z');
        const row = rowOf({ ...event, ts: new Date('2030-01-01'), dedupeKey: 'chat:name@example.com', agentId: ' ' }, now);
        expect(row).toMatchObject({ agent_id: null, ts: now.toISOString(), source: 'server' });
        expect(row.dedupe_key).toMatch(/^[0-9a-f]{64}$/);
        expect(rowOf({ ...event, ts: new Date(NaN) }, now).ts).toBe(now.toISOString());
        expect(rowOf({ ...event, taskRef: 'name@example.com' }).task_ref).toBe('<email>');
    });

    it('시작한 때를 함께 싣는다 — 모르거나 난 때보다 뒤면 난 때로 본다', () => {
        const ts = new Date('2026-12-25T00:00:00Z');
        const started = (startedAt?: Date) => rowOf({ ...event, ts, startedAt }).started_at;
        expect(started(new Date('2026-12-24T23:00:00Z'))).toBe('2026-12-24T23:00:00.000Z');
        expect([started(), started(new Date('2026-12-25T01:00:00Z'))]).toEqual([ts.toISOString(), ts.toISOString()]);
    });

    it('원본을 가리키는 번호는 UUID 면 그대로 남고, 그 밖의 글과 다른 칸은 전처럼 가려진다', () => {
        // 첫 번호는 숫자 줄이 전화번호로 보인다
        for (const id of ['ab010123-4567-4890-8abc-0123456789ab', ...Array.from({ length: 100_000 }, () => randomUUID())]) {
            const row = rowOf({ ...event, taskRef: id, payload: { message_id: id } });
            if (row.task_ref !== id || row.masked_payload.message_id !== id) throw new Error(`가려졌다: ${id}`);
        }
        const [phone, looksLikeOne] = ['010-1234-5678', 'aaaaa010-1234-5678-9abc-abcdefabcdef'];
        const row = rowOf({ ...event, taskRef: `req ${phone}`, payload: { message_id: phone, tool: phone, note: looksLikeOne } });
        expect([row.task_ref, row.masked_payload]).toEqual(['req <phone>', { message_id: '<phone>', tool: '<phone>', note: expect.stringContaining('<phone>') }]);
        expect(rowOf({ ...event, taskRef: looksLikeOne }).task_ref).toBe(looksLikeOne);
        // 번호를 품었을 뿐인 글은 번호가 아니다
        const id = '0b0e7a52-9c1d-4e3f-8a6b-5c4d3e2f1a0b';
        expect([`${phone} ${id}`, `${id} ${phone}`].map((taskRef) => rowOf({ ...event, taskRef }).task_ref)).toEqual([`<phone> ${id}`, `${id} <phone>`]);
    });
});
