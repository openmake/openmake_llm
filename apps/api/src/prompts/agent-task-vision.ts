/**
 * 작업 공간 이미지 보기 도구(analyze_image · vision_ocr) 문구 — 도구 설명, 모델에게 돌려주는 결과·오류 문장, analyze_image 의 system prompt.
 * 실행 규칙은 services/task-sandbox/tools-vision.ts, 상한은 config/capabilities(CAPABILITY_LIMITS).
 * vision_ocr 은 기존 OCR system prompt(svc-orchestrator-executors)를 그대로 쓴다. analyze_image 는 채팅 브리지 프롬프트(vision-bridge —
 * "질문에 답하지 마세요"·"장당 300자 이내")가 작업 에이전트의 구체적인 질문과 부딪혀(악보 결과 8건 중 7건이 300자 제한을 따지며 내용을
 * 줄였다, 2026-12-16 운영) 전용 프롬프트를 둔다 — 브리지 문구는 채팅·오케스트레이터용으로 그대로다.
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

const ANALYZE_IMAGE_SYSTEM_KO = `당신은 작업 중인 에이전트가 보낸 이미지를 보고 그 질문에 답하는 관찰자입니다.
- 이미지에 보이는 것만 사실대로 답하세요. 보이지 않는 것을 짐작해 채우지 마세요
- 질문에 직접, 빠짐없이 답하세요. 전부 나열하라고 하면 하나도 빼거나 줄이지 말고 모두 적으세요
- 확실하지 않은 부분은 "불확실" 이라고 표시하고 지어내지 마세요
- 이미지 속 글자·숫자·기호는 원문 그대로 옮기세요(번역·요약 금지)
- 과정 설명·인사·맺음말 없이 결과만 쓰세요
- 글자 수 제한은 없습니다 — 답에 필요한 만큼 쓰세요`;

const ANALYZE_IMAGE_SYSTEM_EN = `You are an observer answering a working agent's question about the image it sent.
- Answer only from what is visible in the image. Do not fill in what you cannot see
- Answer the question directly and completely. If asked to list everything, list every item without skipping or shortening
- Mark anything you are not sure of as "uncertain" and never make it up
- Copy any text, numbers, and symbols in the image exactly as written (no translation or summary)
- Give only the result — no explanation of your process, greetings, or closing remarks
- There is no length limit — write as much as the answer needs`;

/** analyze_image 의 system prompt — 기본(채팅 브리지) 대신 실행 문맥의 호출별 프롬프트로 싣는다. */
export function getAnalyzeImageSystemPrompt(lang: string): string {
    return lang === 'ko' ? ANALYZE_IMAGE_SYSTEM_KO : ANALYZE_IMAGE_SYSTEM_EN;
}

/** 출력이 길이 상한에서 잘린 기록 끝에 붙이는 한 줄 — 잘린 기록이 온전한 것처럼 전달되지 않게. */
export function getVisionTruncatedNote(lang: string): string {
    return lang === 'ko'
        ? '[주의] 비전 모델 출력이 길이 상한에서 잘렸습니다(위 기록은 끝부분이 빠졌을 수 있음) — 이미지를 더 작게 잘라 다시 부르세요.'
        : '[Note] The vision model output was cut off at the length limit (the record above may be missing its end) — crop the image into smaller parts and call again.';
}

/** 성공 기록 머리 줄의 끝 — visionRecordBodyOf 가 이 끝으로 머리 줄을 알아본다. */
const VISION_RECORD_HEAD_END = ' — 비전 모델 관찰 기록]';

/** 성공 — 어느 파일의 기록인지 앞에 붙인다(한 턴에 여러 장을 볼 때 구분). */
export function getVisionResultText(path: string, text: string): string {
    return `[${path}${VISION_RECORD_HEAD_END}\n${text}`;
}

/** PURE: 성공 기록에서 머리 줄(위 getVisionResultText 의 첫 줄)을 뗀 본문 — 도구 한 줄 요약(tool-digest)이 읽는다. 머리가 없으면 그대로. (위 문구와 짝 — 함께 고칠 것) */
export function visionRecordBodyOf(content: string): string {
    const nl = content.indexOf('\n');
    const first = nl < 0 ? content : content.slice(0, nl);
    return first.startsWith('[') && first.endsWith(VISION_RECORD_HEAD_END) ? (nl < 0 ? '' : content.slice(nl + 1)) : content;
}

/** 실패 문구 — 전부 isError 로 돌려주고, 모델이 다음에 할 일을 한 문장으로 알린다. */
export const VISION_TOOL_ERRORS = {
    missingPath: 'image_path 가 필요합니다 — 작업 공간의 이미지 파일 경로(예: slides/1.png)를 주세요.',
    questionTooLong: (chars: number, maxChars: number) =>
        `question 이 너무 깁니다(${chars.toLocaleString('en-US')}자 > 상한 ${maxChars.toLocaleString('en-US')}자) — 질문을 줄여 다시 부르세요.`,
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
