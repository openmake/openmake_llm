/**
 * 증거 원장 — 꺼져 있으면 아무것도 하지 않고, 켜져 있어도 실패가 밖으로 나가지 않는지.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const query = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query }) }));

import { applySettingsOverlay } from '../../config/env';
import { appendEvidence, recordEvidence, toEvidenceRow } from '../evidence-ledger';
import type { EvidenceEvent } from '../evidence-types';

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

    it('지문은 같은 종류면 같다 — 횟수·작업·사용자·키 순서는 보지 않고, 도구와 범위는 본다', () => {
        const hash = (over: Partial<EvidenceEvent>) => toEvidenceRow({ ...event, ...over }).hash;
        const base = hash({});
        expect(hash({ taskRef: 'req-2', userId: '8', payload: { count: 9, error_kind: 'timeout', tool: 'web_search' } })).toBe(base);
        expect(hash({ payload: { tool: 'bash', error_kind: 'timeout' } })).not.toBe(base);
        expect(hash({ scope: { type: 'agent', id: 'coder' } })).not.toBe(base);
    });

    it('손님은 사용자 없이 남기고, 앞선 시각은 지금으로 고치고, 열쇠는 해시로만 남긴다', () => {
        const now = new Date('2026-12-25T00:00:00Z');
        const row = toEvidenceRow({ ...event, userId: 'guest', ts: new Date('2030-01-01'), dedupeKey: 'chat:name@example.com', agentId: ' ' }, now);
        expect(row).toMatchObject({ user_id: null, agent_id: null, ts: now.toISOString(), source: 'server' });
        expect(row.dedupe_key).toMatch(/^[0-9a-f]{64}$/);
        expect(toEvidenceRow({ ...event, ts: new Date(NaN) }, now).ts).toBe(now.toISOString());
        expect(toEvidenceRow({ ...event, taskRef: 'name@example.com' }).task_ref).toBe('<email>');
    });
});
