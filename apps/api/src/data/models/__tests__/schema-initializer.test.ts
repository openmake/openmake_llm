/**
 * 스키마 초기화 — baseline 을 적용하고, 끊긴 작업의 정리는 하지 않는다(그것은 서버의 부팅만 한다. interrupted-work.test.ts).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Pool } from 'pg';
import { initSchema } from '../schema-initializer';

// fs 속성은 재정의할 수 없어 spyOn 대신 모듈째 감싼다 — 기본은 진짜 구현, baseline 부재 시험에서만 바꾼다.
jest.mock('fs', () => {
    const actual = jest.requireActual<typeof import('fs')>('fs');
    return { ...actual, readFileSync: jest.fn(actual.readFileSync) };
});
const realReadFileSync = jest.requireActual<typeof import('fs')>('fs').readFileSync;
const readFileSyncMock = fs.readFileSync as unknown as jest.Mock;

function fakePool(): { pool: Pool; queries: string[] } {
    const queries: string[] = [];
    const pool = {
        query: jest.fn(async (sql: unknown) => {
            queries.push(String(sql));
            return { rowCount: 0, rows: [] };
        }),
    } as unknown as Pool;
    return { pool, queries };
}

describe('initSchema — DB 를 여는 프로세스마다 돈다', () => {
    it('작업과 리서치의 상태를 바꾸지 않는다', async () => {
        const { pool, queries } = fakePool();
        await initSchema(pool);
        expect(queries.length).toBeGreaterThan(1);
        // 첫 쿼리는 baseline 파일이다
        expect(queries.slice(1).filter((q) => /UPDATE|DELETE FROM|INSERT INTO/.test(q))).toEqual([]);
    });
});

// baseline 파일은 앱과 늘 함께 있다(src·dist 모두 레포 루트의 db/ 로 풀린다). 없으면 옛 인라인 스키마로 대신하지 않고
// 원인을 알 수 있게 멈춘다 — 그 폴백은 baseline 과 어긋난 표를 만들었고, 그런 환경에선 마이그레이션 디렉터리도 없었다.
describe('initSchema — baseline 스키마 파일', () => {
    afterEach(() => { readFileSyncMock.mockImplementation(realReadFileSync); });

    it('레포의 db/init/002-schema.sql 을 첫 쿼리로 적용한다', async () => {
        const { pool, queries } = fakePool();
        await initSchema(pool);
        expect(queries[0]).toBe(realReadFileSync(path.resolve(__dirname, '../../../../../../db/init/002-schema.sql'), 'utf8'));
    });

    it('파일을 못 찾으면 확인한 경로를 담아 실패하고 DB 에 아무것도 보내지 않는다', async () => {
        readFileSyncMock.mockImplementation((file: unknown, ...rest: unknown[]) => {
            if (String(file).endsWith(path.join('db', 'init', '002-schema.sql'))) {
                throw Object.assign(new Error(`ENOENT: no such file or directory, open '${String(file)}'`), { code: 'ENOENT' });
            }
            return (realReadFileSync as (...args: unknown[]) => unknown)(file, ...rest);
        });
        const { pool, queries } = fakePool();

        await expect(initSchema(pool)).rejects.toThrow(/Unable to locate baseline schema db\/init\/002-schema\.sql\. Checked: .*002-schema\.sql/);
        expect(queries).toEqual([]);
    });
});

