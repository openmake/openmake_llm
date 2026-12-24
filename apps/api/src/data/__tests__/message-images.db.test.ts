/**
 * 사용자 메시지 첨부 이미지 저장(225) — 실제 Postgres + 실제 파일 시스템.
 * TEST_DATABASE_URL 이 없으면 skip 한다(로컬 본 DB·운영에 붙지 않는다 — 일회용 컨테이너 전용).
 * 일회용 스키마에 users·conversation_sessions·conversation_messages 를 만들어 search_path 앞에 두고(다른 테스트 행과 섞이지 않게)
 * 끝나면 지운다. 그 밖의 표(계정 삭제가 정리하는 표들)는 뒤의 public — scripts/setup-test-db.sh 가 적재한 전체 스키마 — 로 간다.
 * 이미지 루트는 임시 디렉토리(CHAT_MESSAGE_IMAGES_DIR).
 *
 *  ① 저장: 파일로 쓰고 행엔 메타만, 조회는 같은 출처 경로   ② 익명 세션·저장 형식 아님은 저장 안 함   ③ 같은 행에 두 번 저장 안 함
 *  ④ 라우트: 소유자·관리자만, 응답 헤더, 404 들          ⑤ 대화 삭제·전체 삭제·보존 정리         ⑥ 계정 삭제
 *  ⑦ 복제(같은 소유자만 잇는다)                          ⑧ 고아 스윕                              ⑨ 데이터 내보내기
 *  ⑩ 소유자별 상한 축출                                  ⑪ 마이그레이션 225 멱등            ⑫ 우회 삭제(사용자·세션·메시지 행 직접 삭제) 뒤 고아 스윕
 *  ⑬ 이력 이미지 읽기(다시 연 대화에서 이어 물을 때 모델에 다시 싣는 data URL)
 */
// 소유자별 세션 상한(⑩) — conversation-sessions 가 import 때 읽는다
process.env.MAX_CONVERSATION_SESSIONS = '3';

jest.mock('../models/unified-database', () => ({ getPool: jest.fn() }));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../addon-host/addon-data', () => ({ getAddonDataModules: () => [] }));
jest.mock('../../services/local-bridge/registry', () => ({ getLocalBridgeRegistry: () => ({ disconnectByUser: jest.fn() }) }));
jest.mock('../../auth', () => {
    const fromHeader = (req: { headers: Record<string, unknown>; user?: unknown }, _res: unknown, next: () => void) => {
        const h = req.headers['x-test-user'];
        if (typeof h === 'string') req.user = JSON.parse(h);
        next();
    };
    return { optionalAuth: fromHeader, requireAuth: fromHeader };
});
jest.mock('../../auth/middleware', () => ({
    requireAuth: (req: { headers: Record<string, unknown>; user?: unknown }, _res: unknown, next: () => void) => {
        const h = req.headers['x-test-user'];
        if (typeof h === 'string') req.user = JSON.parse(h);
        next();
    },
}));

import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { getPool } from '../models/unified-database';
import { addMessage, getMessages } from '../conversation-messages';
import { cleanupOldSessions, cloneSession, createSession, deleteAllSessionsByUserId, deleteSession, getSession } from '../conversation-sessions';
import { loadStoredMessageImages, persistUserMessageImages, sweepOrphanMessageImages } from '../message-images';
import { CHAT_SESSIONS_API_BASE } from '../message-image-refs';
import { getUserManager } from '../user-manager';
import { chatMessageImagesRouter } from '../../routes/chat-message-images.routes';
import { createExportController } from '../../controllers/export.controller';
import { errorHandler } from '../../utils/error-handler';
import { CHAT_MESSAGE_IMAGES } from '../../config/runtime-limits';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_msg_images_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

/** 1×1 PNG */
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG_DATA_URL = `data:image/png;base64,${PNG_B64}`;
/** JPEG 머리(magic) — raw base64 로도 받는다 */
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')}`;

const asUser = (id: string, role = 'user') => JSON.stringify({ id, role });

describeOrSkip('메시지 첨부 이미지 저장(225) — 일회용 스키마 + 임시 디렉토리', () => {
    let admin: Pool;
    let pool: Pool;
    let root: string;
    const prevDir = process.env.CHAT_MESSAGE_IMAGES_DIR;

    const app = express();
    app.use(CHAT_SESSIONS_API_BASE, chatMessageImagesRouter);
    app.use('/api/users/me/export', createExportController());
    app.use(errorHandler);

    const sessionDir = (owner: string, sid: string) => path.join(root, owner, sid);
    const filesIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
    const rowImages = async (messageId: string) => (await pool.query('SELECT images FROM conversation_messages WHERE id = $1', [Number(messageId)])).rows[0]?.images;

    /** 사용자 행 + 그 사용자의 세션 + 이미지 붙인 사용자 메시지 하나 */
    async function userMessageWithImages(userId: string, images: string[]) {
        await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x') ON CONFLICT (id) DO NOTHING`, [userId]);
        const s = await createSession(userId, '이미지 대화');
        const m = await addMessage(s.id, 'user', '', {});
        const stored = await persistUserMessageImages({ sessionId: s.id, messageId: m!.id, images });
        return { sessionId: s.id, messageId: m!.id, stored };
    }

    beforeAll(async () => {
        // 생성자 초기화(관리자·시스템 계정 보장)는 빈 모의 풀에서 끝낸다
        (getPool as jest.Mock).mockReturnValue({ query: jest.fn(async () => ({ rowCount: 0, rows: [] })) });
        await getUserManager().ensureReady().catch(() => undefined);

        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        await admin.query(`CREATE TABLE ${SCHEMA}.users (
            id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, email TEXT,
            role TEXT DEFAULT 'user' CHECK(role IN ('admin', 'user', 'guest')),
            created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
            last_login TIMESTAMPTZ, is_active BOOLEAN DEFAULT TRUE, tokens_valid_after TIMESTAMPTZ,
            birth_date DATE, custom_instructions TEXT, preferences JSONB, artifacts_enabled BOOLEAN)`);
        await admin.query(`CREATE TABLE ${SCHEMA}.conversation_sessions (
            id TEXT PRIMARY KEY, user_id TEXT REFERENCES ${SCHEMA}.users(id) ON DELETE CASCADE, anon_session_id TEXT, title TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), metadata JSONB, version INTEGER NOT NULL DEFAULT 1,
            folder_id TEXT, tags TEXT[] NOT NULL DEFAULT '{}', pinned_at TIMESTAMPTZ)`); // 157 — 내보내기가 폴더·태그를 함께 읽는다 · 227 — 세션 상한 축출이 고정을 본다
        await admin.query(`CREATE TABLE ${SCHEMA}.conversation_messages (
            id SERIAL PRIMARY KEY, session_id TEXT NOT NULL REFERENCES ${SCHEMA}.conversation_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')), content TEXT NOT NULL, model TEXT, agent_id TEXT,
            thinking TEXT, reasoning_summary TEXT, tokens INTEGER, response_time_ms INTEGER, created_at TIMESTAMPTZ DEFAULT NOW(),
            client_message_id TEXT, sources JSONB, search_count INTEGER, interrupted BOOLEAN NOT NULL DEFAULT FALSE)`); // 228 — 답 저장이 검색 횟수를 함께 넣는다
        await admin.query(`CREATE UNIQUE INDEX ON ${SCHEMA}.conversation_messages (session_id, client_message_id, role) WHERE client_message_id IS NOT NULL`);

        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA},public` });
        (getPool as jest.Mock).mockReturnValue(pool);
        // 225 — 두 번 적용해도 같다(멱등, ⑪)
        const migration = fs.readFileSync(path.resolve(__dirname, '../../../../../db/migrations/225_conversation_message_images.sql'), 'utf8');
        await pool.query(migration);
        await pool.query(migration);
    });

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-msg-images-'));
        process.env.CHAT_MESSAGE_IMAGES_DIR = root;
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    afterAll(async () => {
        if (prevDir === undefined) delete process.env.CHAT_MESSAGE_IMAGES_DIR; else process.env.CHAT_MESSAGE_IMAGES_DIR = prevDir;
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });

    it('⑪ 마이그레이션 225 — images 는 JSONB 열이다', async () => {
        const r = await pool.query(
            `SELECT data_type FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'conversation_messages' AND column_name = 'images'`,
            [SCHEMA],
        );
        expect(r.rows).toEqual([{ data_type: 'jsonb' }]);
    });

    it('① 저장: 래스터만 파일로 쓰고 행엔 메타만 둔다 — 조회 응답은 같은 출처 경로', async () => {
        const { sessionId, messageId, stored } = await userMessageWithImages('u1', [PNG_DATA_URL, JPEG_BYTES.toString('base64'), SVG_DATA_URL]);
        expect(stored).toBe(2);

        const refs = await rowImages(messageId);
        expect(refs).toHaveLength(2);
        expect(refs.map((r: { mime: string }) => r.mime)).toEqual(['image/png', 'image/jpeg']);
        expect(JSON.stringify(refs)).not.toContain(PNG_B64.slice(0, 24)); // 행에 base64 를 넣지 않는다
        const dir = sessionDir('u1', sessionId);
        expect(filesIn(dir)).toEqual(refs.map((r: { file: string }) => r.file).sort());
        expect(fs.readFileSync(path.join(dir, refs[0].file))).toEqual(Buffer.from(PNG_B64, 'base64'));
        expect(fs.readFileSync(path.join(dir, refs[1].file))).toEqual(JPEG_BYTES);
        expect(refs[0].sizeBytes).toBe(Buffer.from(PNG_B64, 'base64').length);
        expect(fs.statSync(path.join(dir, refs[0].file)).mode & 0o777).toBe(0o600);
        expect(root.startsWith(path.resolve(__dirname, '../../../../../apps/legacy-web/public'))).toBe(false);

        const expected = [0, 1].map((i) => `/api/chat/sessions/${sessionId}/messages/${messageId}/images/${i}`);
        expect((await getMessages(sessionId)).find((m) => m.id === messageId)?.images).toEqual(expected);
        expect((await getSession(sessionId))?.messages[0].images).toEqual(expected);
    });

    it('② 익명 세션·이미지 없음·저장 형식 아님(svg)은 저장하지 않는다', async () => {
        const anon = await createSession(undefined, '익명', null, 'anon-aaaa');
        const am = await addMessage(anon.id, 'user', '', {});
        expect(await persistUserMessageImages({ sessionId: anon.id, messageId: am!.id, images: [PNG_DATA_URL] })).toBe(0);
        expect(await rowImages(am!.id)).toBeNull();

        const svgOnly = await userMessageWithImages('u2', [SVG_DATA_URL, 'https://example.com/a.png']);
        expect(svgOnly.stored).toBe(0);
        expect(await rowImages(svgOnly.messageId)).toBeNull();
        expect(fs.existsSync(path.join(root, 'u2'))).toBe(false);
        expect((await getMessages(svgOnly.sessionId))[0].images).toBeUndefined();
    });

    it('③ 같은 행에 두 번 저장하지 않는다 — 두 번째에 쓴 파일은 지운다', async () => {
        const { sessionId, messageId } = await userMessageWithImages('u3', [PNG_DATA_URL]);
        expect(await persistUserMessageImages({ sessionId, messageId, images: [PNG_DATA_URL, PNG_DATA_URL] })).toBe(0);
        expect(await rowImages(messageId)).toHaveLength(1);
        expect(filesIn(sessionDir('u3', sessionId))).toHaveLength(1);
    });

    it('④ 라우트: 소유자·관리자만 받는다 — 형식·nosniff·sandbox, 남·비로그인 403, 맞지 않는 자리·파일 없음 404', async () => {
        const { sessionId, messageId } = await userMessageWithImages('u4', [PNG_DATA_URL, JPEG_BYTES.toString('base64')]);
        const other = await userMessageWithImages('u4b', [PNG_DATA_URL]);
        const [url0, url1] = (await getMessages(sessionId))[0].images!;

        const owner = await request(app).get(url0).set('x-test-user', asUser('u4')).buffer(true).parse((res, cb) => {
            const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
        expect(owner.status).toBe(200);
        expect(owner.headers['content-type']).toMatch(/^image\/png/);
        expect(owner.headers['x-content-type-options']).toBe('nosniff');
        expect(owner.headers['content-security-policy']).toContain('sandbox');
        expect(owner.headers['cache-control']).toContain('private');
        expect(owner.body).toEqual(Buffer.from(PNG_B64, 'base64'));
        expect((await request(app).get(url1).set('x-test-user', asUser('u4'))).headers['content-type']).toMatch(/^image\/jpeg/);
        expect((await request(app).get(url0).set('x-test-user', asUser('root-admin', 'admin'))).status).toBe(200);

        expect((await request(app).get(url0).set('x-test-user', asUser('u4b'))).status).toBe(403);
        expect((await request(app).get(url0)).status).toBe(403);

        const base = `${CHAT_SESSIONS_API_BASE}/${sessionId}/messages`;
        // 다른 세션의 메시지 id 를 이 세션 경로로 — 404(남의 이미지를 끌어오지 않는다)
        expect((await request(app).get(`${base}/${other.messageId}/images/0`).set('x-test-user', asUser('u4'))).status).toBe(404);
        expect((await request(app).get(`${base}/${messageId}/images/2`).set('x-test-user', asUser('u4'))).status).toBe(404);
        expect((await request(app).get(`${base}/${messageId}/images/x`).set('x-test-user', asUser('u4'))).status).toBe(404);
        expect((await request(app).get(`${base}/${messageId}/images/${CHAT_MESSAGE_IMAGES.SWEEP_BATCH}`).set('x-test-user', asUser('u4'))).status).toBe(404);
        // 파일이 디스크에 없으면 404
        const refs = await rowImages(messageId);
        fs.unlinkSync(path.join(sessionDir('u4', sessionId), refs[0].file));
        expect((await request(app).get(url0).set('x-test-user', asUser('u4'))).status).toBe(404);
        // 없는 세션 — 일반 사용자는 403(메시지 조회와 같다), 관리자는 404
        expect((await request(app).get(`${CHAT_SESSIONS_API_BASE}/nope/messages/1/images/0`).set('x-test-user', asUser('u4'))).status).toBe(403);
        expect((await request(app).get(`${CHAT_SESSIONS_API_BASE}/nope/messages/1/images/0`).set('x-test-user', asUser('root-admin', 'admin'))).status).toBe(404);
    });

    it('⑤ 대화 삭제·전체 삭제·보존 정리는 그 대화의 이미지 디렉토리도 지운다', async () => {
        const a = await userMessageWithImages('u5', [PNG_DATA_URL]);
        const b = await userMessageWithImages('u5', [PNG_DATA_URL]);
        const keep = await userMessageWithImages('u5x', [PNG_DATA_URL]);

        expect(await deleteSession(a.sessionId)).toBe(true);
        expect(fs.existsSync(sessionDir('u5', a.sessionId))).toBe(false);
        expect(filesIn(sessionDir('u5', b.sessionId))).toHaveLength(1);

        expect(await deleteAllSessionsByUserId('u5')).toBe(1);
        expect(fs.existsSync(sessionDir('u5', b.sessionId))).toBe(false);
        expect(filesIn(sessionDir('u5x', keep.sessionId))).toHaveLength(1);

        await pool.query(`UPDATE conversation_sessions SET updated_at = NOW() - INTERVAL '40 days' WHERE id = $1`, [keep.sessionId]);
        expect(await cleanupOldSessions(30)).toBeGreaterThanOrEqual(1);
        expect(fs.existsSync(sessionDir('u5x', keep.sessionId))).toBe(false);
    });

    it('⑥ 계정 삭제는 그 사용자의 이미지를 디렉토리째 지운다 — 다른 사용자 것은 남는다', async () => {
        const gone = await userMessageWithImages('u6', [PNG_DATA_URL]);
        const stay = await userMessageWithImages('u6b', [PNG_DATA_URL]);
        expect(fs.existsSync(sessionDir('u6', gone.sessionId))).toBe(true);

        expect(await getUserManager().deleteUser('u6')).toBe(true);
        expect(fs.existsSync(path.join(root, 'u6'))).toBe(false);
        expect((await pool.query('SELECT 1 FROM conversation_sessions WHERE id = $1', [gone.sessionId])).rowCount).toBe(0);
        expect(filesIn(sessionDir('u6b', stay.sessionId))).toHaveLength(1);
    });

    it('⑦ 복제: 같은 소유자는 메타를 복사하고 파일을 잇는다(원본을 지워도 남는다) — 관리자·익명 복제는 이미지를 싣지 않는다', async () => {
        const src = await userMessageWithImages('u7', [PNG_DATA_URL, JPEG_BYTES.toString('base64')]);
        await addMessage(src.sessionId, 'assistant', '답', {});

        const mine = await cloneSession(src.sessionId, { userId: 'u7' });
        const cloned = await getMessages(mine!.id);
        expect(cloned).toHaveLength(2);
        expect(cloned[0].images).toHaveLength(2);
        expect(filesIn(sessionDir('u7', mine!.id))).toEqual(filesIn(sessionDir('u7', src.sessionId)));

        await pool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ('adm7', 'adm7', 'x', 'admin') ON CONFLICT (id) DO NOTHING`);
        const byAdmin = await cloneSession(src.sessionId, { userId: 'adm7' });
        expect((await getMessages(byAdmin!.id))[0].images).toBeUndefined();
        expect(fs.existsSync(path.join(root, 'adm7'))).toBe(false);
        const byAnon = await cloneSession(src.sessionId, { anonSessionId: 'anon-bbbb' });
        expect((await getMessages(byAnon!.id))[0].images).toBeUndefined();

        // 원본 대화를 지워도 복제본의 파일은 그대로 내려간다(하드 링크·복사)
        await deleteSession(src.sessionId);
        const url = cloned[0].images![0];
        const res = await request(app).get(url).set('x-test-user', asUser('u7'));
        expect(res.status).toBe(200);
    });

    it('⑧ 고아 스윕: 세션이 없는·소유자가 다른 디렉토리와 어느 행도 가리키지 않는 파일만 지운다 — 유예 안의 것은 남긴다', async () => {
        const live = await userMessageWithImages('u8', [PNG_DATA_URL]);
        const liveFile = filesIn(sessionDir('u8', live.sessionId))[0];
        const stray = path.join(sessionDir('u8', live.sessionId), `${'a'.repeat(32)}.png`);
        fs.writeFileSync(stray, 'x');
        const orphanDir = sessionDir('u8', randomUUID());
        fs.mkdirSync(orphanDir, { recursive: true });
        fs.writeFileSync(path.join(orphanDir, `${'b'.repeat(32)}.png`), 'x');
        const wrongOwner = sessionDir('someone-else', live.sessionId);
        fs.mkdirSync(wrongOwner, { recursive: true });

        // 유예 안 — 아무것도 지우지 않는다
        expect(await sweepOrphanMessageImages(Date.now())).toEqual({ removedDirs: 0, removedFiles: 0 });
        expect(fs.existsSync(stray)).toBe(true);

        const later = Date.now() + CHAT_MESSAGE_IMAGES.ORPHAN_GRACE_MS + 60_000;
        expect(await sweepOrphanMessageImages(later)).toEqual({ removedDirs: 2, removedFiles: 1 });
        expect(fs.existsSync(orphanDir)).toBe(false);
        expect(fs.existsSync(wrongOwner)).toBe(false);
        expect(fs.existsSync(path.join(root, 'someone-else'))).toBe(false); // 빈 소유자 디렉토리
        expect(filesIn(sessionDir('u8', live.sessionId))).toEqual([liveFile]);
    });

    it('⑫ 우회 삭제 뒤 고아 스윕: 사용자·세션·메시지 행을 SQL 로 직접 지우면 남은 파일만 지우고, 살아 있는 행이 가리키는 파일은 모두 남는다', async () => {
        const kept = await userMessageWithImages('u12', [PNG_DATA_URL, JPEG_BYTES.toString('base64')]);
        const droppedMsg = await addMessage(kept.sessionId, 'user', '', {});
        await persistUserMessageImages({ sessionId: kept.sessionId, messageId: droppedMsg!.id, images: [PNG_DATA_URL] });
        const droppedFile = (await rowImages(droppedMsg!.id))[0].file;
        const sessionGone = await userMessageWithImages('u12b', [PNG_DATA_URL]); // 소유자별 세션 상한(3)에 걸리지 않게 다른 사용자
        const userGone = await userMessageWithImages('u12gone', [PNG_DATA_URL]);
        // 같은 소유자의 복제 — 파일이 하드 링크로 이어진 사본도 살아 있는 행이 가리킨다
        const clone = await cloneSession(kept.sessionId, { userId: 'u12' });
        expect(clone).not.toBeNull();

        // deleteUser·deleteSession 을 거치지 않는 삭제(CASCADE 로 세션·메시지 행도 지워진다)
        await pool.query('DELETE FROM conversation_messages WHERE id = $1', [Number(droppedMsg!.id)]);
        await pool.query('DELETE FROM conversation_sessions WHERE id = $1', [sessionGone.sessionId]);
        await pool.query('DELETE FROM users WHERE id = $1', ['u12gone']);
        expect((await pool.query('SELECT 1 FROM conversation_sessions WHERE id = $1', [userGone.sessionId])).rowCount).toBe(0);

        // 유예 안 — 아무것도 지우지 않는다
        expect(await sweepOrphanMessageImages(Date.now())).toEqual({ removedDirs: 0, removedFiles: 0 });
        const later = Date.now() + CHAT_MESSAGE_IMAGES.ORPHAN_GRACE_MS + 60_000;
        expect(await sweepOrphanMessageImages(later, { batchSize: 1 })).toEqual({ removedDirs: 2, removedFiles: 1 });

        expect(fs.existsSync(path.join(sessionDir('u12', kept.sessionId), droppedFile))).toBe(false);
        expect(fs.existsSync(sessionDir('u12b', sessionGone.sessionId))).toBe(false);
        expect(fs.existsSync(path.join(root, 'u12gone'))).toBe(false); // 세션 디렉토리를 지운 뒤 빈 소유자 디렉토리도(유예가 지난 시각 기준)

        // 판정: 남은 세션의 모든 행이 가리키는 위치(<세션 소유자>/<세션>/<file>)에 파일이 있고, 라우트로 받을 수 있다
        const live = await pool.query<{ id: number; session_id: string; images: Array<{ file: string }>; user_id: string }>(
            `SELECT m.id, m.session_id, m.images, s.user_id FROM conversation_messages m JOIN conversation_sessions s ON s.id = m.session_id
              WHERE m.session_id = ANY($1::text[]) AND m.images IS NOT NULL ORDER BY m.id`,
            [[kept.sessionId, clone!.id]],
        );
        // 원본 1행(지운 메시지 제외) + 복제 2행(지우기 전에 복제해 지운 메시지의 사본도 살아 있다)
        expect(live.rows.map((r) => r.session_id).sort()).toEqual([kept.sessionId, clone!.id, clone!.id].sort());
        for (const row of live.rows) {
            for (const [i, img] of row.images.entries()) {
                expect(fs.existsSync(path.join(sessionDir(row.user_id, row.session_id), img.file))).toBe(true);
                const res = await request(app).get(`${CHAT_SESSIONS_API_BASE}/${row.session_id}/messages/${row.id}/images/${i}`).set('x-test-user', asUser('u12'));
                expect(res.status).toBe(200);
            }
        }
    });

    it('⑬ 이력 이미지 읽기: 그 세션 메시지의 저장 파일만 data URL 로 — 다른 세션 메시지·없는 자리·지워진 파일·바뀐 바이트는 빠진다', async () => {
        const a = await userMessageWithImages('u13', [PNG_DATA_URL, JPEG_BYTES.toString('base64')]);
        const b = await userMessageWithImages('u13', [PNG_DATA_URL]);
        const tampered = await addMessage(a.sessionId, 'user', '', {});
        await persistUserMessageImages({ sessionId: a.sessionId, messageId: tampered!.id, images: [PNG_DATA_URL] });
        const gone = await addMessage(a.sessionId, 'user', '', {});
        await persistUserMessageImages({ sessionId: a.sessionId, messageId: gone!.id, images: [PNG_DATA_URL] });
        const dir = sessionDir('u13', a.sessionId);
        fs.writeFileSync(path.join(dir, (await rowImages(tampered!.id))[0].file), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        fs.rmSync(path.join(dir, (await rowImages(gone!.id))[0].file));

        const mid = Number(a.messageId);
        const loaded = await loadStoredMessageImages(a.sessionId, [
            { messageId: mid, index: 0 }, { messageId: mid, index: 1 }, { messageId: mid, index: 2 },
            { messageId: Number(b.messageId), index: 0 }, // 다른 세션의 메시지
            { messageId: Number(tampered!.id), index: 0 }, { messageId: Number(gone!.id), index: 0 },
        ]);
        expect([...loaded.keys()].sort()).toEqual([`${mid}:0`, `${mid}:1`]);
        expect(loaded.get(`${mid}:0`)).toBe(`data:image/png;base64,${Buffer.from(PNG_B64, 'base64').toString('base64')}`);
        expect(loaded.get(`${mid}:1`)).toBe(`data:image/jpeg;base64,${JPEG_BYTES.toString('base64')}`);

        // 같은 소유자의 복제 — 파일 이름이 원본과 같아도 복제 세션의 메시지 id 로 원본 세션을 물으면 빠진다(메시지가 그 세션 것이 아니다)
        const clone = await cloneSession(a.sessionId, { userId: 'u13' });
        const cloneMid = Number((await pool.query('SELECT id FROM conversation_messages WHERE session_id = $1 ORDER BY id LIMIT 1', [clone!.id])).rows[0].id);
        expect((await loadStoredMessageImages(a.sessionId, [{ messageId: cloneMid, index: 0 }])).size).toBe(0);
        expect([...(await loadStoredMessageImages(clone!.id, [{ messageId: cloneMid, index: 0 }])).keys()]).toEqual([`${cloneMid}:0`]);

        // 익명 세션(소유자 없음)은 저장 디렉토리가 없다 — 빈 결과
        const anon = await createSession(undefined, '익명', undefined, 'anon-13');
        expect((await loadStoredMessageImages(anon.id, [{ messageId: mid, index: 0 }])).size).toBe(0);
        expect((await loadStoredMessageImages(a.sessionId, [])).size).toBe(0);
    });

    it('⑨ 데이터 내보내기: 메시지 이미지는 url·형식·크기·sha256 만 — 원본·내부 파일명은 싣지 않는다', async () => {
        const { sessionId, messageId } = await userMessageWithImages('u9', [PNG_DATA_URL]);
        const refs = await rowImages(messageId);
        const res = await request(app).get('/api/users/me/export').set('x-test-user', asUser('u9'));
        expect(res.status).toBe(200);
        expect(res.body._meta.failedCategories).toEqual([]); // 조회 실패로 빈 배열이 된 카테고리가 없어야 아래 비교가 뜻이 있다
        const body = JSON.stringify(res.body);
        const session = res.body.conversationSessions.find((s: { id: string }) => s.id === sessionId);
        expect(session.messages[0].images).toEqual([{
            url: `/api/chat/sessions/${sessionId}/messages/${messageId}/images/0`, mime: 'image/png', sizeBytes: refs[0].sizeBytes, sha256: refs[0].sha256,
        }]);
        expect(body).not.toContain(refs[0].file);
        expect(body).not.toContain(PNG_B64.slice(0, 24));
        expect(res.body._meta.note).toContain('url');
    });

    it('⑩ 소유자별 세션 상한을 넘겨 축출된 대화의 이미지 디렉토리도 지운다', async () => {
        const first = await userMessageWithImages('u10', [PNG_DATA_URL]);
        await pool.query(`UPDATE conversation_sessions SET updated_at = NOW() - INTERVAL '1 day' WHERE id = $1`, [first.sessionId]);
        for (let i = 0; i < 3; i += 1) await createSession('u10', `대화 ${i}`);
        expect((await pool.query('SELECT 1 FROM conversation_sessions WHERE id = $1', [first.sessionId])).rowCount).toBe(0);
        expect(fs.existsSync(sessionDir('u10', first.sessionId))).toBe(false);
    });
});
