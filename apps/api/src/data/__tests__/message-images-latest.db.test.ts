/**
 * 채팅 위임이 이전 턴 첨부를 되살릴 때 쓰는 loadLatestUserMessageImages — 실제 Postgres + 실제 파일 시스템.
 * TEST_DATABASE_URL 이 없으면 skip 한다(일회용 컨테이너 전용). 일회용 스키마에 users·conversation_sessions·conversation_messages 만 만들고
 * 끝나면 지운다. 이미지 루트는 임시 디렉토리(CHAT_MESSAGE_IMAGES_DIR).
 *
 *  ① 같은 대화에서 이미지가 저장된 가장 최근 사용자 메시지 한 건의 장 전부(붙인 순서)
 *  ② 세션 소유자가 아니면 읽지 않는다(다른 사용자 — 관리자가 연 남의 대화 포함)
 *  ③ 다른 세션의 메시지는 섞이지 않는다
 *  ④ 파일이 사라진 장은 빠지고 storedCount 로 남는다
 *  ⑤ 이미지가 저장된 사용자 메시지가 없거나 빈 배열이면 null
 */
jest.mock('../models/unified-database', () => ({ getPool: jest.fn() }));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Pool } from 'pg';
import { getPool } from '../models/unified-database';
import { loadLatestUserMessageImages, persistUserMessageImages } from '../message-images';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_msg_images_latest_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

/** 1×1 PNG */
const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
/** JPEG 머리(magic) */
const JPEG_DATA_URL = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]).toString('base64')}`;

describeOrSkip('loadLatestUserMessageImages — 일회용 스키마 + 임시 디렉토리', () => {
    let admin: Pool;
    let pool: Pool;
    let root: string;
    const prevDir = process.env.CHAT_MESSAGE_IMAGES_DIR;

    async function user(id: string): Promise<void> {
        await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x') ON CONFLICT (id) DO NOTHING`, [id]);
    }
    async function session(owner: string): Promise<string> {
        await user(owner);
        const id = `s-${randomUUID()}`;
        await pool.query('INSERT INTO conversation_sessions (id, user_id, title) VALUES ($1, $2, $3)', [id, owner, '대화']);
        return id;
    }
    async function message(sessionId: string, role: 'user' | 'assistant', content: string, images?: string[]): Promise<number> {
        const id = Number((await pool.query<{ id: number }>(
            'INSERT INTO conversation_messages (session_id, role, content) VALUES ($1, $2, $3) RETURNING id', [sessionId, role, content],
        )).rows[0].id);
        if (images) await persistUserMessageImages({ sessionId, messageId: String(id), images });
        return id;
    }

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        await admin.query(`CREATE TABLE ${SCHEMA}.users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL)`);
        await admin.query(`CREATE TABLE ${SCHEMA}.conversation_sessions (
            id TEXT PRIMARY KEY, user_id TEXT REFERENCES ${SCHEMA}.users(id) ON DELETE CASCADE, anon_session_id TEXT, title TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), metadata JSONB)`);
        await admin.query(`CREATE TABLE ${SCHEMA}.conversation_messages (
            id SERIAL PRIMARY KEY, session_id TEXT NOT NULL REFERENCES ${SCHEMA}.conversation_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')), content TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA}` });
        (getPool as jest.Mock).mockReturnValue(pool);
        await pool.query(fs.readFileSync(path.resolve(__dirname, '../../../../../db/migrations/225_conversation_message_images.sql'), 'utf8'));
    });

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-msg-images-latest-'));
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

    it('① 이미지가 저장된 가장 최근 사용자 메시지 한 건의 장 전부를 붙인 순서로 읽는다', async () => {
        const sid = await session('u1');
        await message(sid, 'user', '예전 사진', [JPEG_DATA_URL]);
        const target = await message(sid, 'user', '이 악보를  PPT로\n만들어 줘', [PNG_DATA_URL, JPEG_DATA_URL]);
        await message(sid, 'assistant', '만들었습니다');
        await message(sid, 'user', '다시 해 줘');

        const got = await loadLatestUserMessageImages(sid, 'u1');
        expect(got).not.toBeNull();
        expect(got!.messageId).toBe(target);
        expect(got!.content).toBe('이 악보를  PPT로\n만들어 줘');
        expect(got!.storedCount).toBe(2);
        expect(got!.images).toHaveLength(2);
        expect(got!.images[0]).toBe(PNG_DATA_URL);
        expect(got!.images[1].startsWith('data:image/jpeg;base64,')).toBe(true);
        expect(got!.createdAt).toBeInstanceOf(Date);
    });

    it('② 세션 소유자가 아니면 읽지 않는다 — 다른 사용자(관리자가 연 남의 대화 포함)', async () => {
        const sid = await session('u1');
        await message(sid, 'user', '내 악보', [PNG_DATA_URL]);
        await user('u2');
        expect(await loadLatestUserMessageImages(sid, 'u2')).toBeNull();
        expect(await loadLatestUserMessageImages(sid, '')).toBeNull();
        expect(await loadLatestUserMessageImages(sid, 'u1')).not.toBeNull();
    });

    it('② 익명 세션(소유자 없음)은 읽지 않는다', async () => {
        const sid = `s-${randomUUID()}`;
        await pool.query('INSERT INTO conversation_sessions (id, user_id, anon_session_id, title) VALUES ($1, NULL, $2, $3)', [sid, 'anon-1', '익명']);
        await pool.query(`INSERT INTO conversation_messages (session_id, role, content, images) VALUES ($1, 'user', 'x', $2::jsonb)`,
            [sid, JSON.stringify([{ file: `${'a'.repeat(32)}.png`, mime: 'image/png', sizeBytes: 1, sha256: 'x' }])]);
        expect(await loadLatestUserMessageImages(sid, 'anon-1')).toBeNull();
    });

    it('③ 다른 세션의 메시지는 섞이지 않는다 — 같은 사용자의 더 최근 대화가 있어도', async () => {
        const a = await session('u3');
        const b = await session('u3');
        const inA = await message(a, 'user', 'A 의 악보', [PNG_DATA_URL]);
        await message(b, 'user', 'B 의 사진', [JPEG_DATA_URL, JPEG_DATA_URL]);
        const got = await loadLatestUserMessageImages(a, 'u3');
        expect(got!.messageId).toBe(inA);
        expect(got!.images).toEqual([PNG_DATA_URL]);
    });

    it('④ 파일이 사라진 장은 빠지고 storedCount 로 남는다', async () => {
        const sid = await session('u4');
        const mid = await message(sid, 'user', '두 장', [PNG_DATA_URL, JPEG_DATA_URL]);
        const refs = (await pool.query<{ images: Array<{ file: string }> }>('SELECT images FROM conversation_messages WHERE id = $1', [mid])).rows[0].images;
        fs.rmSync(path.join(root, 'u4', sid, refs[0].file));
        const got = await loadLatestUserMessageImages(sid, 'u4');
        expect(got!.storedCount).toBe(2);
        expect(got!.images).toHaveLength(1);
        expect(got!.images[0].startsWith('data:image/jpeg;base64,')).toBe(true);
    });

    it('⑤ 이미지가 저장된 사용자 메시지가 없거나 빈 배열이면 null', async () => {
        const sid = await session('u5');
        await message(sid, 'user', '글만');
        expect(await loadLatestUserMessageImages(sid, 'u5')).toBeNull();
        await pool.query(`INSERT INTO conversation_messages (session_id, role, content, images) VALUES ($1, 'user', '빈 배열', '[]'::jsonb)`, [sid]);
        expect(await loadLatestUserMessageImages(sid, 'u5')).toBeNull();
    });
});
