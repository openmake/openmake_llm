/**
 * McpServerIntroductionRepository — 실제 Postgres. 팩 마이그레이션 SQL(addon:mcp-runtime:002)을 직접 적용(멱등)한 뒤 검사한다.
 * 소개 upsert(값이 같으면 그대로·DB 에 없는 서버 건너뜀·서버 삭제 CASCADE)와 채팅 서버 목록 조회(쓸 수 있고 켜진 본인 서버만·최근 설치 순·상한).
 * 확장 설명은 Base 데이터 포트(실제 조회 함수)로 받는다 — 그 모듈의 getPool 만 이 시험의 풀로 바꾼다.
 */
import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';

let mockPool: Pool | null = null;
jest.mock('../../../../data/models/unified-database', () => ({ getPool: () => mockPool }));

import { McpServerIntroductionRepository } from '../../data/mcp-server-introduction-repository';

const CONN = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const SUFFIX = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const UID = `test-intro-${SUFFIX}`;
const OTHER = `test-intro-${SUFFIX}-o`;
const sid = (k: string) => `mcp-intro-${SUFFIX}-${k}`;
const CATALOG = `cat-intro-${SUFFIX}`;
const EXT_ACTIVE = `ext-intro-${SUFFIX}-a`;
const EXT_REMOVED = `ext-intro-${SUFFIX}-r`;
const MIGRATION = path.resolve(__dirname, '../../../../../addons/builtin/mcp-runtime/migrations/002_mcp_server_introductions.sql');
const ROLLBACK = path.resolve(__dirname, '../../../../../addons/builtin/mcp-runtime/migrations/rollbacks/002_mcp_server_introductions.sql');

const describeOrSkip = CONN ? describe : describe.skip;

const intro = (serverId: string, over: Partial<{ title: string | null; description: string | null; instructionsLine: string | null; toolNames: string[] }> = {}) => ({
    serverId, title: null, description: null, instructionsLine: null, toolNames: [] as string[], ...over,
});

describeOrSkip('McpServerIntroductionRepository', () => {
    let pool: Pool;
    let repo: McpServerIntroductionRepository;
    const ALL = ['old', 'ext', 'new', 'off', 'manual', 'draft', 'archived', 'stale', 'other', 'global'].map(sid);

    /** 사용자 서버 한 행 — 기본은 쓸 수 있고 켜진 상태. ageDays 로 설치 순서를 정한다 */
    async function server(k: string, ageDays: number, over: { userId?: string | null; enabled?: boolean; autoSpawn?: boolean; status?: string; catalog?: string; extension?: string } = {}) {
        const userId = over.userId === undefined ? UID : over.userId;
        await pool.query(
            `INSERT INTO mcp_servers (id, name, transport_type, url, user_id, visibility, enabled, auto_spawn, status, catalog_template_id, extension_id, created_at)
             VALUES ($1, $2, 'streamable-http', 'https://example.invalid/mcp', $3, $4, $5, $6, $7, $8, $9, NOW() - make_interval(days => $10))`,
            [sid(k), `intro-${k}`, userId, userId ? 'user_private' : 'global', over.enabled ?? true, over.autoSpawn ?? true,
                over.status ?? 'active', over.catalog ?? null, over.extension ?? null, ageDays],
        );
    }

    async function extension(id: string, status: string, description: string) {
        await pool.query(
            `INSERT INTO user_extensions (id, user_id, name, version, description, source_url, source_ref, source_path, source_hash, manifest, status)
             VALUES ($1, $2, $1, '1.0.0', $3, 'https://example.invalid/repo.git', 'ref', '.', $1, '{}'::jsonb, $4)`,
            [id, UID, description, status],
        );
    }

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN });
        mockPool = pool;
        await pool.query(fs.readFileSync(MIGRATION, 'utf8'));
        await pool.query(fs.readFileSync(MIGRATION, 'utf8')); // 멱등
        repo = new McpServerIntroductionRepository(pool);
        for (const id of [UID, OTHER]) {
            await pool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'h', 'user') ON CONFLICT DO NOTHING`, [id]);
        }
        await pool.query(
            `INSERT INTO mcp_server_catalog (id, display_name, description, transport_type) VALUES ($1, 'Catalog', '카탈로그 설명', 'streamable-http')`,
            [CATALOG],
        );
        await extension(EXT_ACTIVE, 'active', '확장 설명');
        await extension(EXT_REMOVED, 'removed', '지운 확장');
        // 목록에 드는 것 — 설치 순: old(5일 전) → ext(4일 전) → new(1일 전)
        await server('old', 5, { catalog: CATALOG });
        await server('ext', 4, { extension: EXT_ACTIVE });
        await server('new', 1);
        // 빠지는 것
        await server('off', 3, { enabled: false });
        await server('manual', 3, { autoSpawn: false });
        await server('draft', 3, { status: 'draft' });
        await server('archived', 3, { status: 'archived' });
        await server('other', 3, { userId: OTHER });
        await server('global', 3, { userId: null });
    });

    afterAll(async () => {
        await pool.query(`DELETE FROM mcp_servers WHERE id = ANY($1)`, [ALL]);
        await pool.query(`DELETE FROM user_extensions WHERE id = ANY($1)`, [[EXT_ACTIVE, EXT_REMOVED]]);
        await pool.query(`DELETE FROM mcp_server_catalog WHERE id = $1`, [CATALOG]);
        await pool.query(`DELETE FROM users WHERE id = ANY($1)`, [[UID, OTHER]]);
        await pool.end();
    });

    test('이름 조회(서버별 산출물 안내 판정)는 목록과 같은 서버를 상한 없이 설치 순으로', async () => {
        expect(await repo.listConnectedServerNames(UID)).toEqual(['intro-old', 'intro-ext', 'intro-new']);
        const { rows } = await repo.listConnectedServers(UID, 30);
        expect([...await repo.listConnectedServerNames(UID)].sort()).toEqual(rows.map((r) => r.name).sort());
        expect(await repo.listConnectedServerNames(`${UID}-none`)).toEqual([]);
    });

    test('목록은 쓸 수 있고 켜진 본인 서버만, 최근 설치 순 — 꺼짐·수동·승인 전·회수·남의 것·전역은 빠진다', async () => {
        await repo.upsertIntroduction(intro(sid('new'), { title: '새 서버', description: '서버 설명', instructionsLine: '안내', toolNames: ['a', 'b'] }));
        const { rows, total } = await repo.listConnectedServers(UID, 30);
        expect(total).toBe(3);
        expect(rows.map((r) => r.id)).toEqual([sid('new'), sid('ext'), sid('old')]);
        expect(rows[0]).toEqual({
            id: sid('new'), name: 'intro-new', catalogDescription: null, extensionDescription: null,
            title: '새 서버', serverDescription: '서버 설명', instructionsLine: '안내', toolNames: ['a', 'b'],
        });
        expect(rows[1]).toMatchObject({ extensionDescription: '확장 설명', toolNames: [] });
        expect(rows[2]).toMatchObject({ catalogDescription: '카탈로그 설명' });
    });

    test('지운 확장의 설명은 싣지 않는다 — 확장 제거는 서버 행도 지우지만, 남은 행이 있어도 설명은 빠진다', async () => {
        await server('stale', 0, { extension: EXT_REMOVED });
        try {
            const { rows } = await repo.listConnectedServers(UID, 30);
            expect(rows[0]).toMatchObject({ id: sid('stale'), extensionDescription: null });
            expect(rows.find((r) => r.id === sid('ext'))?.extensionDescription).toBe('확장 설명');
        } finally {
            await pool.query(`DELETE FROM mcp_servers WHERE id = $1`, [sid('stale')]);
        }
    });

    test('상한은 가장 최근에 설치한 것부터 남기고, 전체 개수는 그대로 알린다', async () => {
        const { rows, total } = await repo.listConnectedServers(UID, 2);
        expect(rows.map((r) => r.id)).toEqual([sid('new'), sid('ext')]);
        expect(total).toBe(3);
        expect(await repo.listConnectedServers(`nobody-${SUFFIX}`, 30)).toEqual({ rows: [], total: 0 });
    });

    test('소개 upsert — 서버당 1행, 값이 같으면 고치지 않고 달라지면 고친다', async () => {
        const at = async () => (await pool.query(`SELECT observed_at, title FROM mcp_server_introductions WHERE server_id = $1`, [sid('old')])).rows;
        await repo.upsertIntroduction(intro(sid('old'), { title: '처음' }));
        const [first] = await at();
        await repo.upsertIntroduction(intro(sid('old'), { title: '처음' }));
        expect((await at())[0].observed_at).toEqual(first.observed_at);
        await repo.upsertIntroduction(intro(sid('old'), { title: '바뀜' }));
        const rows = await at();
        expect(rows).toHaveLength(1);
        expect(rows[0].title).toBe('바뀜');
    });

    test('DB 에 없는 서버는 조용히 건너뛰고, 서버를 지우면 소개도 지워진다', async () => {
        await expect(repo.upsertIntroduction(intro(`missing-${SUFFIX}`))).resolves.toBeUndefined();
        await repo.upsertIntroduction(intro(sid('off'), { title: 'x' }));
        await pool.query(`DELETE FROM mcp_servers WHERE id = $1`, [sid('off')]);
        const left = await pool.query(`SELECT 1 FROM mcp_server_introductions WHERE server_id = ANY($1)`, [[sid('off'), `missing-${SUFFIX}`]]);
        expect(left.rowCount).toBe(0);
    });

    test('표가 없으면(팩 마이그레이션 전) 소개 없이 목록을 낸다', async () => {
        // 트랜잭션 안에서는 첫 조회의 오류가 트랜잭션을 깨므로, 표 이름을 잠시 바꿔 "없는 표"를 만든다
        const hold = `mcp_server_introductions_hold_${SUFFIX}`;
        await pool.query(`ALTER TABLE mcp_server_introductions RENAME TO ${hold}`);
        try {
            const { rows, total } = await repo.listConnectedServers(UID, 30);
            expect(total).toBe(3);
            expect(rows[0]).toMatchObject({ id: sid('new'), title: null, serverDescription: null, toolNames: [] });
            expect(rows[2]).toMatchObject({ catalogDescription: '카탈로그 설명' });
        } finally {
            await pool.query(`ALTER TABLE ${hold} RENAME TO mcp_server_introductions`);
        }
    });

    test('되돌리기 SQL 은 표를 지우고, 다시 적용하면 돌아온다(멱등)', async () => {
        const exists = async () => (await pool.query(`SELECT to_regclass('mcp_server_introductions') AS t`)).rows[0].t !== null;
        await pool.query(fs.readFileSync(ROLLBACK, 'utf8'));
        expect(await exists()).toBe(false);
        await pool.query(fs.readFileSync(ROLLBACK, 'utf8'));
        await pool.query(fs.readFileSync(MIGRATION, 'utf8'));
        expect(await exists()).toBe(true);
    });
});
