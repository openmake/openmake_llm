/**
 * 부팅 시 "좀비 정리" 회귀 가드.
 *
 * 이 두 UPDATE 가 사라지면 이전 프로세스가 남긴 진행 중 상태가 영구히 남아, 프론트가
 * 끝나지 않는 작업을 계속 '진행 중' 으로 표시한다. 실제로 Deep Research 쪽 정리가
 * 없어서 2026-07-26 중단분 3건이 나흘간 running 으로 방치됐다.
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import type { Pool } from 'pg';
import { failInterruptedWork } from '../interrupted-work';
import { leaseOwner } from '../../../services/agent-task/task-lease';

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

describe('failInterruptedWork — 부팅 시 좀비 정리', () => {
    it('agent_tasks 의 running/paused 를 failed(server restarted) 로 마킹한다', async () => {
        const { pool, queries } = fakePool();

        await failInterruptedWork(pool);

        const sql = queries.find(q => q.includes('UPDATE agent_tasks') && q.includes("'server restarted'"));
        expect(sql).toBeDefined();
        expect(sql).toContain("status IN ('running', 'paused')");
    });

    it('research_sessions 의 pending/running 을 failed 로 마킹한다', async () => {
        // Deep Research 는 큐·워커 없이 in-process 로 돌기 때문에, 재시작 후 이 상태를
        // 이어받는 주체가 없다. resume 이 없어 error 컬럼도 없으므로 status/completed_at 만 정리.
        const { pool, queries } = fakePool();

        await failInterruptedWork(pool);

        const sql = queries.find(q => q.includes('UPDATE research_sessions'));
        expect(sql).toBeDefined();
        expect(sql).toContain("status = 'failed'");
        expect(sql).toContain("status IN ('pending', 'running')");
    });
});

describe('failInterruptedWork — 실행 소유권(176)이 있으면 다른 서버의 실행 중 작업은 건드리지 않는다', () => {
    it('소유권이 없거나, 내 것이거나, 지난 작업만 failed 로 마킹한다', async () => {
        const { pool, queries } = fakePool();
        await failInterruptedWork(pool);
        const sql = queries.find(q => q.includes('UPDATE agent_tasks') && q.includes("'server restarted'"))!;
        expect(sql).toContain('lease_owner IS NULL');
        expect(sql).toContain(`lease_owner = '${leaseOwner()}'`);
        expect(sql).toContain('lease_until < NOW()');
    });

    it('소유권 컬럼이 아직 없으면(176 적용 전 부팅) 종전 조건으로 마킹한다', async () => {
        const queries: string[] = [];
        const pool = {
            query: jest.fn(async (sql: unknown) => {
                queries.push(String(sql));
                if (String(sql).includes('SELECT lease_owner')) throw new Error('column "lease_owner" does not exist');
                return { rowCount: 0, rows: [] };
            }),
        } as unknown as Pool;
        await failInterruptedWork(pool);
        const sql = queries.find(q => q.includes('UPDATE agent_tasks') && q.includes("'server restarted'"))!;
        expect(sql).toBeDefined();
        expect(sql).not.toContain('lease_owner');
    });
});

// 종료 알림 표식(174) — 정상 종료가 남긴 'server restarted' 행은 표식을 이미 갖고 있고, 그 알림이 나간 뒤 1분 안에 다시 뜨면
// 시간 조건만으로는 표식이 또 서서 같은 알림이 두 번 나간다. 이번 부팅이 방금 마킹한 행에만 세운다.
describe('failInterruptedWork — 종료 알림 표식은 이번 부팅이 마킹한 작업에만 세운다', () => {
    it('좀비 마킹이 돌려준 id 로만 표식을 세운다', async () => {
        const calls: Array<{ sql: string; params?: unknown[] }> = [];
        const pool = {
            query: jest.fn(async (sql: unknown, params?: unknown[]) => {
                calls.push({ sql: String(sql), params });
                const marking = String(sql).includes('UPDATE agent_tasks') && String(sql).includes("error = 'server restarted', completed_at = NOW()");
                return marking ? { rowCount: 2, rows: [{ id: 'a' }, { id: 'b' }] } : { rowCount: 0, rows: [] };
            }),
        } as unknown as Pool;
        await failInterruptedWork(pool);
        const flag = calls.find(c => c.sql.includes('terminal_notify_pending = TRUE'))!;
        expect(flag.sql).toContain('id = ANY($1)');
        expect(flag.sql).not.toContain("INTERVAL '1 minute'");
        expect(flag.params).toEqual([['a', 'b']]);
    });

    it('마킹한 작업이 없으면 표식을 세우지 않는다', async () => {
        const { pool, queries } = fakePool();
        await failInterruptedWork(pool);
        expect(queries.some(q => q.includes('terminal_notify_pending = TRUE'))).toBe(false);
    });
});

// DB 를 여는 프로세스는 서버만이 아니다(마이그레이션 명령·평가 명령·보고용 스크립트). 그쪽에서 이 정리가 돌면 서버가 돌리고 있는 사용자의 작업이 실패로 바뀐다
describe('failInterruptedWork — 서버의 부팅만 부른다', () => {
    const REPO = join(__dirname, '../../../../../..');
    const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage', 'target', 'Pods', '__tests__']);
    /** 함수 이름이나, 이 모듈을 가리키는 경로 — 이름을 적지 않는 `export * from` 도 걸린다 */
    const USES = /failInterruptedWork|interrupted-work(\.[cm]?[jt]s)?['"`]/;

    function* sources(dir: string): Generator<string> {
        for (const e of readdirSync(join(REPO, dir), { withFileTypes: true })) {
            const path = `${dir}/${e.name}`;
            if (e.isDirectory()) { if (!SKIP.has(e.name) && !e.name.startsWith('.')) yield* sources(path); }
            else if (/\.([cm]?[jt]sx?|sh)$/.test(e.name) && !/\.test\.[cm]?[jt]sx?$/.test(e.name)) yield path;
        }
    }

    it.each([
        "export * from './interrupted-work';", "export * as work from '../models/interrupted-work.js'", 'await import(`./interrupted-work`)',
        "require('../../apps/api/dist/data/models/interrupted-work')", 'const { failInterruptedWork: clean } = models;',
    ])('쓰는 꼴을 알아본다: %s', (line) => { expect(line).toMatch(USES); });

    it('이 함수를 쓰는 파일은 server.ts 하나다 — 다른 앱·패키지·스크립트에서도, 다시 내보내기로도 쓰지 않는다', () => {
        const all = ['apps', 'packages', 'scripts'].flatMap((d) => [...sources(d)]);
        expect([...new Set(all.map((p) => p.split('/').slice(0, 2).join('/')))]).toEqual(expect.arrayContaining(['apps/api', 'apps/cli', 'apps/web', 'packages/config', 'scripts/ci']));
        expect(all.filter((p) => USES.test(readFileSync(join(REPO, p), 'utf8'))).sort()).toEqual(['apps/api/src/data/models/interrupted-work.ts', 'apps/api/src/server.ts']);
    });
});
