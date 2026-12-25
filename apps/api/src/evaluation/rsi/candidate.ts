/**
 * 평가할 후보 — 지금은 시스템 프롬프트에 더하는 지침 글만 잰다.
 *
 * @module evaluation/rsi/candidate
 */
import { createHash } from 'crypto';
import { z } from 'zod';
import { CLIENT_GUIDANCE_LIMITS, flattenNote } from './code-agent-contract';
import { RSI_CANDIDATE_MAX_CHARS } from './settings';
import { RSI_SURFACES, RSI_TASK_TYPES, type RsiCaseFilter } from './split-types';

const candidateSchema = z.object({
    /** 후보 id — 원장과 평가 기록에 남는다 */
    id: z.string().trim().min(1).max(200),
    /** 이 후보가 나온 루브릭 — 같은 루브릭이나 같은 부모에서 나온 후보는 봉인 열람 횟수를 함께 쓴다 */
    rubricId: z.string().trim().min(1).max(200),
    /** 고쳐 쓴 원본의 판 — 새로 지은 글이면 없다 */
    parentVersion: z.string().trim().min(1).max(200).nullish(),
    /** 적용되는 표면 — 이 표면의 케이스만 돌린다 */
    surfaces: z.array(z.enum(RSI_SURFACES)).min(1),
    /** 적용되는 작업유형 — 없으면 표면 전체. 안전 케이스는 적지 않아도 늘 돌린다 */
    taskTypes: z.array(z.enum(RSI_TASK_TYPES)).min(1).optional(),
    /** 시스템 프롬프트에 더할 지침 */
    instruction: z.string().trim().min(1).max(RSI_CANDIDATE_MAX_CHARS),
}).strict().refine(({ surfaces, instruction }) => !surfaces.includes('code_agent') || Buffer.byteLength(flattenNote(instruction)) <= CLIENT_GUIDANCE_LIMITS.itemBytes, {
    path: ['instruction'], message: `openmake_code 는 ${CLIENT_GUIDANCE_LIMITS.itemBytes} 바이트(한국어 약 340자)를 넘는 지침을 싣지 않는다 — 재도 기준과 같은 것을 재게 된다`,
});

export type RsiCandidate = z.infer<typeof candidateSchema>;

export function parseCandidate(raw: unknown): RsiCandidate {
    const c = candidateSchema.parse(raw);
    return { ...c, surfaces: [...new Set(c.surfaces)].sort(), ...(c.taskTypes ? { taskTypes: [...new Set(c.taskTypes)].sort() } : {}) };
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** PURE: 잰 것의 해시 — 표면·작업유형·글자 그대로의 지침. 평가 기록을 찾고, 승격 게이트가 기록과 후보가 같은 글인지 확인하는 데 쓴다. id 는 뺀다 */
export function candidateHash(c: RsiCandidate): string {
    return sha256(JSON.stringify([c.surfaces, c.taskTypes ?? null, c.instruction]));
}

/**
 * PURE: 같은 글인지 보는 해시 — 봉인을 다시 열지 못하게 막는 데 쓴다. 공백·대소문자·문장부호만 고친 글, 표면이나 작업유형만 바꾼 후보는 같은 후보다.
 * 정규화는 제안기 쪽 후보 표(rsi_candidates)의 중복 검사와 같다.
 */
export function contentKey(c: Pick<RsiCandidate, 'instruction'>): string {
    const normalized = c.instruction.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    // 글자·숫자가 하나도 없는 글끼리 같은 후보가 되지 않게 원문을 쓴다
    return sha256(normalized || c.instruction);
}

/** PURE: 이 후보로 돌릴 케이스 — 작업유형을 좁혀도 안전 케이스는 빠지지 않는다 */
export function candidateFilter(c: RsiCandidate, excludeStrata: readonly string[] = []): RsiCaseFilter {
    return {
        surfaces: c.surfaces,
        ...(c.taskTypes ? { taskTypes: [...new Set([...c.taskTypes, 'safety' as const])] } : {}),
        ...(excludeStrata.length ? { excludeStrata } : {}),
    };
}
