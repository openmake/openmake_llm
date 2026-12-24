/**
 * 클라이언트에 내려 줄 승격된 지침 — 주입이 막혀 있으면 언제나 빈 목록이다.
 *
 * 후보·승격 모듈이 아직 없어 지금은 늘 비어 있다. 그 모듈은 setGuidanceSource 로 "이 사용자에게 줄 지침" 을 꽂는다 —
 * 카나리 대상인지는 그쪽이 가리고, 여기서는 주입 가능 여부·만료·실패만 본다.
 *
 * @module rsi/guidance
 */
import { createHash } from 'node:crypto';
import { createLogger } from '../utils/logger';
import type { EvidenceScopeType, EvidenceSurface } from './evidence-types';
import { isRsiInjectionAllowed, readKillSwitch } from './kill-switch';

const logger = createLogger('RsiGuidance');

export const GUIDANCE_KINDS = ['prompt', 'tool_guide'] as const;
export const GUIDANCE_STAGES = ['canary', 'active'] as const;
/** 지침이 적용될 수 있는 범위 — 저장소는 뺀다. 클라이언트마다 해시가 달라 서로 맞지 않는다 */
export const GUIDANCE_SCOPE_TYPES = ['agent', 'task_type', 'model'] as const satisfies readonly EvidenceScopeType[];

/** 지침 하나 — 응답에 그대로 실린다 */
export interface GuidanceItem {
    id: string;
    kind: (typeof GUIDANCE_KINDS)[number];
    scope: { type: (typeof GUIDANCE_SCOPE_TYPES)[number]; id: string };
    text: string;
    /** ISO-8601 */
    expires_at: string;
    stage: (typeof GUIDANCE_STAGES)[number];
}

export interface GuidanceAudience {
    userId: string;
    client: string;
    surface: EvidenceSurface;
    agentId?: string;
    modelId?: string;
}

export type GuidanceSource = (audience: GuidanceAudience) => Promise<readonly GuidanceItem[]>;

export interface Guidance {
    /** 내용이 바뀌면 달라지는 값 — ETag 로도 쓴다 */
    revision: string;
    kill_switch: boolean;
    items: readonly GuidanceItem[];
}

const none: GuidanceSource = async () => [];
let source = none;

/** 승격 모듈이 자기 조회를 꽂는다. 인자 없이 부르면 비운다. */
export function setGuidanceSource(next: GuidanceSource = none): void {
    source = next;
}

async function allowedItems(audience: GuidanceAudience): Promise<readonly GuidanceItem[]> {
    if (!(await isRsiInjectionAllowed())) return [];
    try {
        const now = Date.now();
        return (await source(audience)).filter((item) => GUIDANCE_SCOPE_TYPES.includes(item.scope.type) && Date.parse(item.expires_at) > now);
    } catch (e) {
        // 지침 없이도 클라이언트는 그대로 돈다 — 조회 실패를 요청 실패로 만들지 않는다
        logger.warn(`지침 조회 실패(빈 목록으로 답한다): ${e instanceof Error ? e.message : String(e)}`);
        return [];
    }
}

/** 이 사용자에게 줄 지침. kill-switch 상태가 revision 에 들어가므로, 켜지면 304 로 가려지지 않는다. */
export async function resolveGuidance(audience: GuidanceAudience): Promise<Guidance> {
    const items = await allowedItems(audience);
    const killSwitch = (await readKillSwitch()).engaged;
    const body = { kill_switch: killSwitch, items: killSwitch ? [] : items };
    return { revision: createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32), ...body };
}
