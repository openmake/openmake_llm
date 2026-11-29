/**
 * @module config/role-model-filter
 * @description 역할별 모델 배정 드롭다운에 노출할 모델 필터 (No-Hardcoding L2).
 *
 * 역할 배정(설정 > 역할 모델, 커스텀 에이전트 model)에서 실제로 역할을 수행할 수
 * 있는 모델만 노출하기 위한 필터. 컴포저/기본 모델 선택에는 적용하지 않는다.
 *
 * 필터 3축:
 *   ① 채팅 불가 모델 제외 — 임베딩/이미지/음성 등 (id 패턴, ROLE_MODEL_EXCLUDE_PATTERNS)
 *   ② 파라미터 20B 이하 제외 — id/name 에서 `<N>b` 파싱 (ROLE_MODEL_MIN_PARAMS_B),
 *      파싱 불가(프론티어 모델 gpt/claude/deepseek-v3 등)는 대형으로 간주해 유지
 *   ③ (등록 키 사용 가능 + 실제 호출 가능 여부는 model.routes 목록 소스와
 *      assignment 시점 probe 가 담당 — 이 파일은 정적 필터만)
 */

/** 역할 배정 허용 최소 파라미터 (B, 십억). env override. */
export const ROLE_MODEL_MIN_PARAMS_B = Number(process.env.ROLE_MODEL_MIN_PARAMS_B) || 20;

/**
 * 채팅/역할 수행이 불가능한 모델 id 패턴 (소문자 substring 매칭).
 * 임베딩·이미지·음성·리랭커 등 — 어떤 역할도 수행 불가.
 */
const ROLE_MODEL_EXCLUDE_PATTERNS: readonly string[] = (
    process.env.ROLE_MODEL_EXCLUDE_PATTERNS
        ? process.env.ROLE_MODEL_EXCLUDE_PATTERNS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
        : ['bge', 'embed', 'embedding', 'rerank', 'sdxl', 'stable-diffusion',
           'dall-e', 'dalle', 'whisper', 'tts', 'clip', 'nemoretriever', 'nv-embed',
           // 2026-09-16 라이브에서 역할 드롭다운에 노출된 비채팅 모델군 — 영상·이미지·OCR·
           // 문서 파서·분류기·음성·양자 시뮬레이터 (hasa·nvidia·chatgpt 카탈로그 실측)
           'image', 'video', 't2v', 'i2v', 'ltx-', 'ocr', 'nemotron-parse', 'detector',
           'content-safety', 'moderation', 'pii-', 'transcribe', 'realtime', 'melotts', 'cuquantum',
           // 2026-09-22 logfare 카탈로그 — 이미지(FLUX·Leonardo)·음성(Deepgram Aura·Nova) 모델
           'flux', 'phoenix-1', 'lucid-origin', 'aura-2', 'nova-3',
           // 2026-09-23 DGX 음악 생성 — chat/completions 를 받지만 응답이 오디오다
           'acestep',
           // 2026-10-03 DGX 의사결정 어댑터 — 글을 쓰지 않고 선택지 logprob 만 낸다(config/decision.ts)
           'jev-decision',
           // 2026-10-02 Google AI(Gemini API) 카탈로그 — 영상(Veo)·음악(Lyria)·근거 답변(AQA) 모델
           // (임베딩·Imagen·TTS 는 위 'embed'·'image'·'tts' 가 이미 거른다)
           'veo-', 'lyria', ':aqa', 'native-audio', '-live', 'robotics', 'computer-use', 'nano-banana',
           // 2026-11-29 기본 모델 목록에 노출된 비채팅 모델 — 음성 합성·개체 인식·안전 분류기·번역 전용·
           // 보정 전용·채팅 학습을 하지 않은 코드 완성 베이스 (hasa·nvidia 카탈로그 실측)
           'cosyvoice', 'gliner', 'nemotron-safety', 'safety-guard', 'granite-guardian', 'nemoguard',
           'riva-translate', 'ising-calibration', 'starcoder2']
);

/**
 * 모델 id/name 에서 파라미터 수(B, 십억)를 파싱. 없으면 null.
 * `<숫자>b` 패턴을 모두 찾아 최댓값 반환 — 예: 'qwen3.6-35b-a3b' → 35 (총 파라미터 우선).
 * 버전 번호(3.1, 5.2 등 'b' 미접미)는 매칭되지 않는다.
 */
export function parseModelParamsB(idOrName: string): number | null {
    const matches = idOrName.toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*b\b/g);
    let max: number | null = null;
    for (const m of matches) {
        const n = parseFloat(m[1]);
        if (Number.isFinite(n) && (max === null || n > max)) max = n;
    }
    return max;
}

/**
 * 채팅 가능한 모델인지 판정 — 축 ① 만(임베딩/이미지/음성/리랭커 제외). 컴포저·설정의 기본 모델
 * 선택은 이 판정만 쓴다(`/api/models?chatOnly=1`, 2026-09-08). 종전엔 usableOnly(20B 컷 포함)를
 * 같이 써서 소형 외부 모델(예: 8b)이 목록에서 빠지고, 컴포저의 "목록에 없으면 기본값" 보정에 걸렸다.
 */
export function isChatCapableModel(model: { modelId: string; name?: string }): boolean {
    const hay = `${model.modelId} ${model.name ?? ''}`.toLowerCase();
    return !ROLE_MODEL_EXCLUDE_PATTERNS.some((p) => hay.includes(p));
}

/**
 * 역할 배정에 노출할 모델인지 판정.
 * @param model modelId(fullId)·name·capabilities 를 가진 목록 항목
 */
export function isRoleAssignableModel(model: {
    modelId: string;
    name?: string;
    capabilities?: { streaming?: boolean; toolCalling?: boolean; vision?: boolean };
}): boolean {
    if (!isChatCapableModel(model)) return false;
    const hay = `${model.modelId} ${model.name ?? ''}`.toLowerCase();

    // ② 20B 이하 제외 (파싱 불가 = 대형 프론티어 모델로 간주해 유지)
    const params = parseModelParamsB(hay);
    if (params !== null && params <= ROLE_MODEL_MIN_PARAMS_B) return false;

    return true;
}
