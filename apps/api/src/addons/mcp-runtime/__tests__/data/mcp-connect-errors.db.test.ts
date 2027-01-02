/**
 * 직전 연결 실패의 까닭 — 다시 시작하는 동안에도 남고, 연결되거나 사용자가 멈추면 사라진다. 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용).
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { McpCatalogRepository } from '../../data/mcp-catalog-repository';
import { mcpServerComponentStore } from '../../data/mcp-server-component-store';

const CONN = process.env.TEST_DATABASE_URL;
const TAG = randomUUID().slice(0, 8);
const USERS = [`mcp-errors-a-${TAG}`, `mcp-errors-b-${TAG}`];
const describeOrSkip = CONN ? describe : describe.skip;

describeOrSkip('getLatestConnectErrors', () => {
    let pool: Pool;
    let repo: McpCatalogRepository;
    const ext = (user: string) => `user-ext-${user}`;
    const server = async (user = USERS[0]) => (await mcpServerComponentStore(pool).insertInstalled({
        extensionId: ext(user), userId: user, serverKey: `s-${randomUUID().slice(0, 8)}`, name: `s-${randomUUID().slice(0, 8)}`,
        transportType: 'stdio', command: 'npx', args: ['-y', 'pkg@1.0.0'], url: null, env: {}, sensitiveKeys: [],
        sandboxNetwork: 'full', catalogTemplateId: null, manifestMeta: { source: 'extension' }, activate: true,
    })).id;
    /** 상태가 바뀐 차례대로 적는다 — 실제로 쓰는 기록 함수로 */
    const went = async (id: string, steps: Array<[Parameters<McpCatalogRepository['recordInstanceTransition']>[2], string?]>, user = USERS[0]) => {
        for (const [status, error] of steps) await repo.recordInstanceTransition(id, user, status, undefined, error);
    };
    const error = async (id: string, user = USERS[0]) => (await repo.getLatestConnectErrors(user, [id])).get(id)?.message;

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN });
        repo = new McpCatalogRepository(pool);
        for (const user of USERS) {
            await pool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [user]);
            await pool.query(
                `INSERT INTO user_extensions (id, user_id, name, version, source_url, source_ref, source_path, source_hash, manifest)
                 VALUES ($1, $2, 'mcp-errors', '1.0.0', 'https://github.com/o/r', 'sha', 'plugin.json', 'h', '{}')`, [ext(user), user],
            );
        }
    });
    afterAll(async () => {
        await pool.query(`DELETE FROM mcp_servers WHERE user_id = ANY($1)`, [USERS]);
        await pool.query(`DELETE FROM user_extensions WHERE user_id = ANY($1)`, [USERS]);
        await pool.query(`DELETE FROM users WHERE id = ANY($1)`, [USERS]);
        await pool.end();
    });

    it.each<[string, Array<['starting' | 'running' | 'crashed' | 'stopped', string?]>, string | undefined]>([
        ['실패했으면 그 까닭', [['starting'], ['crashed', '첫 실패']], '첫 실패'],
        ['다시 시작하는 동안에도 남는다', [['starting'], ['crashed', '첫 실패'], ['starting']], '첫 실패'],
        ['다시 실패하면 새 까닭', [['crashed', '첫 실패'], ['starting'], ['crashed', '둘째 실패']], '둘째 실패'],
        ['연결되면 사라진다', [['crashed', '첫 실패'], ['starting'], ['running']], undefined],
        ['연결됐다가 다시 시작하는 동안 옛 까닭을 되살리지 않는다', [['crashed', '첫 실패'], ['running'], ['starting']], undefined],
        ['사용자가 멈췄으면 없다', [['crashed', '첫 실패'], ['stopped']], undefined],
        ['처음 시작하는 중이면 없다', [['starting']], undefined],
    ])('%s', async (_name, steps, expected) => {
        const id = await server();
        await went(id, steps);
        expect(await error(id)).toBe(expected);
    });

    it('다른 사용자의 까닭은 보이지 않는다', async () => {
        const id = await server(USERS[1]);
        await went(id, [['crashed', '남의 실패']], USERS[1]);
        expect(await error(id)).toBeUndefined();
        expect(await error(id, USERS[1])).toBe('남의 실패');
    });
});
