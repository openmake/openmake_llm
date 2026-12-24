/**
 * 에이전트 작업에 지침을 넣었다는 스텝 — 사용자는 작업 기록에서 보고, 증거 수집은 어떤 지침을 쓴 작업인지 여기서 읽는다. PURE.
 *
 * @module rsi/guidance-note
 */
export const GUIDANCE_STEP_TYPE = 'rsi_guidance';

/** dropped 는 상한을 넘어 싣지 못한 것 */
export const guidanceNote = (ids: readonly string[], dropped: readonly string[] = []): string =>
    `지난 실패에서 뽑은 참고 지침 적용: ${ids.map((id) => `#${id}`).join(' ')}${dropped.length > 0 ? ` · 양이 많아 싣지 않음: ${dropped.map((id) => `~${id}`).join(' ')}` : ''}`;

export const guidanceIdsFromNote = (note: string): string[] => [...note.matchAll(/#(\S+)/g)].map(([, id]) => id);

export const droppedIdsFromNote = (note: string): string[] => [...note.matchAll(/~(\S+)/g)].map(([, id]) => id);
