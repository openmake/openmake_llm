/**
 * 계정 삭제·소유자 소멸 뒤 생성 산출물이 공개로 바뀌지 않고 파일도 남지 않는다 — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * generated_artifacts.owner_user_id 는 users FK ON DELETE SET NULL 이다. 종전 읽기 판정(runtime-ports/artifact-store)은 소유자 NULL 을
 * 게스트 산출물로 보고 공개(guest_public)했다 — 223 부터는 저장할 때 정한 owner_kind = 'guest' 만 공개한다.
 * 실제 `/generated` 라우터·저장·판정·보존 스윕 코드로 확인한다(인증 미들웨어만 머리글로 대체).
 *  ① 소유자 산출물: 삭제 전 익명 401·소유자 200 → 삭제 뒤 익명 404, 행은 deleted_at 표시
 *  ② 다른 사용자 산출물·게스트 산출물은 그대로(게스트는 종전처럼 공개)
 *  ③ 자가개선 메모리 사본에서도 그 사용자의 피드백이 빠진다
 *  ④ 계정 삭제 때 그 사용자의 파일을 디스크에서도 바로 지운다(다른 사용자·게스트 파일은 남는다)
 *  ⑤ 바로 지우기가 실패해도 삭제는 성공하고(링크는 404 deleted), 보존 스윕이 삭제 표시된 행의 파일을 뒤처리한다
 *  ⑥ 그 사용자가 공개 게시한 예약 리포트 디렉토리도 지운다 — slug 는 스케줄 하나만 쓴다(224 — 다른 사용자가 같은 slug 를 쓸 수 없다)
 *  ⑦ deleteUser 를 거치지 않고 사용자 행이 지워져도(직접 SQL) 산출물은 공개되지 않는다 · guest 표시 행은 소유자를 가질 수 없다
 *  ⑧ 224 만 롤백돼 slug 가 겹쳐도(실제 롤백 파일로 인덱스를 걷는다) 다른 사용자·소유자 없는 스케줄도 쓰는 slug(대소문자 무시)의
 *     게시본은 지우지 않는다 — 계정 삭제의 방어 분기. 끝나면 224 를 다시 적용해 인덱스를 되살린다
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// ⑧ 이 그대로 적용하는 224 마이그레이션·롤백 파일
const DB_DIR = path.resolve(__dirname, '../../../../../db');
const MIGRATION_224 = fs.readFileSync(path.join(DB_DIR, 'migrations/224_agent_task_schedule_publish_slug_unique.sql'), 'utf8');
const ROLLBACK_224 = fs.readFileSync(path.join(DB_DIR, 'migrations/rollbacks/224_agent_task_schedule_publish_slug_unique.sql'), 'utf8');

// 예약 리포트 게시 루트는 설정 모듈을 처음 불러올 때 env 로 정해진다 — 앱 모듈 import 보다 먼저 임시 경로를 준다
// (TS 는 import 를 적힌 순서대로 require 한다). 디렉토리는 DB 가 있을 때만 beforeAll 에서 만든다.
const PUBLISH_DIR = path.join(os.tmpdir(), `omk-gen-erase-reports-${process.pid}-${Date.now()}`);
const prevPublishDir = process.env.AGENT_TASK_SCHEDULE_PUBLISH_DIR;
process.env.AGENT_TASK_SCHEDULE_PUBLISH_DIR = PUBLISH_DIR;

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
import { reapStaleGeneratedMedia } from '../../services/generated-media-retention';
import * as schedulePublish from '../../services/agent-task/schedule-publish';

const describeOrSkip = CONN ? describe : describe.skip;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);
const ids = {
    target: `gen-target-${TAG}`, other: `gen-other-${TAG}`, files: `gen-files-${TAG}`, sweep: `gen-sweep-${TAG}`,
    report: `gen-report-${TAG}`, reportOther: `gen-report-other-${TAG}`, orphan: `gen-orphan-${TAG}`,
    shared: `gen-shared-${TAG}`, sharedOther: `gen-shared-other-${TAG}`,
};
const AGENT = `gen-agent-${TAG}`;
/** PNG 서명 + 표식 — sniffMime 이 image/png 로 본다 */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`png-${TAG}`)]);
/** 비공개 산출물 디렉토리 — DB 가 없어 건너뛸 때 남지 않게 beforeAll 에서 만든다 */
let privateDir = '';
/** 보존 스윕에 줄 공개 root 대역(빈 폴더) */
let publicDir = '';

function app() {
    const a = express();
    a.use('/generated', generatedArtifactsRouter);
    return a;
}
const save = (userId: string | undefined) =>
    saveGeneratedArtifact({ userId }, { kind: 'image', prefix: 'erase', ext: 'png', bytes: PNG, mime: 'image/png' });
const onDisk = (fileName: string) => fs.existsSync(path.join(privateDir, fileName));
const rowOf = async (fileName: string) =>
    (await mockPool.query(`SELECT owner_user_id, owner_kind, deleted_at IS NOT NULL AS deleted FROM generated_artifacts WHERE file_name = $1`, [fileName])).rows[0];

describeOrSkip('UserManager.deleteUser — 생성 산출물·예약 리포트·자가개선 메모리 사본 (실제 Postgres)', () => {
    const files: string[] = [];
    const prevPrivateDir = process.env.GENERATED_PRIVATE_DIR;

    beforeAll(async () => {
        privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-gen-erase-'));
        publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-gen-erase-public-'));
        fs.mkdirSync(PUBLISH_DIR, { recursive: true });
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
        for (const dir of [privateDir, publicDir, PUBLISH_DIR]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
        if (prevPrivateDir === undefined) delete process.env.GENERATED_PRIVATE_DIR; else process.env.GENERATED_PRIVATE_DIR = prevPrivateDir;
        if (prevPublishDir === undefined) delete process.env.AGENT_TASK_SCHEDULE_PUBLISH_DIR; else process.env.AGENT_TASK_SCHEDULE_PUBLISH_DIR = prevPublishDir;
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

        // 삭제 뒤 — 익명 요청이 파일 바이트를 받지 못한다(행은 삭제 표시, 파일도 지워져 404)
        expect((await request(app()).get(mine.urlPath)).status).toBe(404);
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

    it('④ 계정 삭제 때 그 사용자의 파일을 디스크에서도 바로 지운다 — 다른 사용자·게스트 파일은 남는다', async () => {
        const mine = [await save(ids.files), await save(ids.files)];
        const others = await save(ids.other);
        const guest = await save(undefined);
        files.push(...mine.map((f) => f.fileName), others.fileName, guest.fileName);
        expect([...mine, others, guest].map((f) => onDisk(f.fileName))).toEqual([true, true, true, true]);

        expect(await getUserManager().deleteUser(ids.files)).toBe(true);

        expect(mine.map((f) => onDisk(f.fileName))).toEqual([false, false]);
        expect({ others: onDisk(others.fileName), guest: onDisk(guest.fileName) }).toEqual({ others: true, guest: true });
    });

    it('⑤ 바로 지우기가 실패해도 계정 삭제는 성공하고, 보존 스윕이 삭제 표시된 행의 파일을 지운다', async () => {
        const mine = await save(ids.sweep);
        const live = await save(ids.other);
        files.push(mine.fileName, live.fileName);

        const fsp = require('fs/promises') as typeof import('fs/promises');
        const unlink = jest.spyOn(fsp, 'unlink').mockRejectedValue(Object.assign(new Error('시험용 실패'), { code: 'EBUSY' }));
        try {
            expect(await getUserManager().deleteUser(ids.sweep)).toBe(true);
        } finally {
            unlink.mockRestore();
        }
        expect((await mockPool.query('SELECT 1 FROM users WHERE id = $1', [ids.sweep])).rowCount).toBe(0);
        // 파일은 남았지만 링크는 이미 닫혔다(삭제 표시 → 404 deleted)
        expect(onDisk(mine.fileName)).toBe(true);
        const anon = await request(app()).get(mine.urlPath);
        expect({ status: anon.status, code: anon.body?.error?.code }).toEqual({ status: 404, code: 'DELETED' });

        // 보존 스윕 — TTL 이 지나지 않았어도 삭제 표시된 행의 파일은 지우고, 살아 있는 파일은 둔다
        const swept = reapStaleGeneratedMedia(Date.now(), publicDir, privateDir);
        expect(swept.removed).toBe(0);
        await swept.settled;
        expect({ mine: onDisk(mine.fileName), live: onDisk(live.fileName) }).toEqual({ mine: false, live: true });
    });

    it('⑥ 그 사용자가 공개 게시한 예약 리포트 디렉토리를 지운다 — slug 는 스케줄 하나만 써서 다른 사용자 게시본은 남는다', async () => {
        const ownA = `own-a-${TAG}`, ownB = `own-b-${TAG}`, theirs = `theirs-${TAG}`;
        const schedule = (owner: string, slug: string) => mockPool.query(
            `INSERT INTO agent_task_schedules (id, user_id, goal, interval_seconds, next_run_at, publish_slug) VALUES ($1, $2, 'g', 3600, NOW(), $3)`,
            [`sch-${randomUUID()}`, owner, slug]);
        await schedule(ids.report, ownA);
        await schedule(ids.report, ownB);
        await schedule(ids.reportOther, theirs);
        // 다른 사용자는 같은 slug(대소문자만 다른 것 포함)를 쓸 수 없다(224) — 삭제 쪽의 "다른 스케줄도 쓰면 남긴다" 는 닿지 않는
        // 방어 분기다(인덱스가 없을 때는 ⑧)
        for (const slug of [ownA, ownA.toUpperCase()]) {
            await expect(schedule(ids.reportOther, slug)).rejects.toMatchObject({ code: '23505', constraint: 'uq_agent_task_schedules_publish_slug' });
        }
        for (const slug of [ownA, ownB, theirs]) {
            fs.mkdirSync(path.join(PUBLISH_DIR, slug), { recursive: true });
            fs.writeFileSync(path.join(PUBLISH_DIR, slug, 'latest.html'), `<p>${slug}</p>`);
        }

        expect(await getUserManager().deleteUser(ids.report)).toBe(true);

        expect({
            ownA: fs.existsSync(path.join(PUBLISH_DIR, ownA)),
            ownB: fs.existsSync(path.join(PUBLISH_DIR, ownB)),
            theirs: fs.existsSync(path.join(PUBLISH_DIR, theirs, 'latest.html')),
        }).toEqual({ ownA: false, ownB: false, theirs: true });
        // 스케줄 행은 사용자 행과 함께 CASCADE 로 지워졌다 — 남은 건 다른 사용자 것뿐
        const left = await mockPool.query(
            `SELECT user_id, publish_slug FROM agent_task_schedules WHERE lower(publish_slug) = ANY($1::text[]) ORDER BY publish_slug`, [[ownA, ownB, theirs]]);
        expect(left.rows).toEqual([{ user_id: ids.reportOther, publish_slug: theirs }]);
    });

    it('⑦ deleteUser 를 거치지 않고 사용자 행이 지워져도 산출물은 공개되지 않는다 · guest 표시 행은 소유자를 가질 수 없다', async () => {
        const orphan = await save(ids.orphan);
        const others = await save(ids.other);
        const guest = await save(undefined);
        files.push(orphan.fileName, others.fileName, guest.fileName);

        // 직접 SQL 삭제 — FK ON DELETE SET NULL 만 일어난다(삭제 표시·파일 삭제 없음)
        await mockPool.query('DELETE FROM users WHERE id = $1', [ids.orphan]);
        expect(await rowOf(orphan.fileName)).toEqual({ owner_user_id: null, owner_kind: 'user', deleted: false });
        expect((await request(app()).get(orphan.urlPath)).status).toBe(401);
        expect((await request(app()).get(orphan.urlPath).set('x-test-user', ids.other)).status).toBe(403);

        // 게스트 산출물은 저장할 때 guest 로 표시돼 종전처럼 공개
        expect(await rowOf(guest.fileName)).toEqual({ owner_user_id: null, owner_kind: 'guest', deleted: false });
        expect((await request(app()).get(guest.urlPath)).status).toBe(200);

        // 소유자 있는 행을 guest 로 바꿔 공개할 수 없다(CHECK)
        await expect(mockPool.query(`UPDATE generated_artifacts SET owner_kind = 'guest' WHERE file_name = $1`, [others.fileName]))
            .rejects.toMatchObject({ code: '23514' });
    });

    it('⑧ 224 만 롤백돼 slug 가 겹쳐도 다른 사용자·소유자 없는 스케줄도 쓰는 slug 의 게시본은 지우지 않는다(방어 분기)', async () => {
        const own = `sh-own-${TAG}`, dup = `sh-dup-${TAG}`, shared = `sh-shared-${TAG}`, sys = `sh-sys-${TAG}`;
        // 대소문자만 다르다 — APFS(대소문자 무시)에선 같은 디렉토리, 대소문자를 가리는 파일 시스템에선 다른 디렉토리
        const mixedTheirs = `sh-mixed-${TAG}`, mixedMine = mixedTheirs.toUpperCase();
        const INDEX = 'uq_agent_task_schedules_publish_slug';
        const indexPresent = async () =>
            (await mockPool.query('SELECT to_regclass($1) IS NOT NULL AS present', [INDEX])).rows[0].present as boolean;
        /** 마이그레이션 러너처럼 트랜잭션으로 감싸 SQL 파일을 그대로 적용한다(224 의 LOCK TABLE 은 트랜잭션이 필요하다) */
        const applySql = async (sql: string) => {
            const c = await mockPool.connect();
            try {
                await c.query('BEGIN');
                await c.query(sql);
                await c.query('COMMIT');
            } catch (err) {
                await c.query('ROLLBACK');
                throw err;
            } finally {
                c.release();
            }
        };
        const created: string[] = [];
        const schedule = async (owner: string | null, slug: string) => {
            const id = `sch-${randomUUID()}`;
            created.push(id);
            await mockPool.query(
                `INSERT INTO agent_task_schedules (id, user_id, goal, interval_seconds, next_run_at, publish_slug) VALUES ($1, $2, 'g', 3600, NOW(), $3)`,
                [id, owner, slug]);
        };
        const published = (slug: string) => fs.existsSync(path.join(PUBLISH_DIR, slug, 'latest.html'));
        const publish = (slug: string) => {
            fs.mkdirSync(path.join(PUBLISH_DIR, slug), { recursive: true });
            fs.writeFileSync(path.join(PUBLISH_DIR, slug, 'latest.html'), `<p>${slug}</p>`);
        };

        expect(await indexPresent()).toBe(true);
        await applySql(ROLLBACK_224);
        const remove = jest.spyOn(schedulePublish, 'removePublishedScheduleOutput');
        try {
            expect(await indexPresent()).toBe(false);
            await schedule(ids.shared, own);
            await schedule(ids.shared, dup);
            await schedule(ids.shared, dup);
            await schedule(ids.shared, shared);
            await schedule(ids.sharedOther, shared);
            await schedule(ids.sharedOther, mixedTheirs);
            await schedule(ids.shared, mixedMine);
            await schedule(ids.shared, sys);
            await schedule(null, sys);
            // 다른 쪽 게시본을 먼저 만든다 — APFS 에선 mixedMine 이 같은 디렉토리를 가리킨다
            for (const slug of [shared, mixedTheirs, sys, own, dup, mixedMine]) publish(slug);

            expect(await getUserManager().deleteUser(ids.shared)).toBe(true);

            // 지우는 것은 그 사용자만 쓰던 slug 뿐이다(한 사용자가 두 번 쓴 slug 도 한 번)
            expect(remove.mock.calls.map(([slug]) => slug).sort()).toEqual([dup, own].sort());
            expect({
                own: fs.existsSync(path.join(PUBLISH_DIR, own)),
                dup: fs.existsSync(path.join(PUBLISH_DIR, dup)),
                shared: published(shared),
                mixedTheirs: published(mixedTheirs),
                mixedMine: published(mixedMine),
                sys: published(sys),
            }).toEqual({ own: false, dup: false, shared: true, mixedTheirs: true, mixedMine: true, sys: true });
            // 지운 사용자의 스케줄 행만 CASCADE 로 사라졌다
            const left = await mockPool.query(
                'SELECT user_id, publish_slug FROM agent_task_schedules WHERE id = ANY($1::text[]) ORDER BY publish_slug', [created]);
            expect(left.rows).toEqual([
                { user_id: ids.sharedOther, publish_slug: mixedTheirs },
                { user_id: ids.sharedOther, publish_slug: shared },
                { user_id: null, publish_slug: sys },
            ]);
        } finally {
            remove.mockRestore();
            // 겹친 행을 걷고 224 를 다시 적용해 인덱스를 되살린다(다른 시험이 인덱스를 전제한다)
            await mockPool.query('DELETE FROM agent_task_schedules WHERE id = ANY($1::text[])', [created]);
            await applySql(MIGRATION_224);
        }
        expect(await indexPresent()).toBe(true);
    });
});
