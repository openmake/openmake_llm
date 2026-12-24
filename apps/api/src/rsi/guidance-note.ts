/**
 * 에이전트 작업에 지침을 넣었다는 스텝 — 사용자는 작업 기록에서 보고, 증거 수집은 어떤 지침을 쓴 작업인지 여기서 읽는다. PURE.
 *
 * @module rsi/guidance-note
 */
export const GUIDANCE_STEP_TYPE = 'rsi_guidance';
/** 사용자가 모델을 고르지 않은 작업이 실제로 쓴 모델 — 작업 행에는 고른 것만 있다. 증거 수집만 읽는 내부 기록이라 작업 화면에 보내지 않는다 */
export const MODEL_STEP_TYPE = 'rsi_model';
/** 사용자에게 보일 단계만. 저장소에서 거르지 않는다 — 재개는 단계의 수를 다음 번호로 쓴다 */
export const shownSteps = <T extends { step_type: string }>(steps: readonly T[]): T[] => steps.filter((s) => s.step_type !== MODEL_STEP_TYPE);

/** dropped 는 상한을 넘어 싣지 못한 것 */
export const guidanceNote = (ids: readonly string[], dropped: readonly string[] = []): string =>
    `지난 실패에서 뽑은 참고 지침 적용: ${ids.map((id) => `#${id}`).join(' ')}${dropped.length > 0 ? ` · 양이 많아 싣지 않음: ${dropped.map((id) => `~${id}`).join(' ')}` : ''}`;

export const modelNote = (modelId: string): string => `이 작업에 쓰는 모델: ${modelId}`;
export const modelFromNote = (note: string): string | null => /: (\S+)$/.exec(note)?.[1] ?? null;

export const guidanceIdsFromNote = (note: string): string[] => [...note.matchAll(/#(\S+)/g)].map(([, id]) => id);

export const droppedIdsFromNote = (note: string): string[] => [...note.matchAll(/~(\S+)/g)].map(([, id]) => id);
