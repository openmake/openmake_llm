/** 모델 목록에서 컨텍스트 크기가 오는 칸 — provider 마다 이름이 다르다(OpenRouter·Groq·vLLM) */
const CONTEXT_FIELDS = ['context_length', 'context_window', 'max_model_len'] as const;

/** 목록이 알려 준 컨텍스트 크기. 없으면 undefined — 짐작한 값을 넣지 않는다 */
export function statedContext(model: object): number | undefined {
    const fields = model as Partial<Record<(typeof CONTEXT_FIELDS)[number], unknown>>;
    return CONTEXT_FIELDS.map((f) => fields[f]).find((v): v is number => Number.isInteger(v) && (v as number) > 0);
}
