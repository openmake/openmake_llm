/**
 * 승인 대기 MCP 서버 라우트 — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용) + supertest.
 * 초안은 설치 엔진이 쓰는 저장 연산으로 만든다(조직 배포처럼 사용자 확인 없이 들어온 설치).
 */
// 확장 원격 MCP 는 승인 때 호스트를 다시 확인하고 확인하지 못하면 400(MCP_REMOTE_URL_UNRESOLVED)이다.
// 시험 호스트(mcp.example.com)는 실제로 확인되지 않으므로 DNS 응답만 공인 주소로 바꿔 끼운다 — SSRF 판정은 실제 코드.
jest.mock('../../../security/ssrf-guard', () => {
    const actual = jest.requireActual('../../../security/ssrf-guard');
    return {
        ...actual,
        validateOutboundUrl: (raw: string) => actual.validateOutboundUrl(raw, async () => ({ address: '93.184.215.14' })),
    };
});
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createMcpServerDraftRouter } from '../routes/mcp-server-drafts.routes';
import { mcpServerComponentStore } from '../data/mcp-server-component-store';
import { McpCatalogRepository } from '../data/mcp-catalog-repository';
import { assertNetworkPermitted } from '../server-network';
import { decryptToken } from '../../../utils/token-crypto';

const CONN = process.env.TEST_DATABASE_URL;
const TAG = randomUUID().slice(0, 8);
const USER = `draft-route-${TAG}`;
const EXT = `user-ext-draft-route-${TAG}`;
const describeOrSkip = CONN ? describe : describe.skip;

let pool: Pool;
const appAs = (user: { id: string; role: 'user' | 'admin' } | null) => {
    const app = express();
    app.use(express.json());
    app.use((req: Request, _res: Response, next: NextFunction) => {
        if (user) Object.assign(req, { userId: user.id, user: { id: user.id, userId: user.id, role: user.role } });
        next();
    });
    app.use('/api/mcp/servers', createMcpServerDraftRouter(() => pool));
    return app;
};
const owner = () => appAs({ id: USER, role: 'user' });

async function draft(manifestMeta: Record<string, unknown> = {}): Promise<string> {
    const { id } = await mcpServerComponentStore(pool).insertInstalled({
        extensionId: EXT, userId: USER, serverKey: 'pg', name: `pg-${randomUUID().slice(0, 6)}`,
        transportType: 'stdio', command: 'npx', args: ['-y', 'pg-mcp@1.0.0'], url: null,
        env: { DATABASE_URL: '${USER_DATABASE_URL}' }, sensitiveKeys: ['DATABASE_URL'], sandboxNetwork: 'full', catalogTemplateId: null,
        manifestMeta: { source: 'extension', requiredEnv: ['DATABASE_URL'], envHints: [{ key: 'DATABASE_URL', sensitive: true }], ...manifestMeta },
        activate: false,
    });
    return id;
}

describeOrSkip('승인 대기 MCP 서버', () => {
    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN });
        await pool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [USER]);
        await pool.query(
            `INSERT INTO user_extensions (id, user_id, name, version, source_url, source_ref, source_path, source_hash, manifest)
             VALUES ($1, $2, 'draft-route', '1.0.0', 'https://github.com/o/r', 'sha', 'plugin.json', 'h', '{}')`, [EXT, USER],
        );
    });
    beforeEach(async () => { await pool.query(`DELETE FROM mcp_servers WHERE user_id = $1`, [USER]); });
    afterAll(async () => {
        await pool.query(`DELETE FROM mcp_servers WHERE user_id = $1`, [USER]);
        await pool.query(`DELETE FROM user_extensions WHERE id = $1`, [EXT]);
        await pool.query(`DELETE FROM users WHERE id = $1`, [USER]);
        await pool.end();
    });

    it('목록은 본인 것만, 로그인하지 않으면 401', async () => {
        const id = await draft();
        const r = await request(owner()).get('/api/mcp/servers/drafts');
        expect(r.status).toBe(200);
        expect(r.body.data.map((d: { id: string; status: string; user_id: string }) => [d.id, d.status, d.user_id])).toEqual([[id, 'draft', USER]]);
        expect((await request(appAs({ id: `other-${TAG}`, role: 'user' })).get('/api/mcp/servers/drafts')).body.data).toEqual([]);
        expect((await request(appAs(null)).get('/api/mcp/servers/drafts')).status).toBe(401);
    });

    it('승인 — 켜지고 비밀 값은 암호로 저장된다. 연결 실패는 승인을 되돌리지 않는다', async () => {
        const id = await draft();
        const r = await request(owner()).post(`/api/mcp/servers/${id}/approve`).send({ envOverrides: { DATABASE_URL: 'postgres://test' } });
        expect(r.status).toBe(200);
        // 테스트엔 supervisor 가 없어 spawned=false 로 떨어지되 승인 응답은 200 이어야 한다
        expect(r.body).toMatchObject({ spawned: false, data: { status: 'active', enabled: true, auto_spawn: true } });
        expect(decryptToken(r.body.data.env.DATABASE_URL)).toBe('postgres://test');
    });

    it('승인 전에는 사용으로 켤 수 없고, 승인한 뒤에는 켜고 끈다', async () => {
        const id = await draft();
        const repo = new McpCatalogRepository(pool);
        const enabled = async () => (await pool.query(`SELECT enabled FROM mcp_servers WHERE id = $1`, [id])).rows[0].enabled;
        expect([await repo.setServerEnabled(id, true), await enabled()]).toEqual([false, false]);
        expect([await repo.setServerEnabled(id, false), await enabled()]).toEqual([true, false]);
        await request(owner()).post(`/api/mcp/servers/${id}/approve`).send({ envOverrides: { DATABASE_URL: 'postgres://test' } });
        expect([await repo.setServerEnabled(id, false), await enabled()]).toEqual([true, false]);
        expect([await repo.setServerEnabled(id, true), await enabled()]).toEqual([true, true]);
    });

    it('확장의 네트워크 권한이 닫혀 있으면 원격 서버는 켜지도 승인하지도 않는다 — 다시 승인하면 된다', async () => {
        const { id } = await mcpServerComponentStore(pool).insertInstalled({
            extensionId: EXT, userId: USER, serverKey: 'cloud', name: `cloud-${randomUUID().slice(0, 6)}`, transportType: 'streamable-http',
            command: null, args: null, url: 'https://mcp.example.com/mcp', env: {}, sensitiveKeys: [], sandboxNetwork: 'full', catalogTemplateId: null,
            manifestMeta: { source: 'extension' }, activate: false,
        });
        const local = await draft();
        const permission = (state: string, granted: string | null) => pool.query(
            `UPDATE user_extensions SET permission_state = $2, permissions_granted = $3::jsonb WHERE id = $1`, [EXT, state, granted]);
        const check = async (serverId = id) => assertNetworkPermitted(pool, (await new McpCatalogRepository(pool).getServerById(serverId))!);
        try {
            await permission('review_required', '[]');
            await expect(check()).rejects.toMatchObject({ statusCode: 409, code: 'PERMISSION_DENIED' });
            const r = await request(owner()).post(`/api/mcp/servers/${id}/approve`).send({});
            expect([r.status, r.body.error]).toEqual([409, 'PERMISSION_DENIED']);
            expect((await pool.query(`SELECT status, enabled FROM mcp_servers WHERE id = $1`, [id])).rows).toEqual([{ status: 'draft', enabled: false }]);
            // stdio 서버는 네트워크 없이 돈다
            await check(local);

            await permission('reviewed', '["network:internet"]');
            await check();
            expect((await request(owner()).post(`/api/mcp/servers/${id}/approve`).send({})).status).toBe(200);
        } finally { await permission('legacy_unreviewed', null); }
        await check();
    });

    it('필수 값이 비면 422 와 빈 칸 이름', async () => {
        const r = await request(owner()).post(`/api/mcp/servers/${await draft()}/approve`).send({});
        expect(r.status).toBe(422);
        expect(r.body).toMatchObject({ error: 'REQUIRED_ENV_MISSING', missing: ['DATABASE_URL'] });
    });

    it('위험 명령으로 판정된 초안은 409', async () => {
        const id = await draft({ conventionFindings: [{ rule: 'curl-pipe-sh', severity: 'error', message: 'x' }] });
        const r = await request(owner()).post(`/api/mcp/servers/${id}/approve`).send({ envOverrides: { DATABASE_URL: 'postgres://x' } });
        expect(r.status).toBe(409);
        expect(r.body.error).toBe('CONVENTION_BLOCKED');
    });

    it('거절 — 보관되고, 다시 승인할 수 없다', async () => {
        const id = await draft();
        const r = await request(owner()).post(`/api/mcp/servers/${id}/reject`).send({});
        expect(r.status).toBe(200);
        expect(r.body.data.status).toBe('archived');
        expect((await request(owner()).post(`/api/mcp/servers/${id}/approve`).send({})).body).toMatchObject({ error: 'NOT_DRAFT' });
    });

    it('남의 초안은 403, 관리자는 승인할 수 있다', async () => {
        const id = await draft();
        expect((await request(appAs({ id: `other-${TAG}`, role: 'user' })).post(`/api/mcp/servers/${id}/approve`).send({})).status).toBe(403);
        const r = await request(appAs({ id: `admin-${TAG}`, role: 'admin' })).post(`/api/mcp/servers/${id}/approve`).send({ envOverrides: { DATABASE_URL: 'postgres://admin' } });
        expect(r.status).toBe(200);
        expect(r.body.data.status).toBe('active');
    });
});
