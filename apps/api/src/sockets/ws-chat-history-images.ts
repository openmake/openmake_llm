/**
 * WS 채팅 history 이미지 검증 — 멀티턴 vision(2026-11-08). WS 는 Zod 검증을 거치지 않으므로
 * REST 스키마와 같은 상한(항목별 개수·원소 길이, 요청 전체 = 현재 턴 + history 이미지 수)을 여기서 적용한다.
 * 저장 이미지 경로(225 — 다시 연 대화의 이미지)는 유입 단계에서 버리므로(chat/inbound-images) 세지 않는다.
 *
 * @module sockets/ws-chat-history-images
 */
import { FILE_ATTACH_LIMITS } from '../config/runtime-limits';
import { isStoredMessageImageUrl } from '../data/message-image-refs';
import type { WsRequestErrorKey } from './ws-chat-locales';

type ImageLimits = Pick<typeof FILE_ATTACH_LIMITS, 'MAX_IMAGES' | 'MAX_IMAGE_DATAURL_CHARS'>;
/** 실패면 안내 종류와 자리표시자 값 — 문구는 호출부가 오류 안내 언어로 고른다(`requestErrorMessage`) */
export type HistoryImagesCheck = { ok: true } | { ok: false; error: WsRequestErrorKey; vars?: Record<string, number> };

export function validateHistoryImages(history: unknown, currentCount: number, limits: ImageLimits = FILE_ATTACH_LIMITS): HistoryImagesCheck {
    if (!Array.isArray(history)) return { ok: true };
    const tooMany: HistoryImagesCheck = { ok: false, error: 'tooManyImages', vars: { max: limits.MAX_IMAGES } };
    let total = currentCount;
    for (const item of history) {
        const images = (item as { images?: unknown } | null)?.images;
        if (images === undefined) continue;
        if (!Array.isArray(images)) return { ok: false, error: 'invalidImageFormat' };
        if (images.length > limits.MAX_IMAGES) return tooMany;
        for (const img of images) {
            if (typeof img !== 'string') return { ok: false, error: 'invalidImageFormat' };
            if (img.length > limits.MAX_IMAGE_DATAURL_CHARS) return { ok: false, error: 'imageTooLarge' };
        }
        total += images.filter((img) => !isStoredMessageImageUrl(img)).length;
        if (total > limits.MAX_IMAGES) return tooMany;
    }
    return { ok: true };
}
