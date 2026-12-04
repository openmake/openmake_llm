/**
 * 계정 삭제 뒤 그 사용자의 생성 산출물이 공개로 바뀌지 않는다 — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * generated_artifacts.owner_user_id 는 users FK ON DELETE SET NULL 이고, 읽기 판정(runtime-ports/artifact-store)은 소유자 NULL 을
 * 게스트 산출물로 보고 공개(guest_public)한다. deleteUser 가 그 사용자의 산출물을 삭제 표시하지 않으면 비공개 파일이 로그인 없이 열린다.
 * 실제 `/generated` 라우터·저장·판정 코드로 HTTP 요청을 보내 확인한다(인증 미들웨어만 머리글로 대체).
 *  ① 소유자 산출물: 삭제 전 익명 401·소유자 200 → 삭제 뒤 익명 404(deleted), 행은 deleted_at 표시
 *  ② 다른 사용자 산출물·게스트 산출물은 그대로(게스트는 종전처럼 공개)
 *  ③ 자가개선 메모리 사본에서도 그 사용자의 피드백이 빠진다
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const CONN = process.env.TEST_DATABASE_URL;
let mockPool: Pool;
jest.mock('../models/unified-database', () => ({
    getPool: () => mockPool,
    getUnifiedDatabase: () => ({ getPool: () => mockPool }),
}));
jest.mock('../../services/local-bridge/registry', () => ({ getLocalBridgeRegistry: () => ({ disconnectByUser: jest.fn() }) }));
// 인증만 대체 — x-test-user 머리글이 있으면 그 사용자, 없으면 익명
jest.mock('../../auth', () => ({
    optionalAuth: async (req: { headers: Record<string, string>; user?: unknown }, _res: unknown, next: () => void) => {
        if (req.headers['x-test-user']) req.user = { id: req.headers['x-test-user'], role: 'user' };
        next();
    },
    requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import express from 'express';
import request from 'supertest';
import { getUserManager } from '../user-manager';
import { getAddonDataModules } from '../../addon-host/addon-data';
import { saveGeneratedArtifact } from '../../runtime-ports/artifact-store';
import { generatedArtifactsRouter } from '../../routes/generated-artifacts.routes';
import { getAgentLearningSystem } from '../../agents/learning';

const describeOrSkip = CONN ? describe : describe.skip;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);
const ids = { target: `gen-target-${TAG}`, other: `gen-other-${TAG}` };
const AGENT = `gen-agent-${TAG}`;
/** PNG 서명 + 표식 — sniffMime 이 image/png 로 본다 */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`png-${TAG}`)]);
/** 비공개 산출물 디렉토리 — DB 가 없어 건너뛸 때 남지 않게 beforeAll 에서 만든다 */
let privateDir = '';

function app() {
    const a = express();
    a.use('/generated', generatedArtifactsRouter);
    return a;
}
const save = (userId: string | undefined) =>
    saveGeneratedArtifact({ userId }, { kind: 'image', prefix: 'erase', ext: 'png', bytes: PNG, mime: 'image/png' });

describeOrSkip('UserManager.deleteUser — 생성 산출물·자가개선 메모리 사본 (실제 Postgres)', () => {
    const files: string[] = [];
    const prevPrivateDir = process.env.GENERATED_PRIVATE_DIR;

    beforeAll(async () => {
        privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-gen-erase-'));
        process.env.GENERATED_PRIVATE_DIR = privateDir;
        mockPool = new Pool({ connectionString: CONN, max: 4 });
        for (const id of Object.values(ids)) {
            await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [id]);
        }
        await getUserManager().ensureReady().catch(() => undefined);
    });

    afterAll(async () => {
        await mockPool.query(`DELETE FROM generated_artifacts WHERE file_name = ANY($1::text[])`, [files]);
        await mockPool.query(`DELETE FROM agent_feedback WHERE agent_id = $1`, [AGENT]);
        await mockPool.query(`DELETE FROM users WHERE id = ANY($1::text[])`, [Object.values(ids)]);
        await mockPool.end();
        if (privateDir) fs.rmSync(privateDir, { recursive: true, force: true });
        if (prevPrivateDir === undefined) delete process.env.GENERATED_PRIVATE_DIR; else process.env.GENERATED_PRIVATE_DIR = prevPrivateDir;
    });

    it('① 소유자 산출물은 계정 삭제 뒤 익명에게 열리지 않는다 ② 다른 사용자·게스트 산출물은 그대로', async () => {
        const mine = await save(ids.target);
        const others = await save(ids.other);
        const guest = await save(undefined);
        files.push(mine.fileName, others.fileName, guest.fileName);

        // 삭제 전 — 비공개: 익명 401, 소유자 200
        expect((await request(app()).get(mine.urlPath)).status).toBe(401);
        expect((await request(app()).get(mine.urlPath).set('x-test-user', ids.target)).status).toBe(200);

        expect(getAddonDataModules().filter((m) => m.error)).toEqual([]);
        expect(await getUserManager().deleteUser(ids.target)).toBe(true);

        // 삭제 뒤 — 익명 요청이 파일 바이트를 받지 못한다(삭제 표시 → 404 deleted)
        const anon = await request(app()).get(mine.urlPath);
        expect({ status: anon.status, code: anon.body?.error?.code }).toEqual({ status: 404, code: 'DELETED' });
        const rows = await mockPool.query(
            `SELECT file_name, owner_user_id, deleted_at IS NOT NULL AS deleted FROM generated_artifacts WHERE file_name = ANY($1::text[]) ORDER BY file_name`,
            [files]);
        const byName = Object.fromEntries(rows.rows.map((r) => [r.file_name, { owner: r.owner_user_id, deleted: r.deleted }]));
        expect(byName).toEqual({
            [mine.fileName]: { owner: null, deleted: true },
            [others.fileName]: { owner: ids.other, deleted: false },
            [guest.fileName]: { owner: null, deleted: false },
        });

        // 다른 사용자 산출물은 여전히 비공개, 게스트 산출물은 종전처럼 공개
        expect((await request(app()).get(others.urlPath)).status).toBe(401);
        expect((await request(app()).get(others.urlPath).set('x-test-user', ids.other)).status).toBe(200);
        expect((await request(app()).get(guest.urlPath)).status).toBe(200);
    });

    it('③ 자가개선 메모리 사본에서 지운 사용자의 피드백이 빠진다', async () => {
        await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user') ON CONFLICT (id) DO NOTHING`, [ids.target]);
        const learning = getAgentLearningSystem();
        await learning.collectFeedback({ agentId: AGENT, userId: ids.target, rating: 1, query: `지울 질문 ${TAG}`, response: '답', comment: '지울 코멘트' });
        await learning.collectFeedback({ agentId: AGENT, userId: ids.other, rating: 5, query: '남을 질문', response: '답' });
        expect(learning.getFeedbacks(AGENT).map((f) => f.userId).sort()).toEqual([ids.other, ids.target].sort());

        expect(await getUserManager().deleteUser(ids.target)).toBe(true);

        expect(learning.getFeedbacks(AGENT).map((f) => ({ userId: f.userId, query: f.query })))
            .toEqual([{ userId: ids.other, query: '남을 질문' }]);
    });
});
