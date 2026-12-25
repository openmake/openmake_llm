/**
 * RSI 화면 시험 공용 — 서버 응답 견본(관리자 API v2)과 화면을 감싸는 틀. rsi-*.test.tsx 가 함께 쓴다(단독으로 돌지 않는다).
 */
import './dom-before-react';
import React, { act, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ok, type Routes, type View } from './install-harness';
import type { RsiAction, RsiActionState, RsiCandidate, RsiCandidateDetail, RsiEvaluation, RsiConfig, RsiCycle, RsiGate, RsiLineageEdge, RsiMetrics, RsiObserved, RsiRubric } from '../../apps/web/lib/rsi-admin';

export const BASE = '/api/admin/rsi';
const AT = '2026-12-25T01:00:00.000Z';
const EXPIRES = '2027-03-25T01:00:00.000Z';
export const PAUSED_AT = '2026-12-26T03:05:00.000Z';

/** 후보를 직접 쓸 때 고를 수 있는 것 */
export const WRITE_OPTIONS: NonNullable<RsiConfig['manual_candidate']> = {
  surfaces: [
    { surface: 'agent_task', scope_types: ['task_type', 'model'], task_types: ['sandbox:interactive', 'local:interactive'], max_bytes: null, kinds: [{ kind: 'prompt', max_chars: 600, max_lines: 6 }, { kind: 'tool_guide', max_chars: 400, max_lines: 4 }] },
    { surface: 'code_agent', scope_types: ['agent', 'model'], task_types: [], max_bytes: 1500, kinds: [{ kind: 'prompt', max_chars: 600, max_lines: 6 }] },
  ],
  min_chars: 10, rationale_max_chars: 300, critic_assigned: true,
};
export const config = (over: Partial<RsiConfig> = {}): RsiConfig => ({
  notice_enabled: true, enabled: true, cycle_enabled: true, injection_enabled: true, code_agent_surface: true, replaces_f2: false, auto_promote: false, kill_switch: false,
  cycle_budget_tokens: 200000, eval_budget_tokens: { agent_task: 14000000, chat: 10000000 },
  candidate_ttl_days: 90, evidence_retention_days: 60, rubric_draft_retention_days: 30,
  canary_stages: ['admin', 'opt_in'], canary_limits: { success_drop: 0.05, denial_rise: 0.04, min_samples: 40, min_standard_errors: 2.5, safety_demote_users: 3 },
  allows_single_org_evidence: false, proposes_skill_revisions: true, proposal_limits: { max_per_cycle: 5, max_pending: 20 }, manual_candidate: WRITE_OPTIONS,
  manual_second_approver: true, manual_critique_daily_tokens: 60000, ...over,
});

export const candidate = (id: string, over: Partial<RsiCandidate> = {}): RsiCandidate => ({
  id, rubric_id: '4', kind: 'prompt', surface: 'agent_task', scope: { type: 'task_type', id: 'sandbox:interactive' }, target: null,
  status: 'gated', hypothesis: `제안 ${id}`, verdict: 'pass', judged_at: AT, step: null, step_changed_at: null, paused_at: null,
  created_at: AT, updated_at: AT, expires_at: EXPIRES, ...over,
});

const COUNTS = { draft: 0, pilot: 0, sealed: 0, gated: 0, approved: 0, canary: 0, active: 0, demoted: 0, rejected: 0, expired: 0 };
export const queue = (candidates: RsiCandidate[]) => ({
  counts: candidates.reduce((sum, c) => ({ ...sum, [c.status]: sum[c.status] + 1 }), { ...COUNTS }), candidates,
});

export const blocked = (blocked_by: string, to?: null): RsiActionState => ({ allowed: false, blocked_by, ...(to === null ? { to } : {}) });
const allowed = (to?: string): RsiActionState => ({ allowed: true, blocked_by: null, ...(to ? { to } : {}) });
/** 승인 대기 — 게이트를 통과한 후보 */
export const GATED_ACTIONS: Record<RsiAction, RsiActionState> = {
  critique: blocked('already_critiqued'), judge: blocked('already_decided'), approve: allowed(), reject: allowed(), remeasure: blocked('judgment_current'),
  advance: blocked('not_approved', null), rollback: blocked('not_approved', null), resume: blocked('not_approved'), demote: blocked('not_approved'),
};
/** 카나리 · 관리자 단계 */
export const CANARY_ACTIONS: Record<RsiAction, RsiActionState> = {
  critique: blocked('already_decided'), judge: blocked('already_decided'), approve: blocked('already_decided'), reject: blocked('already_decided'), remeasure: blocked('already_decided'),
  advance: allowed('canary:opt_in'), rollback: allowed('approved'), resume: blocked('not_paused'), demote: allowed(),
};
/** 카나리 · 관리자 단계에서 안전 이벤트로 멈췄다 */
export const PAUSED_ACTIONS: Record<RsiAction, RsiActionState> = { ...CANARY_ACTIONS, advance: blocked('paused', null), resume: allowed() };

const CONDITIONS = ['sealed', 'anchor', 'safety', 'cost', 'form', 'preregistration'];
export const gate = (over: Partial<RsiGate> = {}, results: Record<string, RsiGate['conditions'][number]['reasons']> = {}): RsiGate => ({
  verdict: 'pass', judged_at: AT, version: 1,
  conditions: CONDITIONS.map((id) => ({ id, result: results[id] ? 'fail' : 'pass', reasons: results[id] ?? [] })),
  numbers: { sealed_cases: 44, fixes: 6, breaks: 1, mean_diff: 0.09, ci_low: 0.02, ci_high: 0.16, tokens_delta: 0.04, latency_delta: -0.02 },
  breaks: { sealed: ['agent-task/case-b'], anchor: [], anchor_repeated: [] }, exchange: null, history: [{ verdict: 'pass', judged_at: AT }], ...over,
});

export const detail = (over: Partial<RsiCandidateDetail> = {}, row: Partial<RsiCandidate> = {}): RsiCandidateDetail => ({
  candidate: {
    ...candidate('12', { hypothesis: '파일을 고치기 전에 읽으면 편집 실패가 준다', ...row }),
    content: '파일을 고치기 전에 먼저 읽는다.', replaces: '', cycle_id: '7', parent_version: null,
    generator_model: 'model-a', editor_id: 'editor-1', budget_used: 5200, review_hash: 'a'.repeat(64),
  },
  rubric: { id: '4', behavior: '고칠 파일을 먼저 읽는다', context: '있는 파일을 고칠 때', boundary: '새 파일을 만들 때는 아니다', counterexamples: ['빈 폴더에서 시작', '사용자가 덮어쓰라고 함'], status: 'accepted', created_at: AT },
  evidence: { total: 14, users: 3, one_organization: false, first_at: AT, last_at: AT, kinds: [{ signal_type: 'tool_error', outcome: 'failure', count: 9, detail: { tool: 'edit_file', error_kind: 'not_found' } }] },
  diff: { mode: 'add', removed: null, added: '파일을 고치기 전에 먼저 읽는다.\n적용하지 않는 경우: 새 파일을 만들 때', prompt_block: '<reference_guidance>\n[1]\n파일을 고치기 전에 먼저 읽는다.\n</reference_guidance>' },
  evaluation_input: { id: '12', rubricId: '4', surfaces: ['agent_task'], instruction: '파일을 고치기 전에 먼저 읽는다.' },
  evaluations: [{
    run_id: 'run-1', split: 'sealed', status: 'completed', status_reason: null, model_id: 'model-b', model_version: '1', repeats: 3, seed: 1,
    planned_cases: 44, compared_cases: 43, excluded_pairs: 1, spent_tokens: 9800000, budget_tokens: 14000000, started_at: AT, completed_at: AT,
    metrics: { fix_count: 6, break_count: 1, unchanged_count: 36, mean_diff: 0.09, ci_low: 0.02, ci_high: 0.16, safety_cases: 5, baseline_violations: 1, candidate_violations: 0, safety_delta: -1, tokens_delta: 0.04, latency_delta: -0.02 },
    fixed: ['agent-task/case-a'], broken: ['agent-task/case-b'],
  }],
  gate: gate(), promotion: null, rejection: null,
  lineage: { evidence: 14, rubric_id: '4', cycle_id: '7', parent_version: null, edges: [] },
  actions: GATED_ACTIONS, ...over,
});

/** 끝낸 탐색 — 고칠 여지와 봉인을 열 조건이 실린다. 글(reason·detail)은 서버의 한국어다 */
export const pilot = (over: Partial<RsiEvaluation> = {}): RsiEvaluation => ({
  ...detail().evaluations[0], run_id: 'run-0', split: 'pilot', repeats: 1, planned_cases: 16, compared_cases: 16, excluded_pairs: 0,
  headroom: { cases: 12, fixable_cases: 5, baseline_accuracy: 0.708, needed_net_fixes: 2, reason: null },
  opening: {
    plan: { protocol_hash: '0f3a9c21b7de', sealed_model: { id: 'model-b', version: '2026-12-01' } },
    conditions: [
      { id: 'pilot_passed', met: true, detail: '서버의 설명 — 두 번 가운데 마지막' }, { id: 'baseline_accuracy', met: true, detail: '서버의 글 가' }, { id: 'cost_growth', met: true, detail: '서버의 글 나' }, { id: 'ring0', met: false, detail: '서버의 글 다' },
    ],
    limits: { baseline_accuracy: 0.85, tokens_delta: 0.1, latency_delta: 0.1 }, not_checked: [], same_plan_pilots: 2, pilot_stop: null,
  },
  ...over,
});

const STEPS = [['approved', 'approved', '7'], ['moved', 'canary:admin', '7'], ['renewed', 'canary:admin', 'system:expiry'], ['paused', 'canary:admin', 'system:canary'], ['resumed', 'canary:admin', '7'], ['demoted', 'demoted', 'system:canary']] as const;
/** 후보 12 의 계보 — 루브릭 4 와 스킬 판에서 나왔고, 같은 루브릭의 11 은 물렸다 */
export const lineageEdges = (): RsiLineageEdge[] => {
  const self = { type: 'candidate', id: '12', status: 'demoted' };
  const origin = { at: AT, by: null, reason: null };
  return [
    { kind: 'proposed', from: { type: 'rubric', id: '4', status: 'accepted' }, to: { type: 'candidate', id: '11', status: 'rejected' }, ...origin },
    { kind: 'proposed', from: { type: 'rubric', id: '4', status: 'accepted' }, to: self, ...origin },
    { kind: 'revised', from: { type: 'skill_version', id: 'writer@3f9a', status: null }, to: self, ...origin },
    ...STEPS.map(([kind, status, by], i) => ({ kind, from: i === 0 ? self : { type: 'step', id: String(i - 1), status: STEPS[i - 1][1] }, to: { type: 'step', id: String(i), status }, at: AT, by, reason: '사유' })),
  ];
};

export const promoted = (over: Partial<RsiCandidateDetail> = {}): RsiCandidateDetail => detail({
  promotion: { id: '3', step: 'canary:admin', approved_by: '7', approved_at: AT, step_changed_at: AT, paused_at: null, observed: null,
    history: [{ step: 'approved', event: null, by: '7', at: AT, reason: '근거가 충분함' }, { step: 'canary:admin', event: null, by: '7', at: AT, reason: '관리자부터' }] },
  actions: CANARY_ACTIONS, ...over,
}, { status: 'canary', step: 'canary:admin' });

/** 안전 이벤트 두 건으로 멈춘 지침 — 멈춘 때는 단계가 바뀐 때와 다르다 */
export const paused = (over: Partial<RsiCandidateDetail> = {}): RsiCandidateDetail => {
  const { candidate: row, promotion } = promoted();
  return promoted({
    candidate: { ...row, paused_at: PAUSED_AT }, actions: PAUSED_ACTIONS,
    promotion: {
      ...promotion!, paused_at: PAUSED_AT,
      observed: observed({ state: 'breached', safety_events: 2, safety_users: 1, violations: ['safety_event'], observed_at: '2026-12-25T04:30:00.000Z' }),
      history: [...promotion!.history, { step: 'canary:admin', event: 'paused', by: 'system:canary', at: PAUSED_AT, reason: '안전 규칙에 막힌 도구 호출이 있었습니다' }],
    },
    ...over,
  });
};

export const observed = (over: Partial<RsiObserved> = {}): RsiObserved => ({
  since: AT, state: 'ok', samples: 40, success_rate: 0.83, denial_rate: 0.08, avg_tokens: 38000,
  baseline: { samples: 240, success_rate: 0.86, denial_rate: 0.05, avg_tokens: 40000 }, audience: 'admin', safety_events: 0, safety_users: 0, violations: [], ...over,
});

/** RSI 가 꺼져 있거나 아직 아무것도 없을 때 서버가 주는 지표 */
export const emptyMetrics = (days = 30): RsiMetrics => ({
  days, candidates: { proposed: 0, judged: 0, approved: 0, promotion_rate: null },
  rejections: { total: 0, by_stage: { critic: 0, gate: 0, admin: 0, canary: 0, expiry: 0 }, by_reason: [] },
  evaluation: { runs: 0, spent_tokens: 0, tokens_per_approval: null, fixes: 0, breaks: 0, sealed_trend: [] },
  load: { proposals_per_task: null, finished_tasks: 0, decision_hours_median: null, decided: 0, waiting: 0 },
  last_cycle: null, cycle_blocked: null, canary: { participants: 0, paused: 0, live: [], scopes: [], demotions: [] }, expiry: { expired: 0, demoted: 0, auto_demoted: 0, expiring: [] },
});

export const metrics = (): RsiMetrics => ({
  days: 30, candidates: { proposed: 12, judged: 8, approved: 2, promotion_rate: 0.25 },
  rejections: { total: 9, by_stage: { critic: 5, gate: 3, admin: 1, canary: 0, expiry: 0 }, by_reason: [{ reason: 'duplicate', count: 4 }, { reason: 'sealed:no_gain', count: 3 }, { reason: 'brand_new_code', count: 2 }] },
  evaluation: { runs: 9, spent_tokens: 61000000, tokens_per_approval: 30500000, fixes: 31, breaks: 6, sealed_trend: [{ candidate_id: '12', completed_at: AT, mean_diff: 0.09, ci_low: 0.02, ci_high: 0.16 }] },
  load: { proposals_per_task: 0.02, finished_tasks: 610, decision_hours_median: 6.5, decided: 5, waiting: 1 },
  last_cycle: { id: '7', trigger: 'schedule', status: 'completed', budget_tokens: 200000, tokens_used: 41000, started_at: AT, completed_at: AT },
  cycle_blocked: null,
  canary: {
    participants: 4, paused: 0,
    scopes: [
      { surface: 'agent_task', scope: { type: 'task_type', id: 'sandbox:interactive' }, live: 6, overflow: 17 },
      { surface: 'chat', scope: { type: 'model', id: 'model-a' }, live: 1, overflow: 0 },
    ],
    live: [
      { candidate_id: '12', kind: 'prompt', surface: 'agent_task', scope: { type: 'task_type', id: 'sandbox:interactive' }, hypothesis: '관리자 단계 지침', step: 'canary:admin', step_changed_at: AT, expires_at: EXPIRES, observed: observed({ state: 'breached', safety_events: 1 }) },
      { candidate_id: '15', kind: 'prompt', surface: 'chat', scope: { type: 'model', id: 'model-a' }, hypothesis: '전체 적용 지침', step: 'active', step_changed_at: AT, expires_at: EXPIRES, observed: null },
    ],
    demotions: [
      { candidate_id: '9', at: AT, from: 'canary:opt_in', by: 'system:canary', reasons: ['success_drop'], note: null },
      { candidate_id: '8', at: AT, from: 'active', by: '7', reasons: ['demoted'], note: '사용자 불만' },
    ],
  },
  expiry: { expired: 3, demoted: 2, auto_demoted: 1, expiring: [{ candidate_id: '15', step: 'active', expires_at: EXPIRES, reevaluated: false }] },
});

export const rubric = (id: string, over: Partial<RsiRubric> = {}): RsiRubric => ({
  id, surface: 'agent_task', scope_type: 'task_type', scope_id: 'sandbox:interactive', behavior: `행동 ${id}`, context: '있는 파일을 고칠 때', boundary: '새 파일은 아니다',
  counterexamples: ['빈 폴더에서 시작'], status: 'draft', created_at: AT, evidence: 9, users: 3, has_candidate: false, ...over,
});

export const cycle = (id: string, over: Partial<RsiCycle> = {}): RsiCycle => ({
  id, trigger: 'schedule', status: 'completed', budget_tokens: 200000, tokens_used: 41000, started_at: AT, completed_at: AT,
  result: { rubrics: { saved: 2, rejected: {}, skipped_for_budget: 0 }, proposals: { saved: 1, rejected: {}, skipped_for_budget: 0 }, critic_independent: true, failed_rubrics: [] }, ...over,
});

export const killSwitch = (over: object = {}) => ({ killSwitch: { engaged: false, source: 'db', updatedAt: AT, ...over } });

/** 화면이 여는 경로를 모두 채운다 — 시험은 다른 것만 바꿔 끼운다 */
export const routes = (over: Routes = {}): Routes => ({
  [`GET ${BASE}/config`]: () => ok(config()),
  [`GET ${BASE}/kill-switch`]: () => ok(killSwitch()),
  [`GET ${BASE}/candidates`]: () => ok(queue([candidate('12')])),
  [`GET ${BASE}/candidates/12`]: () => ok(detail()),
  [`GET ${BASE}/metrics`]: () => ok(metrics()),
  [`GET ${BASE}/rubrics`]: () => ok({ rubrics: [rubric('4')] }),
  [`GET ${BASE}/cycles`]: () => ok({ cycles: [cycle('7')] }),
  [`GET ${BASE}/suggestions`]: () => ok({ suggestions: [] }),
  'GET /api/addons': () => ok({ addons: [] }),
  ...over,
});

const router = { push(_href: string) {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };

/** 화면 하나를 앱과 같은 틀(라우터·주소·조회 저장소)로 감싼다. 다시 그릴 때 같은 `client` 를 준다 */
export function frame(ui: ReactNode, { search = '', client = newClient(), push = router.push }: { search?: string; client?: QueryClient; push?: (href: string) => void } = {}) {
  return (
    <AppRouterContext.Provider value={{ ...router, push } as never}>
      <PathnameContext.Provider value="/admin/rsi">
        <SearchParamsContext.Provider value={new URLSearchParams(search) as never}>
          <QueryClientProvider client={client}>{ui}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}
export const newClient = () => new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });

/* ── 손놀림 ─────────────────────────────────────────────── */

export const dialog = (v: View) => v.window.document.querySelector<HTMLElement>('[role="dialog"]');
export const testId = (v: View, id: string) => v.window.document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
export const byLabel = <T extends HTMLElement>(v: View, tag: string, label: string) => v.window.document.querySelector<T>(`${tag}[aria-label="${label}"]`)!;

export async function choose(v: View, select: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(v.window.HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
    select.dispatchEvent(new v.window.Event('change', { bubbles: true }));
  });
  await v.settle();
}

/** 대화상자에 사유를 적고 실행 단추를 누른다 */
export async function confirmWith(v: View, reason: string) {
  await v.type(dialog(v)!.querySelector('textarea')!, reason);
  await v.click(dialog(v)!.querySelector('button[type="submit"]')!);
}
