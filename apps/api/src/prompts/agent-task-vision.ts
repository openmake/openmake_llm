/**
 * 작업 공간 이미지 보기 도구(analyze_image · vision_ocr) 문구 — 도구 설명과 모델에게 돌려주는 결과·오류 문장.
 * 실행 규칙은 services/task-sandbox/tools-vision.ts, 상한은 config/capabilities(CAPABILITY_LIMITS).
 * 비전 모델에 싣는 system prompt 는 기존 것(vision-bridge·svc-orchestrator-executors)을 그대로 쓴다 — 여기는 도구 표면 문장만.
 *
 * @module prompts/agent-task-vision
 */

/** 도구 설명 — 도구 스키마 예산 때문에 짧게 둔다. */
export const VISION_TOOL_DESCRIPTIONS = {
    analyze_image: '작업 공간의 이미지 파일을 비전 모델로 실제로 봅니다 — 잘라 낸 조각·스크린샷·렌더한 슬라이드 확인에 씁니다. '
        + 'question 에 볼 점을 적으면 그 부분을 중심으로 관찰 기록을 돌려줍니다. 글자만 그대로 옮기려면 vision_ocr.',
    vision_ocr: '작업 공간의 이미지 파일 속 글자·표·코드를 비전 모델로 그대로 전사합니다(OCR).',
    image_path: '작업 디렉토리 기준 상대 경로 또는 /workspace/… (PNG·JPEG·WebP·GIF)',
    question: '이미지에서 확인할 점(예: "3번째 마디의 음표 높이")',
    language: '이미지 속 글자의 언어(예: ko, en, ja) — 생략하면 모델이 판단',
} as const;

/** vision_ocr 의 지시 — language 를 주면 그 언어를, 아니면 전사만 요청한다(system prompt 는 기존 OCR 프롬프트). */
export function getVisionOcrInstruction(language?: string): string {
    return language ? `이미지 속 글자를 전사하세요. 글자의 언어: ${language}` : '이미지 속 글자를 전사하세요.';
}

/** 성공 — 어느 파일의 기록인지 앞에 붙인다(한 턴에 여러 장을 볼 때 구분). */
export function getVisionResultText(path: string, text: string): string {
    return `[${path} — 비전 모델 관찰 기록]\n${text}`;
}

/** 실패 문구 — 전부 isError 로 돌려주고, 모델이 다음에 할 일을 한 문장으로 알린다. */
export const VISION_TOOL_ERRORS = {
    missingPath: 'image_path 가 필요합니다 — 작업 공간의 이미지 파일 경로(예: slides/1.png)를 주세요.',
    noBinaryRead: '이 실행 환경(로컬 실행 작업)에서는 이미지 파일을 읽을 수 없습니다 — 이미지 확인 없이 진행하세요.',
    sensitive: (path: string) => `자격증명 파일로 보이는 경로라 비전 모델로 보내지 않습니다: ${path} — 이미지 파일 경로를 확인하세요.`,
    notFound: (path: string) => `파일이 없습니다: ${path} — file_ops(op=tree)로 경로를 확인한 뒤 다시 부르세요.`,
    notFile: (path: string) => `일반 파일이 아닙니다(폴더 등): ${path} — 이미지 파일 경로를 주세요.`,
    tooLarge: (path: string, sizeMb: string, maxMb: string) =>
        `이미지가 너무 큽니다(${sizeMb}MB > 상한 ${maxMb}MB): ${path} — python(PIL)으로 줄이거나 필요한 부분만 잘라 저장한 뒤 그 파일로 다시 부르세요.`,
    readFailed: (path: string, reason: string) => `이미지 파일을 읽지 못했습니다: ${path} (${reason}) — 작업 공간 안의 경로인지 확인하세요.`,
    notImage: (path: string) =>
        `PNG·JPEG·WebP·GIF 이미지가 아닙니다(파일 머리로 판정): ${path} — 다른 형식이면 python(PIL)으로 PNG 로 변환해 저장한 뒤 다시 부르세요.`,
    unavailable: (reason: string) => `비전 모델을 쓸 수 없습니다: ${reason} — 같은 호출을 되풀이해도 결과가 같으니 이미지 확인 없이 진행하세요.`,
    callFailed: (reason: string) => `비전 모델 호출이 실패했습니다: ${reason} — 한 번만 다시 시도하고, 또 실패하면 이미지 확인 없이 진행하세요.`,
    empty: '비전 모델이 빈 응답을 돌려줬습니다 — 한 번만 다시 시도하고, 또 실패하면 이미지 확인 없이 진행하세요.',
    cancelled: '작업이 취소되어 이미지 확인을 멈췄습니다.',
} as const;
