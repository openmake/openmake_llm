/**
 * RSI 관리자 계약 — 값 목록이 코드와 같은지, 라우터의 새 경로가 모두 계약에 있는지. 응답 모양은 rsi/__tests__/rsi-admin.db.test.ts 가 실제 응답으로 견준다.
 */
import { RSI_ADMIN_LIST_MAX, RSI_CANARY_STAGE_ORDER, RSI_PROPOSAL, RSI_REASON_MAX_CHARS, RSI_REVIEW } from '../../config/rsi';
import { REJECTION_STAGES } from '../../data/repositories/rsi-rejection-repository';
import { PILOT_STOP_CODES } from '../../evaluation/rsi/pilot-stop';
import rsiAdminRouter from '../../routes/rsi-admin.routes';
import type { CanaryViolation } from '../../rsi/canary-rules';
import { CANDIDATE_KINDS, CANDIDATE_STATUSES } from '../../rsi/candidate-types';
import { BLOCKED_BY } from '../../rsi/conflict';
import { EVIDENCE_SURFACES } from '../../rsi/evidence-types';
import { GATE_CONDITIONS } from '../../rsi/gate';
import { RSI_EVENT_KINDS } from '../../rsi/events';
import { LINEAGE_KINDS, LINEAGE_NODES } from '../../rsi/lineage';
import { MANUAL_KINDS, MANUAL_SCOPE_TYPES } from '../../rsi/manual';
import { nextStep, stepName, type PromotionStep } from '../../rsi/promotion';
import { CANDIDATE_ORIGINS } from '../../rsi/review';
import { SUGGESTION_KINDS, SUGGESTION_REASONS, SUGGESTION_STATUSES } from '../../rsi/sleep-rules';
import { rsiAdminPaths, SWAGGER_RSI_ADMIN } from '../../swagger/paths-rsi-admin';

it('값 목록과 상한은 코드의 것과 같다', () => {
    const steps: string[] = [];
    for (let step: PromotionStep | null = { stage: 'approved', canaryStage: null }; step; step = nextStep(step, RSI_CANARY_STAGE_ORDER)) steps.push(stepName(step));
    expect(SWAGGER_RSI_ADMIN).toMatchObject({
        pilotStopCodes: PILOT_STOP_CODES,
        kinds: [...CANDIDATE_KINDS], surfaces: [...EVIDENCE_SURFACES], statuses: [...CANDIDATE_STATUSES], steps: [...steps, 'demoted'], conditions: [...GATE_CONDITIONS],
        rejectionStages: [...REJECTION_STAGES], canaryViolations: ['safety_event', 'success_drop', 'denial_rise', 'tokens_rise'] satisfies CanaryViolation[],
        lineageNodes: [...LINEAGE_NODES], lineageKinds: [...LINEAGE_KINDS], blockedBy: [...BLOCKED_BY],
        eventKinds: [...RSI_EVENT_KINDS],
        suggestionKinds: [...SUGGESTION_KINDS], suggestionStatuses: [...SUGGESTION_STATUSES], suggestionReasons: [...SUGGESTION_REASONS],
        origins: [...CANDIDATE_ORIGINS], manualKinds: [...MANUAL_KINDS], manualScopeTypes: [...MANUAL_SCOPE_TYPES],
        textMinChars: RSI_PROPOSAL.FIELD_MIN_CHARS, textMaxChars: Math.max(...MANUAL_KINDS.map((k) => RSI_PROPOSAL.CONTENT_MAX_CHARS[k])), rationaleMaxChars: RSI_PROPOSAL.HYPOTHESIS_MAX_CHARS,
        listMax: RSI_ADMIN_LIST_MAX, reasonMaxChars: RSI_REASON_MAX_CHARS, metricsMaxDays: RSI_REVIEW.METRICS_MAX_DAYS,
    });
});

it('라우터의 경로는 계약에 있거나, 싣지 않는 것으로 적혀 있다', () => {
    // 관리자 화면이 쓰지 않거나 형식이 다른 옛 경로
    const NOT_IN_CONTRACT = ['get /kill-switch', 'post /kill-switch', 'get /evidence/coverage', 'post /rubrics/{id}/review', 'get /rejections'];
    const layers = (rsiAdminRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack;
    const routes = layers.flatMap(({ route }) => (route ? Object.keys(route.methods).map((m) => `${m} ${route.path.replace(/:(\w+)/g, '{$1}')}`) : []));
    const documented = Object.entries(rsiAdminPaths).flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m} ${path.replace('/api/admin/rsi', '')}`));
    expect([...documented, ...NOT_IN_CONTRACT].sort()).toEqual(routes.sort());
});
