/**
 * 계정 삭제·내보내기의 Knowledge 몫 — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 *  ① 계정을 지우면 개인 Space 는 tombstone 되고(글·메모리는 바로 삭제) 정리 작업이 유예 뒤로 걸린다. 조직 Space·남의 Space 는 그대로다
 *  ② 그 정리 작업이 하는 일(runCleanup)이 문서·청크·원본 파일을 실제로 지운다
 *  ③ 내보내기는 본인의 개인 Space(메모리·문서 목록 포함)와, 지금 속한 조직에 본인이 올린 문서의 목록만 싣는다
 *  ④ add-on 을 한 번도 켜지 않았거나(표 없음) 옛 스키마(001)인 채 꺼져 있어도 계정 삭제를 막지 않는다
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

let mockPool: Pool;
jest.mock('../../../data/models/unified-database', () => ({
    getPool: () => mockPool,
    getUnifiedDatabase: () => ({ getPool: () => mockPool }),
}));
jest.mock('../../../services/local-bridge/registry', () => ({ getLocalBridgeRegistry: () => ({ disconnectByUser: jest.fn() }) }));

import { getUserManager } from '../../../data/user-manager';
import { knowledgeDataModule } from '../data-module';
import { runCleanup } from '../jobs/cleanup';
import { applyKnowledgeSchema, KNOWLEDGE_DB_LOCK_HOOK_TIMEOUT_MS, lockKnowledgeQueueTests } from './helpers/db-serial';

const TAG = randomUUID().slice(0, 8);
const OWNER = `kacct-own-${TAG}`;
const OTHER = `kacct-oth-${TAG}`;
const ORG = `kacct-org-${TAG}`;
const LEFT_ORG = `kacct-left-${TAG}`;
const space = { left: `s-left-${TAG}`, own: `s-own-${TAG}`, gone: `s-gone-${TAG}`, org: `s-org-${TAG}`, other: `s-oth-${TAG}` };

async function addSpace(id: string, scopeType: string, scopeId: string, createdBy: string): Promise<void> {
    await mockPool.query(
        `INSERT INTO knowledge_spaces (id, scope_type, scope_id, created_by, name, description, instructions)
         VALUES ($1, $2, $3, $4, '이름 ' || $1, '설명', '지침')`, [id, scopeType, scopeId, createdBy]);
    await mockPool.query(`INSERT INTO knowledge_space_memories (id, space_id, content, created_by) VALUES ($1, $2, '메모', $3)`,
        [`m-${id}`, id, createdBy]);
    await mockPool.query(
        `INSERT INTO knowledge_documents (id, space_id, logical_name, current_version_id, status, created_by)
         VALUES ('d-' || $1, $1, '문서.txt', 'v-' || $1, 'ready', $2)`, [id, createdBy]);
    await mockPool.query(
        `INSERT INTO knowledge_document_versions (id, document_id, content_hash, mime_type, original_filename, storage_ref, source_size, status, progress)
         VALUES ('v-' || $1, 'd-' || $1, md5($1), 'text/plain', '문서.txt', 'ref-' || $1, 10, 'ready', 100)`, [id]);
}

describeOrSkip('계정 삭제·내보내기의 Knowledge 몫 (실제 Postgres)', () => {
    let unlock: () => Promise<void> = async () => undefined;

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 4 });
        unlock = await lockKnowledgeQueueTests(mockPool);
        await applyKnowledgeSchema(mockPool);
        for (const id of [OWNER, OTHER]) {
            await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [id]);
        }
        await getUserManager().ensureReady().catch(() => undefined);
        await addSpace(space.own, 'user', OWNER, OWNER);
        await addSpace(space.gone, 'user', OWNER, OWNER);
        await addSpace(space.org, 'organization', ORG, OWNER);
        await addSpace(space.other, 'user', OTHER, OTHER);
        // 지금 속한 조직(ORG)과 이미 떠난 조직(LEFT_ORG) — 둘 다 문서는 OWNER 가 올렸다
        for (const id of [ORG, LEFT_ORG]) await mockPool.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $1, $1)', [id]);
        for (const id of [OWNER, OTHER]) await mockPool.query(`INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, 'member')`, [ORG, id]);
        await addSpace(space.left, 'organization', LEFT_ORG, OWNER);
        // 앱에서 이미 지우고 정리까지 끝난 Space — 행(이름·지침)과 메모리가 남아 있다
        await mockPool.query(`UPDATE knowledge_spaces SET status = 'purged', deleted_at = NOW() WHERE id = $1`, [space.gone]);
    }, KNOWLEDGE_DB_LOCK_HOOK_TIMEOUT_MS);

    afterAll(async () => {
        await mockPool.query('DELETE FROM knowledge_spaces WHERE id = ANY($1::text[])', [Object.values(space)]);
        await mockPool.query('DELETE FROM organizations WHERE id = ANY($1::text[])', [[ORG, LEFT_ORG]]);
        await mockPool.query('DELETE FROM users WHERE id = ANY($1::text[])', [[OWNER, OTHER]]);
        await unlock();
        await mockPool.end();
    });

    it('③ 내보내기 — 본인의 개인 Space 와 그 메모리·문서의 메타데이터만', async () => {
        const out = await knowledgeDataModule.exportUserData!(OWNER);
        const byId = (key: string): string[] => (out[key] as { id: string }[]).map((r) => r.id).sort();
        expect(byId('knowledgeSpaces')).toEqual([space.gone, space.own].sort());
        expect(byId('knowledgeDocuments')).toEqual([`d-${space.gone}`, `d-${space.own}`].sort());
        expect((out.knowledgeSpaces as { id: string }[]).find((s) => s.id === space.own)).toMatchObject({
            name: `이름 ${space.own}`, description: '설명', instructions: '지침', status: 'active', deleted_at: null,
        });
        const doc = (out.knowledgeDocuments as { id: string }[]).find((d) => d.id === `d-${space.own}`);
        expect(doc).toMatchObject({ space_id: space.own, name: '문서.txt', mime_type: 'text/plain', status: 'ready' });
        expect(doc).not.toHaveProperty('storage_ref');
        expect(byId('knowledgeSpaceMemories')).toEqual([`m-${space.gone}`, `m-${space.own}`].sort());
        expect((out.knowledgeSpaceMemories as { id: string }[])[0]).toMatchObject({ content: '메모' });
    });

    it('③ 내보내기 — 조직 Space 의 문서는 본인이 올렸고 지금 속한 조직의 것만', async () => {
        const uploads = async (userId: string) => (await knowledgeDataModule.exportUserData!(userId)).knowledgeOrganizationDocuments;
        expect(await uploads(OWNER)).toEqual([expect.objectContaining({
            id: `d-${space.org}`, space_id: space.org, organization_id: ORG, name: '문서.txt', status: 'ready',
        })]);
        expect(await uploads(OTHER)).toEqual([]);
    });

    it('① 계정 삭제 — 개인 Space 는 tombstone, 조직·남의 Space 는 그대로 ② 정리 작업이 문서와 원본 파일을 지운다', async () => {
        expect(await getUserManager().deleteUser(OWNER)).toBe(true);

        const rows = (await mockPool.query(
            `SELECT s.id, s.status, s.name, s.description, s.instructions, s.deleted_at IS NOT NULL AS deleted,
                    (SELECT COUNT(*)::int FROM knowledge_space_memories m WHERE m.space_id = s.id) AS memories
             FROM knowledge_spaces s WHERE s.id = ANY($1::text[])`, [Object.values(space)])).rows;
        const of = (id: string): unknown => rows.find((r) => r.id === id);
        const erased = { name: '', description: null, instructions: null, deleted: true, memories: 0 };
        expect(of(space.own)).toEqual({ id: space.own, status: 'tombstoned', ...erased });
        expect(of(space.gone)).toEqual({ id: space.gone, status: 'purged', ...erased });
        for (const id of [space.org, space.left, space.other]) {
            expect(of(id)).toEqual({ id, status: 'active', name: `이름 ${id}`, description: '설명', instructions: '지침', deleted: false, memories: 1 });
        }

        // 정리 작업은 새로 tombstone 한 Space 하나뿐이고, 앱의 삭제와 같은 유예(기본 프로필 30일) 뒤에 돈다
        const jobs = (await mockPool.query(
            `SELECT kind, space_id, state, actor_user_id, run_after > NOW() + INTERVAL '29 days' AS delayed
             FROM knowledge_ingestion_jobs WHERE space_id = ANY($1::text[])`, [Object.values(space)])).rows;
        expect(jobs).toEqual([{ kind: 'cleanup', space_id: space.own, state: 'queued', actor_user_id: null, delayed: true }]);

        const deleteStoredFile = jest.fn(async () => undefined);
        await runCleanup(space.own, { deleteStoredFile });
        expect(deleteStoredFile).toHaveBeenCalledWith(`ref-${space.own}`);
        const docs = (await mockPool.query('SELECT id FROM knowledge_documents WHERE space_id = ANY($1::text[]) ORDER BY id',
            [[space.own, space.org, space.other]])).rows.map((r) => r.id);
        expect(docs).toEqual([`d-${space.org}`, `d-${space.other}`].sort());
    });

    describe('④ 꺼진 add-on 의 스키마', () => {
        /** 빈 스키마에서 돌리고 되돌린다 — public 의 표는 보이지 않는다 */
        async function inFreshSchema(fn: (tx: PoolClient) => Promise<void>): Promise<void> {
            const client = await mockPool.connect();
            const schema = `kacct_${TAG}`;
            try {
                await client.query('BEGIN');
                await client.query(`CREATE SCHEMA ${schema}`);
                await client.query(`SET LOCAL search_path TO ${schema}`);
                await fn(client);
            } finally {
                await client.query('ROLLBACK');
                client.release();
            }
        }

        it('표가 없으면(한 번도 켜지 않음) 아무것도 하지 않는다', async () => {
            await inFreshSchema(async (tx) => {
                await expect(knowledgeDataModule.onUserDelete!(tx, OTHER)).resolves.toBeUndefined();
            });
        });

        it('001 만 적용된 채 꺼졌어도 tombstone·정리 작업을 남긴다', async () => {
            await inFreshSchema(async (tx) => {
                await tx.query('CREATE TABLE conversation_sessions (id TEXT PRIMARY KEY)');
                // pgvector 타입은 public 에 있어 이 스키마에서 안 보인다 — 임베딩 컬럼은 이 시험과 무관해 TEXT 로 대신한다
                await tx.query('CREATE DOMAIN vector AS TEXT');
                await tx.query(readFileSync(resolve(__dirname, '../../../../addons/builtin/knowledge-runtime/migrations/001_knowledge_spaces.sql'), 'utf8'));
                await tx.query(`INSERT INTO knowledge_spaces (id, scope_type, scope_id, created_by, name) VALUES ('old', 'user', $1, $1, '옛 공간')`, [OTHER]);
                await knowledgeDataModule.onUserDelete!(tx, OTHER);
                expect((await tx.query('SELECT status, name FROM knowledge_spaces')).rows).toEqual([{ status: 'tombstoned', name: '' }]);
                expect((await tx.query('SELECT kind, space_id FROM knowledge_ingestion_jobs')).rows).toEqual([{ kind: 'cleanup', space_id: 'old' }]);
            });
        });
    });
});
