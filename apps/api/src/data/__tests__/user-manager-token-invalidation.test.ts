/**
 * 토큰 무효화 기준 시각(마이그레이션 194, 보안 점검 A2) — 갱신 SQL 과 PublicUser 매핑.
 */
jest.mock('../models/unified-database', () => ({
    getPool: jest.fn(),
}));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { getPool } from '../models/unified-database';
import { getUserManager } from '../user-manager';
import fs from 'node:fs';
import path from 'node:path';
import { invalidateReusedTokenFamily } from '../user-manager-token-invalidation';

const BASE_ROW = {
    id: '42',
    username: 'u',
    password_hash: 'hash',
    email: 'u@example.com',
    role: 'user',
    is_active: true,
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
    last_login: null,
};

let row: Record<string, unknown>;
const answer = async (sql: string): Promise<{ rowCount: number; rows: Array<Record<string, unknown>> }> => {
    if (sql.startsWith('SELECT * FROM users WHERE id')) return { rowCount: 1, rows: [row] };
    return { rowCount: 0, rows: [] };
};
const mockQuery = jest.fn(answer);

beforeEach(() => {
    mockQuery.mockReset().mockImplementation(answer);
    row = { ...BASE_ROW };
    (getPool as jest.Mock).mockReturnValue({ query: mockQuery });
});

/** `UPDATE users SET tokens_valid_after …` 호출의 매개변수 */
const cuts = () => (mockQuery.mock.calls as unknown as Array<[string, [Date, string]]>).filter(([sql]) => sql.startsWith('UPDATE users SET tokens_valid_after')).map(([, params]) => params);

describe('invalidateReusedTokenFamily — refresh 재사용', () => {
    const nowSec = () => Math.floor(Date.now() / 1000);
    beforeEach(() => mockQuery.mockImplementation(async (sql: string) =>
        (sql.startsWith('SELECT tokens_valid_after') ? { rowCount: 1, rows: [{ tokens_valid_after: row.tokens_valid_after ?? null }] } : { rowCount: 1, rows: [row] })));

    it('다음 초 경계로 올린다 — 지금 이 초에 발급된 토큰까지 거부된다', async () => {
        const at = nowSec();
        expect(await invalidateReusedTokenFamily('42', at)).toBe(true);
        const [cutAt, id] = cuts()[0];
        expect(cutAt.getTime() % 1000).toBe(0);
        expect(cutAt.getTime() / 1000).toBeGreaterThan(at);
        expect(id).toBe('42');
    });

    it('이미 무효화 시각 전에 발급된 토큰이면 다시 끊지 않는다', async () => {
        row.tokens_valid_after = new Date();
        expect(await invalidateReusedTokenFamily('42', nowSec() - 5)).toBe(false);
        expect(cuts()).toEqual([]);
    });

    it('저장이 정한 경계보다 늦게 끝나면 다음 경계로 다시 끊는다', async () => {
        const start = Date.now();
        const clock = jest.spyOn(Date, 'now').mockReturnValue(start);
        const base = mockQuery.getMockImplementation()!;
        let slow = true;
        mockQuery.mockImplementation(async (sql: string) => {
            if (slow && sql.startsWith('UPDATE users SET tokens_valid_after')) { slow = false; clock.mockReturnValue(start + 1_000); }
            return base(sql);
        });
        try {
            expect(await invalidateReusedTokenFamily('42', Math.floor(start / 1000))).toBe(true);
        } finally { clock.mockRestore(); }
        const [first, second] = cuts();
        expect(second[0].getTime()).toBe(first[0].getTime() + 1_000);
    });

    it('없는 사용자면 아무것도 하지 않는다', async () => {
        mockQuery.mockResolvedValue({ rowCount: 0, rows: [] });
        expect(await invalidateReusedTokenFamily('nobody', nowSec())).toBe(false);
        expect(cuts()).toEqual([]);
    });
});

describe('tokens_valid_after 를 쓰는 자리', () => {
    it('SQL 은 raiseTokensValidAfter 조각으로만 쓴다 — 값이 뒤로 가는 UPDATE 를 새로 만들지 못하게', () => {
        const root = path.resolve(__dirname, '../..');
        const offenders = (fs.readdirSync(root, { recursive: true }) as string[])
            .filter((file) => file.endsWith('.ts') && !file.includes('__tests__') && !file.endsWith('.test.ts'))
            .filter((file) => /tokens_valid_after\s*=(?!=)/.test(fs.readFileSync(path.join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
        expect(offenders).toEqual(['data/user-manager-token-invalidation.ts']);
    });
});

describe('PublicUser.tokens_valid_after 매핑', () => {
    it('pg Date 는 ISO 문자열로', async () => {
        row.tokens_valid_after = new Date('2026-10-25T06:00:00.123Z');
        const user = await getUserManager().getUserById('42');
        expect(user?.tokens_valid_after).toBe('2026-10-25T06:00:00.123Z');
    });

    it('NULL 이면 null', async () => {
        row.tokens_valid_after = null;
        const user = await getUserManager().getUserById('42');
        expect(user?.tokens_valid_after).toBeNull();
    });

    it('194 미적용(열 없음)이면 null', async () => {
        const user = await getUserManager().getUserById('42');
        expect(user?.tokens_valid_after).toBeNull();
    });
});
