/**
 * ============================================================
 * Image MIME Inference - Base64 magic number → MIME type
 * ============================================================
 *
 * data: URI 가 없는 raw base64 이미지 입력에 대해 정확한 Content-Type 을 부여합니다.
 * OpenAI Vision spec / vLLM multimodal payload 가 JPEG/WEBP/GIF 도 정확한 MIME 으로
 * 받아야 처리 가능. 이전엔 `data:image/png;base64,...` hardcode 였으나, 운영자가
 * JPEG/WebP 첨부 시 silent corruption 위험이 있어 magic number 기반 추론으로 통일.
 *
 * @module utils/image-mime
 *
 * @see providers/openai-compat-provider.ts — 외부 OpenAI 호환 provider 로 보낼 때 사용
 * @see llm/stream-parser.ts — 내부 LLM (vLLM/LiteLLM) 로 보낼 때 사용
 */

/**
 * base64 이미지의 magic number 로 MIME 타입 추론.
 *
 * Magic number 매핑:
 * - PNG  : 파일 시그니처 89 50 4E 47 → base64 'iVBORw0K...'
 * - JPEG : 파일 시그니처 FF D8 FF    → base64 '/9j/...'
 * - GIF  : 파일 시그니처 47 49 46 38 → base64 'R0lGOD...'
 * - WEBP : 파일 시그니처 RIFF....WEBP → base64 'UklGR...'
 *
 * 알려지지 않은 형식은 PNG 폴백 — 대부분 vision API 가 PNG 처리, 안전한 기본값.
 *
 * @param b64 - base64 인코딩 (data: URI prefix 제외) 이미지 문자열
 * @returns MIME 타입 (예: 'image/jpeg')
 */
export function inferImageMime(b64: string): string {
    if (b64.startsWith('iVBORw0K')) return 'image/png';
    if (b64.startsWith('/9j/')) return 'image/jpeg';
    if (b64.startsWith('R0lGOD')) return 'image/gif';
    if (b64.startsWith('UklGR')) return 'image/webp';
    return 'image/png';
}

/**
 * 입력에 대해 OpenAI Vision payload 형식의 data URL 을 반환.
 *
 * 유입 지점(chat/inbound-images)이 주소 형태 이미지를 data URL 로 바꾼 뒤이므로
 * 여기서는 data·raw base64 만 받는다(이미지 입력 처리 보강, 2026-11-08 점검):
 *   1. `data:<mime>;base64,...` — 인라인 base64 (그대로 통과)
 *   2. 스킴이 있는 문자열(http·https·file 등) — undefined (호출부가 블록을 만들지 않는다)
 *   3. raw base64 — magic number 로 MIME 추론 후 `data:` URI 로 wrapping
 *
 * @param img - base64 또는 data: URI
 * @returns OpenAI Vision spec 의 image_url 에 들어갈 data URL, 받지 않는 형태면 undefined
 */
export function buildImageDataUrl(img: string): string | undefined {
    if (img.startsWith('data:')) return img;
    if (/^[a-z][a-z0-9+.-]*:/i.test(img)) return undefined;
    // raw base64 — magic number 로 MIME 추론.
    return `data:${inferImageMime(img)};base64,${img}`;
}

/**
 * 바이트의 magic number 로 래스터 이미지 형식을 확인한다 — PNG·JPEG·GIF·WEBP 만, 그 밖(svg·heic·모르는 형식)은 null.
 * `inferImageMime` 과 달리 폴백이 없다 — 저장·내려주기처럼 "모르면 받지 않는" 경로용(data/message-image-files).
 */
export function sniffRasterImageMime(bytes: Buffer): string | null {
    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
    if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    return null;
}
