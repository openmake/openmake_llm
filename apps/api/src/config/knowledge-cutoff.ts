/**
 * 모델 학습 지식 컷오프 — 프롬프트에 명시할 "학습 기준일" 라벨.
 *
 * 컷오프는 LLM_DEFAULT_MODEL(qwen3.6 등)·외부 provider 에 종속된 모델별 사실이므로,
 * 프롬프트 문자열에 인라인 하드코딩하지 않고 여기서 단일 소스로 관리한다(No-Hardcoding L2).
 * 기본 모델/외부 provider 교체 시 LLM_KNOWLEDGE_CUTOFF* env 로 배포 없이 조정.
 *
 * 프롬프트 템플릿이 있는 7개 언어 모두 그 언어의 표기를 쓴다(2026-12-05). 그 전에는 ko·en 값만 있어
 * ja·zh·es·de·fr 프롬프트에 영어 표기("December 2024")가 섞여 실렸다.
 *
 * 값을 정하는 순서(언어마다):
 *  1. `LLM_KNOWLEDGE_CUTOFF_<언어>` — 그 언어의 표기를 직접 지정
 *  2. `LLM_KNOWLEDGE_CUTOFF`(YYYY-MM) — 한 번 정하면 모든 언어 표기가 그 달로 만들어진다
 *  3. `LLM_KNOWLEDGE_CUTOFF` 없이 `LLM_KNOWLEDGE_CUTOFF_EN` 만 바꾼 배포 — ko·en 외 언어는 그 영어 표기를 쓴다
 *     (기본 달로 만든 표기를 쓰면 영어와 다른 달을 말하게 된다)
 *  4. 기본 달
 *
 * @module config/knowledge-cutoff
 */

/** 컷오프 표기를 따로 갖는 언어 — 프롬프트 템플릿 언어(`PromptLocaleCode`)와 같다. */
export const KNOWLEDGE_CUTOFF_LOCALES = ['ko', 'en', 'ja', 'zh', 'es', 'de', 'fr'] as const;
export type KnowledgeCutoffLocale = (typeof KNOWLEDGE_CUTOFF_LOCALES)[number];

/** 기본 컷오프 달 (YYYY-MM). */
const DEFAULT_CUTOFF_MONTH = '2024-12';

/** YYYY-MM 을 그 언어의 "연·월" 표기로 만든다 (예: ko `2024년 12월`, en `December 2024`, de `Dezember 2024`). */
function formatCutoffMonth(month: string, locale: KnowledgeCutoffLocale): string {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
    if (!m) throw new Error(`LLM_KNOWLEDGE_CUTOFF 는 YYYY-MM 형식이어야 합니다: "${month}"`);
    const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 15));
    return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', timeZone: 'UTC' }).format(date);
}

/** env 에서 언어별 컷오프 표기를 만든다 — 시험이 env 조합을 바꿔 부를 수 있게 분리. */
export function resolveKnowledgeCutoffLabels(env: NodeJS.ProcessEnv = process.env): Record<KnowledgeCutoffLocale, string> {
    const month = env.LLM_KNOWLEDGE_CUTOFF?.trim();
    const englishOverride = env.LLM_KNOWLEDGE_CUTOFF_EN?.trim();
    const labels = {} as Record<KnowledgeCutoffLocale, string>;
    for (const locale of KNOWLEDGE_CUTOFF_LOCALES) {
        const override = env[`LLM_KNOWLEDGE_CUTOFF_${locale.toUpperCase()}`]?.trim();
        if (override) labels[locale] = override;
        else if (month) labels[locale] = formatCutoffMonth(month, locale);
        else if (englishOverride && locale !== 'ko') labels[locale] = englishOverride;
        else labels[locale] = formatCutoffMonth(DEFAULT_CUTOFF_MONTH, locale);
    }
    return labels;
}

/** 언어별 학습 컷오프 표기 (프롬프트 본문 삽입용 자연어 라벨). */
export const KNOWLEDGE_CUTOFF: Record<KnowledgeCutoffLocale, string> = resolveKnowledgeCutoffLabels();

/**
 * 언어 코드에 맞는 컷오프 표기 — 지역 꼬리표(`de-AT`)는 떼고, 표기가 없는 언어는 영어.
 * 다른 언어 템플릿을 빌려 쓰는 언어(예: pt → es 템플릿)는 호출부가 템플릿 언어를 넘긴다.
 */
export function knowledgeCutoffFor(lang: string | undefined): string {
    const base = (lang || 'en').toLowerCase().split('-')[0] as KnowledgeCutoffLocale;
    return KNOWLEDGE_CUTOFF_LOCALES.includes(base) ? KNOWLEDGE_CUTOFF[base] : KNOWLEDGE_CUTOFF.en;
}
