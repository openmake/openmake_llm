/**
 * 봉인을 열기 직전의 사전 등록(docs/rsi/protocol.md 7절) — 무엇을 어떤 조건으로 잴지 후보 표에 묶어 남긴다.
 *
 * 승격 게이트는 등록이 없거나, 봉인보다 늦거나, 평가 기록과 다르면 후보를 물린다. 그런 봉인은 닳기만 하므로 여기서 먼저 막는다.
 * 등록은 후보마다 한 번이고 고칠 수 없다. 같은 조건으로 이어서 돌리는 것(앵커만 남음, 재지 못한 봉인, 모델군의 다음 모델)은 있던 등록을 쓴다.
 *
 * @module evaluation/rsi/preregistration
 */
import { isDeepStrictEqual } from 'util';
import { RSI_GATE } from '../../config/rsi-gate';
import { JUDGEABLE_STATUSES } from '../../rsi/candidate-types';
import type { Preregistration } from '../../rsi/gate';
import type { RsiCandidate } from './candidate';
import { planHash, type EvaluationDeps, type EvaluationPlan } from './staged-evaluation';

export type RegisteredTerms = Omit<Preregistration, 'candidateHash' | 'registeredAt'>;

/** 후보 표에 있는 글 — 평가가 재려는 것과 같아야 한다 */
interface StoredCandidate { rubricId: string; surface: string; content: string }

export interface RegistrationStore {
    candidates: { getForGate(id: string): Promise<StoredCandidate | null> };
    gate: {
        register(candidateId: string, terms: RegisteredTerms, registeredBy: 'admin' | 'scheduler'): Promise<boolean>;
        getRegistration(candidateId: string): Promise<Preregistration | null>;
    };
}

/** PURE: 계획 → 등록할 조건. 임계값은 게이트의 기본값이다. 모델군을 등록한 계획에서도 게이트가 보는 것은 계획의 봉인 모델 하나다 */
export function registrationTerms(plan: EvaluationPlan): RegisteredTerms {
    if (!plan.ring0Hash) throw new Error('Ring 0 매니페스트의 해시가 계획에 없다 — 등록할 수 없어 봉인을 열지 않는다');
    return {
        protocolHash: planHash(plan), splitManifestHash: plan.splitManifestHash,
        baselinePromptHash: plan.baselinePromptHash, candidatePromptHash: plan.candidatePromptHash,
        modelId: plan.holdout.model.id, modelVersion: plan.holdout.model.version, seed: plan.seed, repeats: plan.holdout.repeats, ring0Hash: plan.ring0Hash,
        thresholds: {
            margin: RSI_GATE.MARGIN, anchorMargin: RSI_GATE.MAX_ANCHOR_MARGIN, minSealedCases: RSI_GATE.MIN_SEALED_CASES,
            maxTokensDelta: RSI_GATE.MAX_TOKENS_DELTA, maxLatencyDelta: RSI_GATE.MAX_LATENCY_DELTA,
        },
    };
}

/** PURE: 재려는 후보가 후보 표의 것과 같은가 — 다르면 이유 */
export function storedCandidateMismatch(candidate: RsiCandidate, stored: StoredCandidate | null): string | null {
    if (!stored) return `후보 표에 없는 후보다(${candidate.id}) — 게이트가 판정할 수 없다`;
    if (stored.content !== candidate.instruction) return '후보 표의 글과 재려는 글이 다르다';
    if (!(candidate.surfaces as readonly string[]).includes(stored.surface)) return `후보 표의 표면(${stored.surface})을 재지 않는다`;
    // 봉인을 연 횟수는 루브릭으로 센다 — 다르게 적으면 상한을 피할 수 있다
    if (stored.rubricId !== candidate.rubricId) return `후보 표의 루브릭(${stored.rubricId})과 다르다`;
    return null;
}

const DECIDED = '이미 결정된 후보라 사전 등록할 수 없다';

/** 후보 표의 id 는 정수다 — 다른 모양이면 찾지 않는다 */
export const isTableId = (id: string): boolean => /^\d+$/.test(id);

/** PURE: 이미 등록한 조건과 다른가 — 임계값은 견주지 않는다. 더 엄하게 등록해 둔 것일 수 있고, 느슨한지는 게이트가 본다 */
function registrationConflict(existing: Preregistration, terms: RegisteredTerms): string | null {
    const differs = (Object.keys(terms) as Array<keyof RegisteredTerms>).filter((k) => k !== 'thresholds' && !isDeepStrictEqual(existing[k], terms[k]));
    return differs.length ? `이미 등록한 조건과 다르다(${differs.join(', ')}) — 등록은 고칠 수 없다. 봉인을 열지 않는다. 조건을 바꾸려면 새 후보로 등록해야 한다` : null;
}

export function createPreregistration(store: RegistrationStore, registeredBy: 'admin' | 'scheduler'): EvaluationDeps['preregister'] {
    return async (candidate, plan) => {
        const terms = registrationTerms(plan);
        const mismatch = storedCandidateMismatch(candidate, isTableId(candidate.id) ? await store.candidates.getForGate(candidate.id) : null);
        if (mismatch) throw new Error(`${mismatch} — 봉인을 열지 않는다`);
        if (await store.gate.register(candidate.id, terms, registeredBy)) return;
        const existing = await store.gate.getRegistration(candidate.id);
        if (!existing) throw new Error(`${DECIDED} — 봉인을 열지 않는다`);
        const conflict = registrationConflict(existing, terms);
        if (conflict) throw new Error(conflict);
    };
}

/** 지금 이 계획으로 등록할 수 있나(또는 같은 조건으로 이미 등록돼 있나) — 없으면 이유. 등록하지는 않는다 */
export async function registrationRefusal(
    candidate: RsiCandidate, plan: EvaluationPlan, store: { candidates: { getForGate(id: string): Promise<(StoredCandidate & { status: string }) | null> }; gate: Pick<RegistrationStore['gate'], 'getRegistration'> },
): Promise<string | null> {
    const terms = registrationTerms(plan);
    const stored = isTableId(candidate.id) ? await store.candidates.getForGate(candidate.id) : null;
    const mismatch = storedCandidateMismatch(candidate, stored);
    if (mismatch || !stored) return mismatch;
    const existing = await store.gate.getRegistration(candidate.id);
    if (existing) return registrationConflict(existing, terms);
    return (JUDGEABLE_STATUSES as readonly string[]).includes(stored.status) ? null : `${DECIDED}(${stored.status})`;
}
