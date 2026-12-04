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

const STORED_IMAGE_URL_RE = /^\/api\/chat\/sessions\/[^/?#]+\/messages\/\d+\/images\/\d+$/;

/** 이 서버가 돌려준 저장 이미지 경로인가 — 클라이언트가 다시 연 대화의 이미지를 요청에 되돌려 보낸 경우 */
export function isStoredMessageImageUrl(value: unknown): boolean {
    return typeof value === 'string' && STORED_IMAGE_URL_RE.test(value);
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

/** 데이터 내보내기용 — 원본 바이트 대신 같은 출처 경로와 메타(내부 파일명은 싣지 않는다) */
export function exportMessageImageRefs(sessionId: string, messageId: string | number, raw: unknown): Array<{ url: string; mime: string; sizeBytes: number; sha256: string }> {
    return parseMessageImageRefs(raw).flatMap((ref, i) => (ref
        ? [{ url: messageImageUrl(sessionId, messageId, i), mime: ref.mime, sizeBytes: ref.sizeBytes, sha256: ref.sha256 }]
        : []));
}
