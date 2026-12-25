/**
 * 함께 싣는 지침 — 후보를 혼자 재지 않고, 지금 모두에게 적용 중인 지침과 함께 재는 방식(npm run eval:rsi -- … --with-active).
 *
 * 평가의 기본은 후보 하나만 싣는 것이다. 운영은 적용 중인 지침을 상한(config/rsi 의 RSI_GUIDANCE)까지 한 구획에 싣고 넘치는 것은 뺀다. 혼자 좋아 보인
 * 후보가 다른 지침과 어긋나거나, 자리가 없어 실리지 않을 수 있다. 이 방식에서는 기준이 "적용 중인 지침", 후보가 "적용 중인 지침 + 후보" 다.
 *
 * 카나리 지침은 넣지 않는다 — 일부 사용자에게만 실리고 곧 물러날 수 있다.
 *
 * @module evaluation/rsi/companion-guidance
 */
import { createHash } from 'crypto';
import { RSI_GUIDANCE } from '../../config/rsi';
import type { RsiPromotionRepository } from '../../data/repositories/rsi-promotion-repository';
import type { GuidanceItem } from '../../rsi/guidance';
import type { ArmProbe } from './arm-probe';
import { contentKey, type RsiCandidate } from './candidate';
import { RSI_SURFACES, type RsiSurface } from './split-types';

/** 함께 싣는 지침. replaced 는 후보가 이것을 합쳐 만든 글이라는 뜻이다 — 운영은 합친 것이 적용되면 원본을 뺀다(rsi/guidance) */
export type Companion = GuidanceItem & { replaced?: true };
/** 표면마다 적용 중인 지침 — 운영이 싣는 순서 그대로다 */
export type Companions = Readonly<Record<RsiSurface, readonly Companion[]>>;

/** PURE: 후보와 나란히 실리는 것 */
export const besideCandidate = (items: readonly Companion[]): Companion[] => items.filter((item) => !item.replaced);

/** 계획에 남기는 모양 — 무엇과 함께 쟀는지 해시로 고정한다. 계획을 세운 뒤에 적용 중인 지침이 바뀌면 다른 계획이 된다 */
export type PlannedGuidance = { mode: 'alone' } | { mode: 'with_active'; items: Array<{ surface: RsiSurface; id: string; contentHash: string; replaced?: true }> };

/**
 * 지금 모두에게 적용 중인 지침. 이미 승격된 후보를 다시 재는 것이면 그 후보의 글은 뺀다 — 기준에 섞이면 차이가 없어진다.
 * 후보가 여러 지침을 합친 것이면 그 원본에 표시한다. 기준에는 원본이, 후보 쪽에는 합친 것만 실린다.
 */
export async function readCompanions(store: Pick<RsiPromotionRepository, 'listApplicable' | 'listMergedOriginals'>, candidate: Pick<RsiCandidate, 'id' | 'instruction'>): Promise<Companions> {
    const own = contentKey(candidate);
    const originals = new Set(await store.listMergedOriginals(candidate.id));
    const read = async (surface: RsiSurface): Promise<Companion[]> =>
        (await store.listApplicable({ surface, userId: '', canaryStages: [], limit: RSI_GUIDANCE.MAX_ROWS })).filter((item) => contentKey({ instruction: item.text }) !== own)
            .map((item) => (originals.has(item.id) ? { ...item, replaced: true } : item));
    const [agentTask, chat, codeAgent] = await Promise.all([read('agent_task'), read('chat'), read('code_agent')]);
    return { agent_task: agentTask, chat, code_agent: codeAgent };
}

/** PURE: 계획에 적을 것 */
export function plannedGuidance(companions: Companions | undefined): PlannedGuidance {
    if (!companions) return { mode: 'alone' };
    return {
        mode: 'with_active',
        items: RSI_SURFACES.flatMap((surface) => companions[surface].map(({ id, scope, text, replaced }) => ({
            surface, id, contentHash: createHash('sha256').update(JSON.stringify([scope.type, scope.id, text])).digest('hex'), ...(replaced && { replaced }),
        }))),
    };
}

/** PURE: 리포트의 한 줄 — 무엇과 함께 쟀나 */
export function renderGuidance(g: PlannedGuidance): string {
    return g.mode === 'alone'
        ? `지침: 후보 혼자 잰 결과다 — 운영은 적용 중인 다른 지침과 함께(최대 ${RSI_GUIDANCE.MAX_ITEMS}개·${RSI_GUIDANCE.MAX_CHARS.toLocaleString('en-US')}자) 싣고, 넘치면 뺀다`
        : `지침: 적용 중인 지침 ${g.items.length}개와 함께 잰 결과다(${g.items.map((i) => `${i.surface}#${i.id}${i.replaced ? '(후보가 대신함)' : ''}`).join(', ') || '적용 중인 것이 없다'})`;
}

/** 적용 중인 지침이 자리를 채워 후보가 실리지 않는 표면 — 운영이 고르는 코드로 그대로 골라 본다(코드 에이전트는 클라이언트가 고른다) */
export async function surfacesWithoutRoom(probe: ArmProbe, candidate: Pick<RsiCandidate, 'surfaces' | 'instruction'>, companions: Companions, modelId: string): Promise<RsiSurface[]> {
    // 대조 시험은 DB 설정 없이 이 모듈을 읽는다 — 조회 모듈은 쓸 때 부른다
    const { selectGuidance } = await import('../../rsi/guidance');
    const full: RsiSurface[] = [];
    for (const surface of candidate.surfaces) {
        const { usage } = await probe.run({ instruction: candidate.instruction, companions, surface, seed: 0, remainingTokens: 0 },
            async (): Promise<unknown> => (surface === 'code_agent' ? probe.clientNotes({ modelId }) : selectGuidance({ userId: '', surface, modelId })));
        if (usage.candidateLeftOut) full.push(surface);
    }
    return full;
}
