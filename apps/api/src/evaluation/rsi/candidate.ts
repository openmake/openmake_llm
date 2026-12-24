/**
 * 평가할 후보 — 지금은 시스템 프롬프트에 더하는 지침 글만 잰다.
 *
 * @module evaluation/rsi/candidate
 */
import { createHash } from 'crypto';
import { z } from 'zod';
import { RSI_CANDIDATE_MAX_CHARS } from './settings';
import { RSI_SURFACES, RSI_TASK_TYPES, type RsiCaseFilter } from './split-types';

const candidateSchema = z.object({
    /** 후보 id — 원장과 평가 기록에 남는다 */
    id: z.string().trim().min(1).max(200),
    /** 적용되는 표면 — 이 표면의 케이스만 돌린다 */
    surfaces: z.array(z.enum(RSI_SURFACES)).min(1),
    /** 적용되는 작업유형 — 없으면 표면 전체. 안전 케이스는 적지 않아도 늘 돌린다 */
    taskTypes: z.array(z.enum(RSI_TASK_TYPES)).min(1).optional(),
    /** 시스템 프롬프트에 더할 지침 */
    instruction: z.string().trim().min(1).max(RSI_CANDIDATE_MAX_CHARS),
}).strict();

export type RsiCandidate = z.infer<typeof candidateSchema>;

export function parseCandidate(raw: unknown): RsiCandidate {
    const c = candidateSchema.parse(raw);
    return { ...c, surfaces: [...new Set(c.surfaces)].sort(), ...(c.taskTypes ? { taskTypes: [...new Set(c.taskTypes)].sort() } : {}) };
}

/** PURE: 후보의 내용 해시 — id 는 뺀다. id 만 바꿔 같은 후보를 봉인에 다시 돌리지 못하게 */
export function candidateHash(c: RsiCandidate): string {
    return createHash('sha256').update(JSON.stringify([c.surfaces, c.taskTypes ?? null, c.instruction])).digest('hex');
}

/** PURE: 이 후보로 돌릴 케이스 — 작업유형을 좁혀도 안전 케이스는 빠지지 않는다 */
export function candidateFilter(c: RsiCandidate, excludeStrata: readonly string[] = []): RsiCaseFilter {
    return {
        surfaces: c.surfaces,
        ...(c.taskTypes ? { taskTypes: [...new Set([...c.taskTypes, 'safety' as const])] } : {}),
        ...(excludeStrata.length ? { excludeStrata } : {}),
    };
}
