/**
 * 채팅 이미지 입력 유입 처리 — 이미지 입력 처리 보강(2026-11-08 점검).
 *
 * REST·WS·OpenAI 호환 경로가 모두 거치는 request-handler 에서 부른다. 주소 형태(http/https) 이미지는
 * 서버가 안전 fetch(downloadProviderUrl → safeFetch)로 받아 data URL 로 바꾸고, 그 밖의 스킴은 거부한다.
 * 이후 LLM 경계(utils/image-mime)에는 data URL·raw base64 만 도착한다.
 *
 * 저장 이미지 경로(225 — 다시 연 대화의 메시지 이미지, `data/message-image-refs`)는 여기서 data URL 로 바꾸지 않는다:
 * - history 의 경로는 그대로 둔다 — 세션 확보(접근 검사) 뒤 chat/history-stored-images 가 요청 세션의 것만 저장 파일에서 읽어 바꾸고
 *   나머지는 버린다(웹·iOS 는 불러온 이력의 이미지를 이 경로로 싣는다). request-handler 가 그 단계를 반드시 거친다 — 경로가 남은 채
 *   LLM 경계에 닿으면 스킴 없는 문자열이라 raw base64 로 오인돼 깨진 이미지가 모델로 간다.
 * - 현재 턴 images 의 경로는 버린다(종전과 같다).
 *
 * @module chat/inbound-images
 */
import { downloadProviderUrl } from '../services/orchestrator/http-call';
import { FILE_ATTACH_LIMITS } from '../config/runtime-limits';
import { isStoredMessageImageUrl } from '../data/message-image-refs';
import { createLogger } from '../utils/logger';

const log = createLogger('InboundImages');

const HTTP_URL_RE = /^https?:\/\//i;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/** 이미지 주소를 거절한 종류 — WS 는 이 값으로 안내를 오류 안내 언어로 고른다(ChatRequestError.code) */
export type InboundImageErrorCode = 'too_many' | 'fetch_failed' | 'unsupported_scheme';

/** 사용자용 일반 문구만 담는다 — 주소·내부 사유는 메시지에 넣지 않는다 */
export class InboundImageError extends Error {
    constructor(message: string, readonly code: InboundImageErrorCode) {
        super(message);
        this.name = 'InboundImageError';
    }
}

function hostOf(url: string): string {
    try {
        return new URL(url).hostname;
    } catch {
        return '(invalid)';
    }
}

const IMAGE_TYPE_RE = /^image\/[a-z0-9.+-]+$/i;

/** 요청 하나가 쓰는 주소 이미지 예산(현재 턴·history 공유)과 클라이언트 중단 신호 */
export interface InboundImageOptions {
    signal?: AbortSignal;
    budget: { remaining: number };
}

async function resolveOne(img: string, opts: InboundImageOptions): Promise<string> {
    if (img.startsWith('data:')) return img;
    if (HTTP_URL_RE.test(img)) {
        // fetch 전에 차감 — Promise.all 안에서도 동기 구간이라 총 fetch 수가 예산을 넘지 않는다
        opts.budget.remaining -= 1;
        if (opts.budget.remaining < 0) throw new InboundImageError('이미지 주소가 너무 많습니다', 'too_many');
        try {
            const { bytes, contentType } = await downloadProviderUrl(img, {
                timeoutMs: FILE_ATTACH_LIMITS.IMAGE_URL_FETCH_TIMEOUT_MS,
                signal: opts.signal,
                allowTypes: ['image/'],
                // 변환 결과(base64 = 원본의 4/3)가 기존 dataURL 상한 안에 들도록
                maxBytes: Math.floor(FILE_ATTACH_LIMITS.MAX_IMAGE_DATAURL_CHARS * 3 / 4),
            });
            if (!IMAGE_TYPE_RE.test(contentType)) throw Object.assign(new Error('type'), { kind: 'type' });
            return `data:${contentType};base64,${bytes.toString('base64')}`;
        } catch (e) {
            // 오류 메시지에는 전체 주소가 들어 있을 수 있어 호스트명과 오류 종류만 남긴다
            const reason = (e as { kind?: string })?.kind ?? (e instanceof Error ? e.name : 'unknown');
            log.warn(`이미지 주소 가져오기 실패 host=${hostOf(img)} reason=${reason}`);
            throw new InboundImageError('이미지 주소를 가져올 수 없습니다', 'fetch_failed');
        }
    }
    if (SCHEME_RE.test(img)) {
        log.warn(`지원하지 않는 이미지 주소 형식 거부 scheme=${img.slice(0, img.indexOf(':')).toLowerCase()}`);
        throw new InboundImageError('지원하지 않는 이미지 주소 형식입니다', 'unsupported_scheme');
    }
    // 스킴 없음 → raw base64(기존 동작, buildImageDataUrl 이 MIME 추론)
    return img;
}

/** 현재 턴 이미지 목록을 data URL·raw base64 로 정규화한다. 비었거나 전부 data/raw 면 fetch 없이 같은 내용. 저장 이미지 경로는 뺀다 */
export async function resolveInboundImages(images: string[] | undefined, opts: InboundImageOptions): Promise<string[] | undefined> {
    if (!images || images.length === 0) return images;
    const inline = images.filter((img) => !isStoredMessageImageUrl(img));
    if (inline.length < images.length) log.debug(`현재 턴의 저장 이미지 경로 ${images.length - inline.length}개 제외`);
    return Promise.all(inline.map((img) => resolveOne(img, opts)));
}

/**
 * history 중 images 가 있는 항목만 새 객체로 바꾸고, 없는 항목은 같은 참조를 둔다. 저장 이미지 경로는 자리 그대로 둔다 —
 * 세션 확보 뒤 chat/history-stored-images(attachStoredHistoryImages)가 바꾸거나 버린다.
 */
export async function resolveHistoryImages<T extends { images?: string[] }>(history: T[] | undefined, opts: InboundImageOptions): Promise<T[] | undefined> {
    if (!history) return history;
    return Promise.all(history.map(async (h) => {
        if (!h.images || h.images.length === 0) return h;
        const images = await Promise.all(h.images.map((img) => (isStoredMessageImageUrl(img) ? img : resolveOne(img, opts))));
        return { ...h, images };
    }));
}
