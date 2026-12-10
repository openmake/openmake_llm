/** 저장에서 지원하는 미디어 MIME. 기존 파일 전달의 MIME 판정과는 별개다. */
export const GENERATED_ARTIFACT_ALLOWED_MIME_TYPES: ReadonlySet<string> = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav',
    'audio/mp4',
    'audio/ogg',
    'audio/opus',
    'audio/flac',
    'audio/webm',
    'video/mp4',
    'video/webm',
]);
