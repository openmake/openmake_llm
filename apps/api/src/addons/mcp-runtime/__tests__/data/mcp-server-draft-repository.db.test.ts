/**
 * 승인 대기 MCP 서버 저장소 — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용).
 * 초안은 설치 엔진의 저장 연산(`insertInstalled({ activate: false })`)이 만든다.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { McpServerDraftRepository, missingRequiredEnv } from '../../data/mcp-server-draft-repository';
import { mcpServerComponentStore } from '../../data/mcp-server-component-store';
import { decryptToken } from '../../../../utils/token-crypto';

const CONN = process.env.TEST_DATABASE_URL;
const TAG = randomUUID().slice(0, 8);
const USER = `mcp-draft-${TAG}`;
const EXT = `user-ext-mcp-draft-${TAG}`;
const describeOrSkip = CONN ? describe : describe.skip;

describeOrSkip('McpServerDraftRepository', () => {
    let pool: Pool;
    let repo: McpServerDraftRepository;
    const draft = async (over: { env?: Record<string, string>; manifestMeta?: Record<string, unknown>; activate?: boolean } = {}): Promise<string> =>
        (await mcpServerComponentStore(pool).insertInstalled({
            extensionId: EXT, userId: USER, serverKey: 's', name: `d-${randomUUID().slice(0, 8)}`,
            transportType: 'stdio', command: 'npx', args: ['-y', 'pkg@1.0.0'], url: null, env: {}, sensitiveKeys: [],
            sandboxNetwork: 'full', catalogTemplateId: null, manifestMeta: { source: 'extension' }, activate: false, ...over,
        })).id;
    const approve = (id: string, over: Partial<Parameters<McpServerDraftRepository['approve']>[0]> = {}) => repo.approve({ id, userId: USER, isAdmin: false, ...over });

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN });
        repo = new McpServerDraftRepository(pool);
        await pool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [USER]);
        await pool.query(
            `INSERT INTO user_extensions (id, user_id, name, version, source_url, source_ref, source_path, source_hash, manifest)
             VALUES ($1, $2, 'mcp-draft', '1.0.0', 'https://github.com/o/r', 'sha', 'plugin.json', 'h', '{}')`, [EXT, USER],
        );
    });
    beforeEach(async () => { await pool.query(`DELETE FROM mcp_servers WHERE user_id = $1`, [USER]); });
    afterAll(async () => {
        await pool.query(`DELETE FROM mcp_servers WHERE user_id = $1`, [USER]);
        await pool.query(`DELETE FROM user_extensions WHERE id = $1`, [EXT]);
        await pool.query(`DELETE FROM users WHERE id = $1`, [USER]);
        await pool.end();
    });

    it('목록 — 본인의 초안만, 최신순(켜진 서버는 빠진다)', async () => {
        const first = await draft();
        await pool.query(`UPDATE mcp_servers SET created_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [first]);
        const second = await draft();
        await draft({ activate: true });
        expect((await repo.listDrafts(USER)).map((d) => d.id)).toEqual([second, first]);
        expect(await repo.listDrafts('someone-else')).toEqual([]);
    });

    it('승인 — 켜지고 입력한 값이 합쳐진다. 꺼진 채 들어온 자동 연결도 함께 켠다', async () => {
        const id = await draft({ env: { LOG: 'info', DATABASE_URL: '${USER_DATABASE_URL}' } });
        expect(await repo.getById(id)).toMatchObject({ status: 'draft', enabled: false, auto_spawn: false, visibility: 'user_private', user_id: USER });
        const row = await approve(id, { envOverrides: { DATABASE_URL: 'postgres://user@host/db' } });
        expect(row).toMatchObject({ status: 'active', enabled: true, auto_spawn: true, env: { LOG: 'info', DATABASE_URL: 'postgres://user@host/db' } });
    });

    it('승인 — 비밀로 선언된 값만 암호로 저장하고, 제어 env 는 거절한다', async () => {
        const id = await draft({ manifestMeta: { envHints: [{ key: 'TOKEN', sensitive: true }, { key: 'MODE' }] } });
        await expect(approve(id, { envOverrides: { NODE_OPTIONS: '--require x' } })).rejects.toThrow(/NODE_OPTIONS/);
        const row = await approve(id, { envOverrides: { TOKEN: 'secret-value', MODE: 'fast' } });
        expect(row?.env?.MODE).toBe('fast');
        expect(row?.env?.TOKEN).not.toContain('secret-value');
        expect(decryptToken(String(row?.env?.TOKEN))).toBe('secret-value');
    });

    it('승인 — enableImmediately=false 면 꺼진 채', async () => {
        expect(await approve(await draft(), { enableImmediately: false })).toMatchObject({ status: 'active', enabled: false });
    });

    it('남의 초안은 바꾸지 못하고 관리자는 바꿀 수 있다', async () => {
        const id = await draft();
        expect(await approve(id, { userId: 'other-user' })).toBeNull();
        expect(await repo.reject(id, 'other-user', false)).toBeNull();
        expect((await approve(id, { userId: 'admin-user', isAdmin: true }))?.status).toBe('active');
    });

    it('거절 — 보관된다. 이미 켜진 서버·이미 거절한 초안·없는 행은 null', async () => {
        const id = await draft();
        expect((await repo.reject(id, USER, false))?.status).toBe('archived');
        expect(await repo.reject(id, USER, false)).toBeNull();
        const active = await draft();
        await approve(active);
        expect(await repo.reject(active, USER, false)).toBeNull();
        expect(await approve('nope')).toBeNull();
    });
});

it('비어 있거나 자리표시자인 필수 값', () => {
    const meta = { requiredEnv: ['A', 'B', 'C'] };
    expect(missingRequiredEnv(meta, { A: 'x', B: '${B}' })).toEqual(['B', 'C']);
    expect(missingRequiredEnv(null, {})).toEqual([]);
});
