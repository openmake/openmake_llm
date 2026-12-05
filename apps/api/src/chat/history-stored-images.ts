/**
 * 다시 연 대화의 이력 이미지를 모델에 다시 싣는다(225 후속, 2026-12-05).
 *
 * 웹(toWireHistory)·iOS 는 불러온 메시지의 이미지를 같은 출처 경로(`/api/chat/sessions/:sid/messages/:mid/images/:n`)로 history 에 싣는다.
 * 유입 처리(chat/inbound-images)는 history 의 그 경로를 그대로 두고, 세션 확보(접근 검사) 뒤 request-handler 가 여기를 부른다.
 *
 * - 경로의 세션이 요청 세션(ensureSession 을 지난 id — 소유자·관리자)과 같은 것만 저장 파일에서 읽어 data URL 로 바꾼다.
 *   다른 세션의 경로는 버린다(그 세션의 접근 검사를 거치지 않았다). 사용자 메시지(role=user)의 장만 읽는다 — 저장 이미지는 사용자 메시지에만 있다.
 * - 이미지 총량: 모델이 받을 상한(resolvePromptImageCap — `LLM_PROMPT_IMAGE_CAP`·프로필 `maxPromptImages`)과 요청 상한
 *   (`FILE_ATTACH_LIMITS.MAX_IMAGES`) 중 작은 값에서 현재 턴 이미지를 빼고, 최신 메시지부터(한 메시지 안에서는 뒤쪽 장부터) 채운다 —
 *   이미 data URL 인 이력 이미지도 예산을 쓴다. 넘치는 장은 읽지 않는다(wire 의 capPromptImages 가 오래된 것부터 빼는 순서와 같다).
 * - 비전 미지원 모델은 종전대로 provider 단계(external-provider vision 게이트)가 이력 이미지를 통째로 뺀다 — 여기서 따로 판단하지 않는다.
 * - 읽지 못한 장(파일 없음·형식 아님·DB 실패)은 빼고 진행한다(채팅을 막지 않는다). 결과 history 에는 저장 경로가 하나도 남지 않는다.
 *
 * @module chat/history-stored-images
 */
import { FILE_ATTACH_LIMITS } from '../config/runtime-limits';
import { isStoredMessageImageUrl, parseStoredMessageImageUrl, type StoredMessageImageAddress } from '../data/message-image-refs';
import { loadStoredMessageImages } from '../data/message-images';
import { resolvePromptImageCap } from '../llm/prompt-image-cap';
import { createLogger } from '../utils/logger';

const log = createLogger('HistoryStoredImages');

/** wire 변환이 이미지를 싣는 역할 — llm/prompt-image-cap carriesImages 와 같은 조건 */
const carriesImages = (role: string): boolean => role === 'user' || role === 'system';

/** 이번 요청이 이력 이미지에 쓸 수 있는 장수 — 모델 상한(0 이하 = 없음)과 요청 상한 중 작은 값에서 현재 턴 몫을 뺀다 */
export function storedHistoryImageBudget(currentImageCount: number, modelId?: string): number {
    const cap = resolvePromptImageCap(modelId);
    const limit = cap > 0 ? Math.min(cap, FILE_ATTACH_LIMITS.MAX_IMAGES) : FILE_ATTACH_LIMITS.MAX_IMAGES;
    return Math.max(0, limit - currentImageCount);
}

export async function attachStoredHistoryImages<T extends { role: string; images?: string[] }>(
    history: T[] | undefined,
    opts: { sessionId: string; currentImageCount: number; modelId?: string },
): Promise<T[] | undefined> {
    if (!history || !history.some((h) => h.images?.some(isStoredMessageImageUrl))) return history;

    // 최신 메시지부터 예산 안에서 읽을 장을 고른다 — 키는 `${이력 자리}:${장 자리}`
    let remaining = storedHistoryImageBudget(opts.currentImageCount, opts.modelId);
    const wanted = new Map<string, StoredMessageImageAddress>();
    for (let h = history.length - 1; h >= 0; h--) {
        const { role, images } = history[h];
        if (!images || !carriesImages(role)) continue;
        for (let i = images.length - 1; i >= 0; i--) {
            if (!isStoredMessageImageUrl(images[i])) { remaining -= 1; continue; }
            const addr = parseStoredMessageImageUrl(images[i]);
            if (!addr || role !== 'user' || addr.sessionId !== opts.sessionId || remaining <= 0) continue;
            wanted.set(`${h}:${i}`, addr);
            remaining -= 1;
        }
    }

    let loaded = new Map<string, string>();
    if (wanted.size > 0) {
        try {
            loaded = await loadStoredMessageImages(opts.sessionId, [...wanted.values()]);
        } catch (err) {
            log.warn(`이력 저장 이미지를 읽지 못함 — 이미지 없이 진행: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    let attached = 0;
    let dropped = 0;
    const out = history.map((item, h) => {
        if (!item.images?.some(isStoredMessageImageUrl)) return item;
        const images = item.images.flatMap((img, i) => {
            if (!isStoredMessageImageUrl(img)) return [img];
            const addr = wanted.get(`${h}:${i}`);
            const dataUrl = addr ? loaded.get(`${addr.messageId}:${addr.index}`) : undefined;
            if (dataUrl) { attached += 1; return [dataUrl]; }
            dropped += 1;
            return [];
        });
        if (images.length > 0) return { ...item, images };
        const { images: _dropped, ...rest } = item;
        return rest as T;
    });
    log.debug(`이력 저장 이미지 ${attached}장 다시 실음 · ${dropped}장 뺌(예산·다른 세션·읽기 실패)`);
    return out;
}
