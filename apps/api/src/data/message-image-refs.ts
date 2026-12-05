/**
 * 사용자 메시지 첨부 이미지(225)의 메타·같은 출처 경로 — 순수 함수만(DB·파일 시스템을 모른다).
 * 메시지 행 변환(data/conversation-types)·요청 유입 검사(chat/inbound-images·WS·REST 스키마)가 함께 쓴다.
 *
 * @module data/message-image-refs
 */

/** 메시지 행(images JSONB)에 남기는 한 장의 메타 — 원본 바이트는 파일에만 있다 */
export interface MessageImageRef {
    file: string;
    mime: string;
    sizeBytes: number;
    sha256: string;
}

/** 저장 파일명 — 무작위 hex + 허용 확장자(config CHAT_MESSAGE_IMAGES.STORABLE_TYPES 의 값) */
export const MESSAGE_IMAGE_FILE_PATTERN = /^[a-f0-9]{32}\.(png|jpg|webp|gif)$/;

/** 세션 API 마운트 경로 — routes/setup.ts 의 `app.use('/api/chat/sessions', …)` 와 같은 값 */
export const CHAT_SESSIONS_API_BASE = '/api/chat/sessions';

/** 저장한 n번째 이미지의 같은 출처 경로 — routes/chat-message-images 의 `/:sessionId/messages/:messageId/images/:index` */
export function messageImageUrl(sessionId: string, messageId: string | number, index: number): string {
    return `${CHAT_SESSIONS_API_BASE}/${encodeURIComponent(sessionId)}/messages/${messageId}/images/${index}`;
}

const STORED_IMAGE_URL_RE = /^\/api\/chat\/sessions\/([^/?#]+)\/messages\/(\d+)\/images\/(\d+)$/;

/** 이 서버가 돌려준 저장 이미지 경로인가 — 클라이언트가 다시 연 대화의 이미지를 요청에 되돌려 보낸 경우 */
export function isStoredMessageImageUrl(value: unknown): boolean {
    return typeof value === 'string' && STORED_IMAGE_URL_RE.test(value);
}

/** 저장 이미지 경로가 가리키는 자리 — 세션 id·메시지 id·몇 번째 장 */
export interface StoredMessageImageAddress {
    sessionId: string;
    messageId: number;
    index: number;
}

/** 저장 이미지 경로 → 자리. 경로가 아니거나 성분이 틀리면 null(세션 id 는 `messageImageUrl` 이 인코딩한 것을 되돌린다) */
export function parseStoredMessageImageUrl(value: unknown): StoredMessageImageAddress | null {
    if (typeof value !== 'string') return null;
    const m = STORED_IMAGE_URL_RE.exec(value);
    if (!m) return null;
    let sessionId: string;
    try { sessionId = decodeURIComponent(m[1]); } catch { return null; }
    const messageId = Number(m[2]);
    const index = Number(m[3]);
    return Number.isSafeInteger(messageId) && Number.isSafeInteger(index) ? { sessionId, messageId, index } : null;
}

/** 개수 상한 검사용 — 저장 이미지 경로는 세지 않는다(유입 단계에서 버린다, chat/inbound-images) */
export function countInlineImages(images: readonly unknown[] | undefined): number {
    return (images ?? []).filter((img) => !isStoredMessageImageUrl(img)).length;
}

/** 행의 images JSONB → 메타 목록(자리 그대로). 형식이 틀린 항목은 null */
export function parseMessageImageRefs(raw: unknown): Array<MessageImageRef | null> {
    if (!Array.isArray(raw)) return [];
    return raw.map((r) => {
        const o = r as Partial<MessageImageRef> | null;
        return o && typeof o.file === 'string' && MESSAGE_IMAGE_FILE_PATTERN.test(o.file) && typeof o.mime === 'string'
            ? { file: o.file, mime: o.mime, sizeBytes: Number(o.sizeBytes) || 0, sha256: typeof o.sha256 === 'string' ? o.sha256 : '' }
            : null;
    });
}

/** 조회 응답용 — 저장된 장마다 같은 출처 경로. 없으면 undefined(필드를 싣지 않는다) */
export function messageImageUrls(sessionId: string, messageId: string | number, raw: unknown): string[] | undefined {
    const urls = parseMessageImageRefs(raw).flatMap((ref, i) => (ref ? [messageImageUrl(sessionId, messageId, i)] : []));
    return urls.length > 0 ? urls : undefined;
}

/** 고아 스윕이 세션 디렉토리 하나에 내리는 판정 */
export type SessionImageDirSweepDecision =
    | { kind: 'keep' }
    | { kind: 'remove-dir' }
    | { kind: 'remove-files'; files: string[] };

/**
 * 고아 스윕의 판정 — 세션 디렉토리 `<dirOwnerUserId>/<세션>` 하나를 어떻게 할지(파일 시스템·DB 를 모른다, 순수 함수).
 *
 * 살아 있는 행이 가리키는 파일 = `<그 세션 행의 user_id>/<세션 id>/<행 images 의 file>` 이다(라우트·복제가 쓰는 위치).
 * 이 판정은 그 파일을 어떤 입력에서도 지우지 않는다:
 * - 세션 행의 소유자가 이 디렉토리의 소유자와 같으면 디렉토리는 남기고, 어느 행도 가리키지 않으며 유예보다 오래된 파일만 지운다.
 * - 세션 행이 없거나(삭제 — 메시지 행도 CASCADE 로 없다) 소유자가 다르면(소유자 없는 세션 포함) 이 디렉토리는 어느 행의 위치도
 *   아니다 — 디렉토리째 지우되, 디렉토리를 유예 안에 손댔으면(커밋 전의 복제·막 만든 디렉토리) 남긴다.
 */
export function decideSessionImageDirSweep(input: {
    /** 디렉토리 이름의 소유자 id */
    dirOwnerUserId: string;
    dirMtimeMs: number;
    cutoffMs: number;
    /** 세션 행의 user_id — 행이 없으면 undefined, 소유자 없는 세션이면 null */
    sessionOwner: string | null | undefined;
    /** 이 세션의 메시지 행들이 가리키는 파일 이름 */
    referenced: ReadonlySet<string>;
    /** 디렉토리 안 저장 파일 중 cutoff 보다 오래된 것의 이름 */
    staleFiles: readonly string[];
}): SessionImageDirSweepDecision {
    const { dirOwnerUserId, dirMtimeMs, cutoffMs, sessionOwner, referenced, staleFiles } = input;
    if (sessionOwner === undefined || sessionOwner !== dirOwnerUserId) {
        return dirMtimeMs < cutoffMs ? { kind: 'remove-dir' } : { kind: 'keep' };
    }
    const files = staleFiles.filter((f) => MESSAGE_IMAGE_FILE_PATTERN.test(f) && !referenced.has(f));
    return files.length > 0 ? { kind: 'remove-files', files } : { kind: 'keep' };
}

/** 데이터 내보내기용 — 원본 바이트 대신 같은 출처 경로와 메타(내부 파일명은 싣지 않는다) */
export function exportMessageImageRefs(sessionId: string, messageId: string | number, raw: unknown): Array<{ url: string; mime: string; sizeBytes: number; sha256: string }> {
    return parseMessageImageRefs(raw).flatMap((ref, i) => (ref
        ? [{ url: messageImageUrl(sessionId, messageId, i), mime: ref.mime, sizeBytes: ref.sizeBytes, sha256: ref.sha256 }]
        : []));
}
