/**
 * 메시지 이미지 고아 스윕(sweepOrphanMessageImages) — 계정 삭제(deleteUser)·대화 삭제 함수를 거치지 않은 삭제 뒤의 뒤처리.
 * 메모리 표(세션·메시지 행)를 흉내 내는 가짜 풀 + 실제 임시 디렉토리로 돌린다(DB 없이 단위 시험에서 돈다 — 실제 Postgres 판은
 * message-images.db.test.ts ⑫).
 *
 *  - 사용자 행 직접 삭제(CASCADE 로 세션·메시지도 없음) → 그 사용자의 세션 디렉토리와 빈 소유자 디렉토리를 지운다
 *  - 세션 행 직접 삭제 → 그 세션 디렉토리를 지운다 / 메시지 행 직접 삭제 → 그 행만 가리키던 파일을 지운다
 *  - 살아 있는 행이 가리키는 파일(복제로 이어진 사본·관리자가 보낸 메시지 포함)은 묶음 경계와 무관하게 남는다
 *  - 유예 안의 파일·디렉토리는 남긴다 · 중단 신호(서버 종료)가 오면 다음 삭제 전에 멈춘다
 */
const mockQuery = jest.fn();
jest.mock('../models/unified-database', () => ({ getPool: () => ({ query: mockQuery }) }));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { sweepOrphanMessageImages } from '../message-images';
import { CHAT_MESSAGE_IMAGES } from '../../config/runtime-limits';

interface SessionRow { id: string; user_id: string | null }
interface MessageRow { id: number; session_id: string; images: unknown }

let root: string;
let sessions: SessionRow[];
let messages: MessageRow[];
const prevDir = process.env.CHAT_MESSAGE_IMAGES_DIR;

/** 스윕이 묻는 두 질의만 메모리 표로 답한다 — 그 밖의 질의는 실패(스윕이 다른 것을 묻기 시작하면 바로 드러난다) */
function routeQuery(sql: string, params: unknown[]): { rows: unknown[] } {
    const ids = params[0] as string[];
    if (/FROM conversation_sessions WHERE id = ANY/.test(sql)) return { rows: sessions.filter((s) => ids.includes(s.id)) };
    if (/FROM conversation_messages WHERE session_id = ANY\(\$1::text\[\]\) AND images IS NOT NULL/.test(sql)) {
        return { rows: messages.filter((m) => ids.includes(m.session_id) && m.images !== null) };
    }
    throw new Error(`예상하지 않은 질의: ${sql}`);
}

const file = (c: string, ext = 'png') => `${c.repeat(32)}.${ext}`;
const ref = (name: string) => ({ file: name, mime: 'image/png', sizeBytes: 1, sha256: '' });
const dirOf = (owner: string, sid: string) => path.join(root, owner, sid);
/** 세션 디렉토리에 파일을 쓰고 오래된 것으로 만든다(유예 밖) */
function put(owner: string, sid: string, names: string[], ageMs = CHAT_MESSAGE_IMAGES.ORPHAN_GRACE_MS * 3): void {
    const dir = dirOf(owner, sid);
    fs.mkdirSync(dir, { recursive: true });
    const t = new Date(Date.now() - ageMs);
    for (const n of names) { fs.writeFileSync(path.join(dir, n), 'x'); fs.utimesSync(path.join(dir, n), t, t); }
    fs.utimesSync(dir, t, t);
    fs.utimesSync(path.join(root, owner), t, t);
}
const exists = (owner: string, sid?: string, name?: string) => fs.existsSync(path.join(root, owner, ...(sid ? [sid] : []), ...(name ? [name] : [])));
const sessionQueries = () => mockQuery.mock.calls.filter(([sql]) => /FROM conversation_sessions/.test(sql as string)).length;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-msgimg-sweep-'));
    process.env.CHAT_MESSAGE_IMAGES_DIR = root;
    sessions = [];
    messages = [];
    mockQuery.mockReset();
    mockQuery.mockImplementation(async (sql: string, params: unknown[]) => routeQuery(sql, params));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
afterAll(() => { if (prevDir === undefined) delete process.env.CHAT_MESSAGE_IMAGES_DIR; else process.env.CHAT_MESSAGE_IMAGES_DIR = prevDir; });

describe('sweepOrphanMessageImages — 우회 삭제 뒤의 고아', () => {
    it('사용자·세션·메시지 행을 직접 지운 뒤 남은 것만 지우고, 살아 있는 행이 가리키는 파일은 묶음 경계와 무관하게 남긴다', async () => {
        const [A, B, C, D, E] = ['a', 'b', 'c', 'd', 'e'].map((c) => file(c));
        // 살아 있는 세션 s1(u1): 메시지 m1 이 A, m2 가 B 를 가리켰는데 m2 행을 직접 지웠다 → B 만 고아
        sessions.push({ id: 's1', user_id: 'u1' });
        messages.push({ id: 1, session_id: 's1', images: [ref(A)] }, { id: 3, session_id: 's1', images: null });
        put('u1', 's1', [A, B]);
        // 세션 행을 직접 지운 s2(u1) — 메시지도 CASCADE 로 없다
        put('u1', 's2', [C]);
        // 사용자 행을 직접 지운 u2 — 세션 s3·s4 도 CASCADE 로 없다
        put('u2', 's3', [D]);
        put('u2', 's4', [E]);
        // 같은 소유자의 복제: s5 → s6 (같은 이름의 파일, 두 세션 행 모두 가리킨다) + 관리자가 u3 의 세션 s6 에 보낸 메시지
        sessions.push({ id: 's5', user_id: 'u3' }, { id: 's6', user_id: 'u3' });
        messages.push(
            { id: 5, session_id: 's5', images: [ref(A), ref(B)] },
            { id: 6, session_id: 's6', images: [ref(A), ref(B)] },
            { id: 7, session_id: 's6', images: [null, ref(C)] }, // 자리가 비어 있어도 남은 장은 가리킨다
        );
        put('u3', 's5', [A, B]);
        put('u3', 's6', [A, B, C]);

        const result = await sweepOrphanMessageImages(Date.now(), { batchSize: 2 });

        expect(result).toEqual({ removedDirs: 3, removedFiles: 1 });
        expect(exists('u1', 's1', A)).toBe(true);
        expect(exists('u1', 's1', B)).toBe(false);
        expect(exists('u1', 's2')).toBe(false);
        expect(exists('u2', 's3')).toBe(false);
        expect(exists('u2', 's4')).toBe(false);
        for (const name of [A, B]) expect(exists('u3', 's5', name)).toBe(true);
        for (const name of [A, B, C]) expect(exists('u3', 's6', name)).toBe(true);
        // 디렉토리 6개를 2개씩 — 세션 질의 3번
        expect(sessionQueries()).toBe(3);

        // 빈 소유자 디렉토리는 방금 손댔으므로(세션 디렉토리를 지워 mtime 이 바뀜) 이번엔 남고, 유예가 지난 다음 회차에 지운다
        expect(exists('u2')).toBe(true);
        expect(await sweepOrphanMessageImages(Date.now() + CHAT_MESSAGE_IMAGES.ORPHAN_GRACE_MS + 60_000)).toEqual({ removedDirs: 0, removedFiles: 0 });
        expect(exists('u2')).toBe(false);
        expect(exists('u1', 's1', A)).toBe(true);
        for (const name of [A, B, C]) expect(exists('u3', 's6', name)).toBe(true);
    });

    it('유예 안의 파일·디렉토리는 남긴다(행 갱신 전의 새 파일·커밋 전의 복제 디렉토리)', async () => {
        const [A, B] = ['a', 'b'].map((c) => file(c));
        sessions.push({ id: 's1', user_id: 'u1' });
        put('u1', 's1', [A], 1_000);
        put('u1', 'sNew', [B], 1_000); // 세션 행이 아직 안 보이는(커밋 전) 복제 디렉토리
        expect(await sweepOrphanMessageImages(Date.now())).toEqual({ removedDirs: 0, removedFiles: 0 });
        expect(exists('u1', 's1', A)).toBe(true);
        expect(exists('u1', 'sNew', B)).toBe(true);
    });

    it('DB 질의가 실패하면 아무것도 지우지 않고 던진다(스케줄러가 로그를 남기고 다음 주기에 다시)', async () => {
        put('u2', 's3', [file('d')]);
        mockQuery.mockRejectedValue(new Error('db down'));
        await expect(sweepOrphanMessageImages(Date.now())).rejects.toThrow('db down');
        expect(exists('u2', 's3', file('d'))).toBe(true);
    });
});

describe('sweepOrphanMessageImages — 서버 종료(중단 신호)', () => {
    it('이미 중단됐으면 DB 를 묻지도 지우지도 않는다', async () => {
        put('u2', 's3', [file('d')]);
        const controller = new AbortController();
        controller.abort();
        expect(await sweepOrphanMessageImages(Date.now(), { signal: controller.signal })).toEqual({ removedDirs: 0, removedFiles: 0 });
        expect(mockQuery).not.toHaveBeenCalled();
        expect(exists('u2', 's3', file('d'))).toBe(true);
    });

    it('돌던 중에 중단되면 다음 삭제 전에 멈추고, 남은 묶음·빈 소유자 디렉토리 정리도 하지 않는다', async () => {
        for (const sid of ['s1', 's2', 's3', 's4']) put('u2', sid, [file('d')]);
        const controller = new AbortController();
        // 첫 묶음의 질의에 답하는 사이 종료가 시작된다
        mockQuery.mockImplementation(async (sql: string, params: unknown[]) => { controller.abort(); return routeQuery(sql, params); });
        expect(await sweepOrphanMessageImages(Date.now(), { signal: controller.signal, batchSize: 2 })).toEqual({ removedDirs: 0, removedFiles: 0 });
        expect(sessionQueries()).toBe(1);
        for (const sid of ['s1', 's2', 's3', 's4']) expect(exists('u2', sid, file('d'))).toBe(true);
    });
});
