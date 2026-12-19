/**
 * 사용자 메시지 첨부 이미지 저장(225, 2026-12-05) — 메시지 행(`conversation_messages.images`)과 파일(data/message-image-files)을 묶는다.
 *
 * - 저장: 로그인 사용자의 세션에, 기록 저장이 켜진 사용자 메시지만. 행에는 메타만 두고 원본은 파일로(행에 base64 금지).
 *   장수·크기 상한은 첨부 상한(FILE_ATTACH_LIMITS)을 쓰고, 래스터(png·jpeg·webp·gif)만 저장한다.
 * - 조회 응답: 같은 출처 경로(`messageImageUrl`) — routes/chat-message-images 가 세션 접근 검사(소유자·관리자) 뒤 내려준다.
 * - 정리: 대화 삭제·전체 삭제·보존 정리·소유자별 상한 축출(data/conversation-sessions)과 계정 삭제(data/user-manager)가 디렉토리를
 *   바로 지우고, 그 밖의 경로(CASCADE·실패한 정리)는 고아 스윕(`sweepOrphanMessageImages`)이 뒤처리한다.
 * - 이력으로 다시 싣기: 다시 연 대화에서 이어 물으면 요청 history 의 같은 출처 경로를 요청 세션의 것만 이 파일에서 읽어 data URL 로
 *   바꾼다(`loadStoredMessageImages` ← chat/history-stored-images, 이미지 총량 상한 안에서). 현재 턴 images 로 온 경로는 버린다.
 * - 위임 작업 입력으로 되살리기: 첨부 없는 턴의 delegate_agent_task 가 같은 대화에서 이미지가 저장된 가장 최근 사용자 메시지의 장을
 *   작업 입력으로 넘긴다(`loadLatestUserMessageImages` ← services/chat-service/delegate-attachments — 세션 id·소유자 둘 다 확인).
 *
 * @module data/message-images
 */
import * as fs from 'node:fs';
import { getPool } from './models/unified-database';
import { CHAT_MESSAGE_IMAGES, FILE_ATTACH_LIMITS } from '../config/runtime-limits';
import { createLogger } from '../utils/logger';
import { sniffRasterImageMime } from '../utils/image-mime';
import { decideSessionImageDirSweep, type MessageImageRef, parseMessageImageRefs } from './message-image-refs';
import {
    decodeStorableImage,
    linkSessionImageFiles,
    listImageFilesOlderThan,
    listSessionImageDirs,
    maxStoredImageBytes,
    removeEmptyOwnerDirs,
    removeSessionImageDir,
    removeSessionImageFiles,
    removeUserImageDir,
    resolveSessionImageFile,
    sessionImageDir,
    writeSessionImageFiles,
    type DecodedImage,
} from './message-image-files';

const logger = createLogger('MessageImages');
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * 사용자 메시지의 이미지를 파일로 쓰고 행에 메타를 남긴다 — 저장한 장수를 돌려준다.
 * 파일은 **세션 소유자**의 디렉토리에 둔다(관리자가 남의 대화에 보낸 메시지도 그 대화 소유자의 것 — 계정 삭제 때 함께 지워진다).
 * 저장할 것이 없으면(익명 세션·저장 형식 아님) 0. 행 갱신이 실패하거나 행이 이미 이미지를 가졌으면 쓴 파일을 지운다.
 * 실패는 던진다 — 채팅 흐름을 막지 않도록 호출자(chat/request-persistence)가 잡는다.
 */
export async function persistUserMessageImages(input: {
    sessionId: string;
    messageId: string;
    images: readonly string[] | undefined;
}): Promise<number> {
    const { sessionId, messageId, images } = input;
    if (!images || images.length === 0) return 0;
    const pool = getPool();
    const owner = (await pool.query<{ user_id: string | null }>('SELECT user_id FROM conversation_sessions WHERE id = $1', [sessionId])).rows[0]?.user_id;
    const dir = sessionImageDir(owner, sessionId);
    if (!dir) return 0;
    const decoded = images.slice(0, FILE_ATTACH_LIMITS.MAX_IMAGES)
        .map((img) => (typeof img === 'string' ? decodeStorableImage(img) : null))
        .filter((d): d is DecodedImage => d !== null);
    if (decoded.length === 0) return 0;
    const refs = await writeSessionImageFiles(dir, decoded);
    try {
        const r = await pool.query(
            'UPDATE conversation_messages SET images = $1::jsonb WHERE id = $2 AND session_id = $3 AND images IS NULL',
            [JSON.stringify(refs), Number(messageId), sessionId],
        );
        if ((r.rowCount ?? 0) === 0) {
            await removeSessionImageFiles(dir, refs.map((x) => x.file));
            return 0;
        }
    } catch (err) {
        await removeSessionImageFiles(dir, refs.map((x) => x.file));
        throw err;
    }
    return refs.length;
}

/** 내려줄 한 장의 메타 — 메시지가 그 세션의 것이 아니거나 그 자리에 저장된 장이 없으면 null */
export async function getMessageImageRef(sessionId: string, messageId: number, index: number): Promise<MessageImageRef | null> {
    const r = await getPool().query<{ images: unknown }>(
        'SELECT images FROM conversation_messages WHERE id = $1 AND session_id = $2',
        [messageId, sessionId],
    );
    if (!r.rows[0]) return null;
    return parseMessageImageRefs(r.rows[0].images)[index] ?? null;
}

/**
 * 한 세션의 저장 이미지 여러 장을 data URL 로 읽는다 — 다시 연 대화의 이력 이미지를 모델에 다시 싣는 쪽(chat/history-stored-images)이 쓴다.
 * 세션 접근 검사는 호출자 몫이다(요청 세션 — chat/request-persistence ensureSession 을 지난 것만 넘긴다).
 * 메시지가 그 세션 것이 아니거나 자리에 저장된 장이 없거나 파일이 없거나 디렉토리 밖이면 그 장은 빠진다. 읽은 바이트는 저장 때와 같은
 * 기준(크기 상한·바이트로 확인한 래스터 형식)으로 다시 확인한다. 결과 키는 `${messageId}:${index}`. 던진다(DB 실패 등 — 호출자가 잡는다).
 */
export async function loadStoredMessageImages(sessionId: string, addresses: ReadonlyArray<{ messageId: number; index: number }>): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (addresses.length === 0) return out;
    const pool = getPool();
    const owner = (await pool.query<{ user_id: string | null }>('SELECT user_id FROM conversation_sessions WHERE id = $1', [sessionId])).rows[0]?.user_id;
    if (!sessionImageDir(owner, sessionId)) return out;
    const messageIds = [...new Set(addresses.map((a) => a.messageId))];
    const rows = (await pool.query<{ id: number; images: unknown }>(
        'SELECT id, images FROM conversation_messages WHERE session_id = $1 AND id = ANY($2::int[]) AND images IS NOT NULL',
        [sessionId, messageIds],
    )).rows;
    const refsByMessage = new Map(rows.map((r) => [Number(r.id), parseMessageImageRefs(r.images)]));
    const max = maxStoredImageBytes();
    await Promise.all(addresses.map(async ({ messageId, index }) => {
        const ref = refsByMessage.get(messageId)?.[index];
        const file = ref ? resolveSessionImageFile(owner, sessionId, ref.file) : null;
        if (!file) return;
        try {
            const bytes = await fs.promises.readFile(file);
            const mime = bytes.length > 0 && bytes.length <= max ? sniffRasterImageMime(bytes) : null;
            if (mime && CHAT_MESSAGE_IMAGES.STORABLE_TYPES[mime]) out.set(`${messageId}:${index}`, `data:${mime};base64,${bytes.toString('base64')}`);
        } catch (err) {
            logger.warn(`저장 이미지를 읽지 못함 — 그 장은 빼고 진행 (session=${sessionId} message=${messageId}): ${errText(err)}`);
        }
    }));
    return out;
}

/** 저장 이미지가 있는 가장 최근 사용자 메시지와 그 장들 — loadLatestUserMessageImages 의 결과 */
export interface LatestUserMessageImages {
    messageId: number;
    createdAt: Date | null;
    /** 그 메시지 본문(사용자가 친 글) */
    content: string;
    /** 읽은 장(data URL) — 붙인 순서 */
    images: string[];
    /** 행에 저장돼 있던 장 수(첨부 상한 안) — images 보다 많으면 그만큼 읽지 못했다 */
    storedCount: number;
}

/**
 * 채팅 위임이 이전 턴 첨부를 작업 입력으로 되살릴 때(services/chat-service/delegate-attachments) — **세션 id 와 소유자를 함께**
 * 확인한 세션에서, 저장 이미지가 있는 가장 최근 사용자 메시지 한 건의 장을 읽는다. 세션이 ownerUserId 의 것이 아니면(다른 사용자·
 * 관리자가 연 남의 대화·익명 세션) 아무것도 읽지 않는다. 장수는 첨부 상한(FILE_ATTACH_LIMITS.MAX_IMAGES) 안, 읽기 기준은
 * loadStoredMessageImages 와 같다. 그런 메시지가 없으면 null. 던진다(DB 실패 — 호출자가 잡는다).
 */
export async function loadLatestUserMessageImages(sessionId: string, ownerUserId: string): Promise<LatestUserMessageImages | null> {
    if (!sessionId || !ownerUserId) return null;
    const row = (await getPool().query<{ id: number; images: unknown; content: string | null; created_at: Date | null }>(
        `SELECT m.id, m.images, m.content, m.created_at
           FROM conversation_messages m
           JOIN conversation_sessions s ON s.id = m.session_id
          WHERE m.session_id = $1 AND s.user_id = $2 AND m.role = 'user'
            AND jsonb_typeof(m.images) = 'array' AND jsonb_array_length(m.images) > 0
          ORDER BY m.id DESC
          LIMIT 1`,
        [sessionId, ownerUserId],
    )).rows[0];
    if (!row) return null;
    const messageId = Number(row.id);
    const addresses = parseMessageImageRefs(row.images).slice(0, FILE_ATTACH_LIMITS.MAX_IMAGES)
        .flatMap((ref, index) => (ref ? [{ messageId, index }] : []));
    if (addresses.length === 0) return null;
    const loaded = await loadStoredMessageImages(sessionId, addresses);
    const images = addresses.flatMap(({ index }) => {
        const dataUrl = loaded.get(`${messageId}:${index}`);
        return dataUrl ? [dataUrl] : [];
    });
    return { messageId, createdAt: row.created_at, content: row.content ?? '', images, storedCount: addresses.length };
}

/** 지운 세션들의 이미지 디렉토리를 지운다 — 던지지 않는다(실패는 로그, 고아 스윕이 뒤처리) */
export async function removeSessionImages(rows: ReadonlyArray<{ id: string; user_id: string | null }>): Promise<void> {
    for (const row of rows) {
        if (!row.user_id) continue;
        try {
            await removeSessionImageDir(row.user_id, row.id);
        } catch (err) {
            logger.warn(`세션 이미지 디렉토리를 지우지 못함 — 고아 스윕이 뒤처리 (session=${row.id}): ${errText(err)}`);
        }
    }
}

/** 계정 삭제 — 그 사용자 소유 세션의 이미지를 통째로 지운다. 던지지 않는다 */
export async function removeUserMessageImages(userId: string): Promise<void> {
    try {
        await removeUserImageDir(userId);
    } catch (err) {
        logger.warn(`삭제한 계정의 메시지 이미지를 지우지 못함 — 고아 스윕이 뒤처리 (userId=${userId}): ${errText(err)}`);
    }
}

/**
 * 복제(clone) — 복사한 메시지 행이 가리키는 파일을 새 세션 디렉토리로 잇는다. 던지지 않는다(이어지지 않은 장은 404).
 * 같은 소유자의 복제에서만 부른다(data/conversation-sessions cloneSession).
 */
export async function linkClonedMessageImages(ownerUserId: string, srcSessionId: string, dstSessionId: string, rawImages: readonly unknown[]): Promise<void> {
    const srcDir = sessionImageDir(ownerUserId, srcSessionId);
    const dstDir = sessionImageDir(ownerUserId, dstSessionId);
    const files = rawImages.flatMap((raw) => parseMessageImageRefs(raw).flatMap((ref) => (ref ? [ref.file] : [])));
    if (!srcDir || !dstDir || files.length === 0) return;
    const { missing, failed } = await linkSessionImageFiles(srcDir, dstDir, files);
    if (missing.length > 0 || failed.length > 0) {
        logger.warn(`복제한 세션의 이미지 일부를 잇지 못함 (src=${srcSessionId} → ${dstSessionId}): 원본 없음 ${missing.length} · 실패 ${failed.length}`);
    }
}

/**
 * 고아 스윕 — 세션이 없거나 소유자가 다른 세션 디렉토리, 어느 메시지도 가리키지 않는 파일을 지운다(판정은
 * `decideSessionImageDirSweep` — 살아 있는 행이 가리키는 파일은 지우지 않는다). 계정 삭제(deleteUser)·대화 삭제 함수를 거치지 않은
 * 삭제(사용자·세션 행 직접 삭제와 그 CASCADE, 메시지 행 삭제)가 남긴 파일을 뒤처리한다.
 * 유예(ORPHAN_GRACE_MS)보다 최근에 손댄 것은 건드리지 않는다(행 갱신 전의 새 파일·커밋 전의 복제 디렉토리).
 * signal 이 중단되면(서버 종료 — schedulers stopAllSchedulers) 다음 묶음·다음 삭제 전에 멈춘다.
 */
export async function sweepOrphanMessageImages(
    now = Date.now(),
    opts: { signal?: AbortSignal; batchSize?: number } = {},
): Promise<{ removedDirs: number; removedFiles: number }> {
    const cutoff = now - CHAT_MESSAGE_IMAGES.ORPHAN_GRACE_MS;
    const batchSize = Math.max(1, opts.batchSize ?? CHAT_MESSAGE_IMAGES.SWEEP_BATCH);
    const stopped = () => opts.signal?.aborted === true;
    const dirs = listSessionImageDirs();
    let removedDirs = 0;
    let removedFiles = 0;
    const pool = getPool();
    for (let i = 0; i < dirs.length && !stopped(); i += batchSize) {
        const batch = dirs.slice(i, i + batchSize);
        const ids = batch.map((d) => d.sessionId);
        const owners = new Map((await pool.query<{ id: string; user_id: string | null }>(
            'SELECT id, user_id FROM conversation_sessions WHERE id = ANY($1::text[])', [ids],
        )).rows.map((r) => [r.id, r.user_id]));
        const referenced = new Map<string, Set<string>>();
        for (const r of (await pool.query<{ session_id: string; images: unknown }>(
            'SELECT session_id, images FROM conversation_messages WHERE session_id = ANY($1::text[]) AND images IS NOT NULL', [ids],
        )).rows) {
            const set = referenced.get(r.session_id) ?? new Set<string>();
            for (const ref of parseMessageImageRefs(r.images)) if (ref) set.add(ref.file);
            referenced.set(r.session_id, set);
        }
        for (const d of batch) {
            if (stopped()) break;
            const sessionOwner = owners.get(d.sessionId);
            const decision = decideSessionImageDirSweep({
                dirOwnerUserId: d.ownerUserId,
                dirMtimeMs: d.mtimeMs,
                cutoffMs: cutoff,
                sessionOwner,
                referenced: referenced.get(d.sessionId) ?? new Set<string>(),
                // 소유자가 같은 디렉토리만 파일 단위로 본다(다른 판정은 파일 목록이 필요 없다)
                staleFiles: sessionOwner === d.ownerUserId ? listImageFilesOlderThan(d.dir, cutoff) : [],
            });
            if (decision.kind === 'remove-dir') {
                try { await removeSessionImageDir(d.ownerUserId, d.sessionId); removedDirs += 1; } catch (err) { logger.warn(`고아 세션 이미지 디렉토리 정리 실패(다음 주기 재시도): ${errText(err)}`); }
            } else if (decision.kind === 'remove-files') {
                await removeSessionImageFiles(d.dir, decision.files);
                removedFiles += decision.files.length;
            }
        }
    }
    if (stopped()) {
        logger.info(`메시지 이미지 고아 정리를 중단함(서버 종료) — 지금까지 세션 디렉토리 ${removedDirs} · 파일 ${removedFiles}`);
        return { removedDirs, removedFiles };
    }
    removeEmptyOwnerDirs(cutoff);
    if (removedDirs > 0 || removedFiles > 0) logger.info(`메시지 이미지 고아 정리: 세션 디렉토리 ${removedDirs} · 파일 ${removedFiles}`);
    return { removedDirs, removedFiles };
}
