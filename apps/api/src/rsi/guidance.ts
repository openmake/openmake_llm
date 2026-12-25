/**
 * 승격된 지침의 조회 — 클라이언트에 내려 주는 것(resolveGuidance)과 서버가 프롬프트에 싣는 것(selectGuidance)이 같은 규칙을 쓴다.
 *
 * 주입이 막혀 있으면(플래그·kill-switch) 언제나 빈 목록이고 DB 도 읽지 않는다. 카나리 대상인지는 저장소가, 범위·만료는 여기서 가린다.
 * 조회에 실패해도 던지지 않는다 — 지침 없이도 채팅과 작업은 그대로 돈다.
 *
 * @module rsi/guidance
 */
import { createHash } from 'node:crypto';
import { getConfig } from '../config/env';
import { RSI_GUIDANCE } from '../config/rsi';
import { getPool } from '../data/models/unified-database';
import { RsiPromotionRepository } from '../data/repositories/rsi-promotion-repository';
import { createLogger } from '../utils/logger';
import { fitsSurface, GUIDANCE_KINDS } from './client-limits';
import type { EvidenceScopeType, EvidenceSurface } from './evidence-types';
import { isRsiInjectionAllowed, readKillSwitch } from './kill-switch';

const logger = createLogger('RsiGuidance');

export const GUIDANCE_STAGES = ['canary', 'active'] as const;
/** 지침이 적용될 수 있는 범위 — 저장소는 뺀다. 클라이언트마다 해시가 달라 서로 맞지 않는다 */
export const GUIDANCE_SCOPE_TYPES = ['agent', 'task_type', 'model'] as const satisfies readonly EvidenceScopeType[];
type GuidanceScope = { type: (typeof GUIDANCE_SCOPE_TYPES)[number]; id: string };

/** 지침 하나 — 응답에 그대로 실린다 */
export interface GuidanceItem {
    id: string;
    kind: (typeof GUIDANCE_KINDS)[number] | 'procedural';
    scope: GuidanceScope;
    text: string;
    /** ISO-8601 */
    expires_at: string;
    stage: (typeof GUIDANCE_STAGES)[number];
}

/** 누구의 무슨 일에 쓸 지침인가. 범위 값이 undefined 면 알려 주지 않은 것이라 거르지 않고(받는 쪽이 scope 를 보고 가린다), null 이면 없는 것이라 거른다 */
export interface GuidanceAudience {
    userId: string;
    client: string;
    surface: EvidenceSurface;
    agentId?: string | null;
    taskType?: string | null;
    modelId?: string | null;
}

/** 조회한 지침 — replaces 는 이것이 합쳐서 대신하는 지침의 id. 응답에는 싣지 않는다 */
export type SourcedGuidance = GuidanceItem & { replaces?: readonly string[] };
export type GuidanceSource = (audience: GuidanceAudience) => Promise<readonly SourcedGuidance[]>;

export interface Guidance {
    /** 내용이 바뀌면 달라지는 값 — ETag 로도 쓴다 */
    revision: string;
    kill_switch: boolean;
    items: readonly GuidanceItem[];
}

/** 조회 결과 — 턴마다 부르므로 짧게 다시 쓴다. 만료·범위·kill-switch 는 캐시 밖에서 매번 본다 */
const cache = new Map<string, { until: number; items: Promise<readonly SourcedGuidance[]> }>();

/** 캐시를 비운다 — 승격 단계나 카나리 참여를 바꾼 뒤에 부른다 */
export function clearGuidanceCache(): void {
    cache.clear();
}

const promoted: GuidanceSource = ({ surface, userId }) => {
    const { canaryStages } = getConfig().rsi;
    const key = JSON.stringify([surface, userId, canaryStages]);
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.items;
    // 실패도 같은 시간만큼 빈 목록으로 다시 쓴다 — DB 가 죽은 동안 턴마다 기다리고 같은 로그를 남기지 않게
    const items = new RsiPromotionRepository(getPool()).listApplicable({ surface, userId, canaryStages, limit: RSI_GUIDANCE.MAX_ROWS }).catch(lookupFailed);
    if (cache.size >= RSI_GUIDANCE.CACHE_MAX) cache.clear();
    cache.set(key, { until: Date.now() + RSI_GUIDANCE.CACHE_MS, items });
    return items;
};
let source = promoted;

function lookupFailed(e: unknown): readonly never[] {
    logger.warn(`지침 조회 실패(없는 것으로 본다): ${e instanceof Error ? e.message : String(e)}`);
    return [];
}

/** 조회를 바꿔 끼운다(시험용). 인자 없이 부르면 승격 표로 돌아간다. */
export function setGuidanceSource(next: GuidanceSource = promoted): void {
    source = next;
    clearGuidanceCache();
}

/** PURE: 모델 범위는 모델군도 받는다 — `qwen3` 은 `local-llm:qwen3-35b` 에 맞고 `qwen35` 에는 맞지 않는다 */
export function modelInScope(scopeId: string, modelId: string): boolean {
    const [scope, model] = [scopeId.toLowerCase(), modelId.toLowerCase()];
    for (let at = model.indexOf(scope); at >= 0; at = model.indexOf(scope, at + 1)) {
        const [before, after] = [model[at - 1], model[at + scope.length]];
        if ((before === undefined || before === ':' || before === '/') && (after === undefined || !/[a-z0-9]/.test(after))) return true;
    }
    return false;
}

function inScope(scope: GuidanceScope, audience: GuidanceAudience): boolean {
    const value = { agent: audience.agentId, task_type: audience.taskType, model: audience.modelId }[scope.type];
    if (value === undefined) return true;
    return value !== null && (scope.type === 'model' ? modelInScope(scope.id, value) : scope.id === value);
}

/**
 * 이 요청에 맞는 지침. 합친 지침이 맞으면 그 원본은 뺀다 — 합친 것이 멈추거나 내려가면 원본이 다시 실린다.
 * 클라이언트가 싣지 못하는 길이의 것은 withheld 로 가른다. 합친 것이 그렇게 빠지면 원본은 그대로 싣는다.
 */
async function allowedItems(audience: GuidanceAudience): Promise<{ items: readonly GuidanceItem[]; withheld: readonly GuidanceItem[] }> {
    if (!(await isRsiInjectionAllowed(audience.surface))) return { items: [], withheld: [] };
    try {
        const now = Date.now();
        const matching = (await source(audience)).filter((item) => GUIDANCE_SCOPE_TYPES.includes(item.scope.type) && inScope(item.scope, audience) && Date.parse(item.expires_at) > now);
        const fits = (item: SourcedGuidance): boolean => fitsSurface(audience.surface, item.text);
        const replaced = new Set(matching.filter(fits).flatMap((item) => item.replaces ?? []));
        const current = matching.filter((item) => !replaced.has(item.id));
        const plain = ({ id, kind, scope, text, expires_at, stage }: SourcedGuidance): GuidanceItem => ({ id, kind, scope, text, expires_at, stage });
        return { items: current.filter(fits).map(plain), withheld: current.filter((item) => !fits(item)).map(plain) };
    } catch (e) {
        return { items: lookupFailed(e), withheld: [] };
    }
}

const forClients = (items: readonly GuidanceItem[]): GuidanceItem[] => items.filter((item) => (GUIDANCE_KINDS as readonly string[]).includes(item.kind));

/** 이 사용자에게 줄 지침. kill-switch 상태가 revision 에 들어가므로, 켜지면 304 로 가려지지 않는다. */
export async function resolveGuidance(audience: GuidanceAudience): Promise<Guidance> {
    const items = forClients((await allowedItems(audience)).items);
    const killSwitch = (await readKillSwitch()).engaged;
    const body = { kill_switch: killSwitch, items: killSwitch ? [] : items };
    return { revision: createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32), ...body };
}

/** 이 사용자에게 맞지만 클라이언트가 싣지 못하는 길이라 내려 주지 않은 지침의 id */
export async function withheldGuidance(audience: GuidanceAudience): Promise<readonly string[]> {
    return forClients((await allowedItems(audience)).withheld).map((item) => item.id);
}

/**
 * 서버가 프롬프트에 실을 지침 — 앞에서부터 상한까지만. 넘는 것은 자르지 않고 뺀다(경계 문장이 잘리면 뜻이 달라진다).
 * 뺀 것은 onDropped 로 알린다 — 승격했는데 실리지 않는 지침은 카나리의 수치에도 잡히지 않아, 남기지 않으면 아무도 모른다.
 */
export async function selectGuidance(audience: Omit<GuidanceAudience, 'client'>, onDropped?: (ids: readonly string[]) => void): Promise<readonly GuidanceItem[]> {
    const picked: GuidanceItem[] = [];
    const dropped: string[] = [];
    let chars = 0;
    for (const item of (await allowedItems({ ...audience, client: 'server' })).items) {
        if (picked.length >= RSI_GUIDANCE.MAX_ITEMS || chars + item.text.length > RSI_GUIDANCE.MAX_CHARS) {
            dropped.push(item.id);
            continue;
        }
        picked.push(item);
        chars += item.text.length;
    }
    if (dropped.length > 0) onDropped?.(dropped.slice(0, RSI_GUIDANCE.MAX_DROPPED_IDS));
    return picked;
}
