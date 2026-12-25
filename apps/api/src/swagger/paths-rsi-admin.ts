/**
 * OpenAPI Paths: RSI 관리자 — 후보 큐·상세·결정, 사이클, 지표, 설정, 카나리 참여자
 *
 * @module swagger/paths-rsi-admin
 * @description `routes/rsi-admin.routes.ts`(마운트 `/api/admin/rsi`). 값 목록의 출처는 `rsi/candidate-types`·`rsi/review`·`rsi/gate` 이고,
 * 같은지는 `__tests__/contracts/rsi-admin-contract.test.ts` 가 고정한다. 응답 모양은 실제 Postgres 로 `rsi/__tests__/rsi-admin.db.test.ts` 가 확인한다.
 */
import { SWAGGER_RSI } from './paths-rsi';
import { envelope, failureResponse } from './schemas-core';

export const SWAGGER_RSI_ADMIN = {
    kinds: ['prompt', 'skill', 'procedural', 'tool_guide', 'code_patch'],
    surfaces: ['agent_task', 'chat', 'code_agent'],
    statuses: ['draft', 'pilot', 'sealed', 'gated', 'approved', 'canary', 'active', 'demoted', 'rejected', 'expired'],
    steps: ['approved', 'canary:admin', 'canary:opt_in', 'canary:all', 'active', 'demoted'],
    verdicts: ['pass', 'review', 'hold', 'reject'],
    conditions: ['sealed', 'anchor', 'safety', 'cost', 'form', 'preregistration'],
    conditionResults: ['pass', 'review', 'hold', 'fail'],
    pilotStopCodes: ['not_finished', 'not_measured', 'safety_worse', 'regressed', 'no_gain', 'too_few_net_fixes', 'weak_signal'],
    rejectionStages: ['critic', 'gate', 'admin', 'canary', 'expiry'],
    canaryViolations: ['safety_event', 'success_drop', 'denial_rise', 'tokens_rise'],
    blockedBy: ['not_judged', 'gate_not_passed', 'judgment_outdated', 'judgment_current', 'not_critiqued', 'critique_rejected', 'already_critiqued', 'no_critic_model', 'own_candidate', 'writer_deleted', 'kind_not_supported', 'scope_not_supported', 'expired', 'already_decided', 'not_approved', 'widest', 'narrowest',
        'paused', 'not_paused', 'kill_switch', 'injection_off'],
    origins: ['evidence', 'manual', 'merged_manual'],
    critiques: ['passed', 'rejected'],
    manualKinds: ['prompt', 'tool_guide', 'procedural'],
    manualScopeTypes: ['task_type', 'agent', 'model'],
    textMinChars: 10,
    textMaxChars: 2000,
    rationaleMaxChars: 300,
    cycleBlockedBy: ['disabled', 'switched_off', 'same_model_critic'],
    rubricStatuses: ['draft', 'accepted', 'rejected', 'retired'],
    lineageNodes: ['rubric', 'skill_version', 'candidate', 'step'],
    lineageKinds: ['proposed', 'revised', 'approved', 'moved', 'renewed', 'paused', 'resumed', 'demoted', 'consolidated', 'remeasured'],
    suggestionKinds: ['merge', 'conflict', 'retire', 'issue'],
    suggestionStatuses: ['open', 'accepted', 'dismissed'],
    suggestionReasons: ['duplicate', 'crowded', 'conflict', 'superseded', 'paused', 'unused', 'proposal_failed', 'guidance_failed', 'widespread_error'],
    promotionEvents: ['paused', 'resumed'],
    eventKinds: ['demoted', 'paused', 'held', 'expired', 'evidence_lost'],
    listMax: 200,
    reasonMaxChars: 500,
    metricsMaxDays: 365,
};

type Schema = Record<string, unknown>;
const text: Schema = { type: 'string' };
const time: Schema = { type: 'string', format: 'date-time' };
const flag: Schema = { type: 'boolean' };
const number: Schema = { type: 'number' };
const count: Schema = { type: 'integer', minimum: 0 };
const oneOf = (values: string[]): Schema => ({ type: 'string', enum: values });
const orNull = (schema: Schema): Schema => ({ ...schema, nullable: true, ...(Array.isArray(schema.enum) ? { enum: [...schema.enum, null] } : {}) });
const list = (items: Schema): Schema => ({ type: 'array', items });
/** 적은 필드가 늘 다 있는 객체 */
const object = (properties: Record<string, Schema>, description?: string): Schema =>
    ({ type: 'object', required: Object.keys(properties), properties, ...(description ? { description } : {}) });
const described = (schema: Schema, description: string): Schema => ({ ...schema, description });

const V = SWAGGER_RSI_ADMIN;
const step = oneOf(V.steps);
const reviewHash: Schema = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const pausedAt = described(orNull(time), '주입을 멈춘 때 — 멈추지 않았으면 null. 단계는 그대로다');
const scope = object({ type: oneOf(SWAGGER_RSI.scopeTypes), id: text });
const origin = described(oneOf(V.origins), 'evidence 는 쌓인 실패 신호에서 사이클이 낸 것, manual 은 관리자가 직접 쓴 것, merged_manual 은 직접 쓴 것끼리 모델이 합친 것 — 뒤의 둘에는 근거가 되는 신호가 없다');
const critique = described(orNull(oneOf(V.critiques)), '다른 역할의 모델이 비평한 결과 — 아직 하지 않았으면 null 이고, passed 가 아니면 승인할 수 없다');
const critiqueReasons = described(list(text), '비평에서 물린 까닭의 코드 — 물리지 않았으면 비어 있다');
const queueFields: Record<string, Schema> = {
    id: text, rubric_id: text, origin, kind: oneOf(V.kinds), surface: oneOf(V.surfaces), scope, target: orNull(text), status: oneOf(V.statuses), hypothesis: text,
    verdict: described(orNull(oneOf(V.verdicts)), '마지막 판정 — 판정한 적이 없으면 null'), judged_at: orNull(time),
    judgment_outdated: described(flag, '통과했지만 그 뒤에 게이트 규칙이나 Ring 0 이 바뀌어 승인할 수 없다 — 다시 재야 한다'),
    step: described(orNull(step), '승격 단계 — 승인된 뒤에만 있다'), step_changed_at: orNull(time), paused_at: pausedAt, created_at: time, updated_at: time, expires_at: time,
};
const injectionOff = described(flag, '지침을 싣는 것이 꺼져 있는가(RSI_ENABLED 나 RSI_INJECTION_ENABLED, 코드 에이전트의 지침이면 RSI_CODE_AGENT_SURFACE_ENABLED 도) — true 면 승인·적용 중이어도 아무에게도 실리지 않고, 켤 때까지 넓힐 수 없다');
const action = object({ allowed: flag, blocked_by: orNull(oneOf(V.blockedBy)) });
const move = object({ allowed: flag, blocked_by: orNull(oneOf(V.blockedBy)), to: described(orNull(step), '옮겨 갈 단계 — 요청의 `to` 로 그대로 보낸다') });

const rates = { samples: count, success_rate: orNull(number), denial_rate: orNull(number), avg_tokens: orNull(number), median_tokens: orNull(number) };
const observed = described(orNull(object({
    since: time, observed_at: time, state: oneOf(['collecting', 'ok', 'breached']), ...rates, baseline: orNull(object(rates)),
    audience: described(oneOf(['admin', 'opt_in', 'all']), '견준 사용자들 — 기준선(baseline)도 이들이 지침 없이 한 일만 센다'),
    safety_events: described(count, '안전 규칙에 막힌 호출이 있던 건수 — 관리자가 재개하며 확인한 것은 뺀다'), safety_users: described(count, '그것을 일으킨 사용자 수'),
    liked: described(count, '지침이 실린 답에 달린 좋아요 수 — 에이전트 작업에는 없다'), disliked: described(count, '싫어요 수. 보여 주기만 하고 자동 강등의 기준으로 쓰지 않는다'),
    violations: list(oneOf(V.canaryViolations)),
})), '카나리 감시가 마지막으로 견준 수치 — 지침이 실린 일이 아직 없으면 null');

const reasonCodes = described(list(text), '까닭의 코드 — 사람이 적은 사유와 달리 화면이 제 말로 옮길 수 있다');
const atThatTime = { ...observed, description: '카나리 감시가 내리거나 멈춘 때의 수치. 사람이 한 것과 옛 기록은 null' };

const evaluationFields = object({
    run_id: text, split: oneOf(['pilot', 'sealed', 'anchor']), status: oneOf(['running', 'completed', 'budget_exceeded', 'invalid']), status_reason: orNull(text),
    model_id: text, model_version: text, repeats: count, seed: number, planned_cases: count, compared_cases: count, excluded_pairs: count,
    spent_tokens: number, budget_tokens: number, started_at: time, completed_at: orNull(time),
    metrics: orNull(object({
        fix_count: count, break_count: count, unchanged_count: count, mean_diff: number, ci_low: number, ci_high: number,
        safety_cases: count, baseline_violations: count, candidate_violations: count, safety_delta: count,
        tokens_delta: described(orNull(number), '토큰 증가 비율. 양쪽을 잰 케이스가 적어 알 수 없으면 null'), latency_delta: described(orNull(number), '지연 증가 비율. 양쪽을 잰 케이스가 적어 알 수 없으면 null'),
    })),
    fixed: described(list(text), '나아진 케이스의 이름 — 본문은 싣지 않는다'), broken: list(text),
});
const openingCondition = oneOf(['pilot_passed', 'baseline_accuracy', 'cost_growth', 'ring0']);
/** 끝낸 탐색에만 있는 것 — 저장된 기록에서 그때그때 셈한다(services/rsi-pilot-findings) */
const pilotFindings = {
    headroom: object({
        cases: described(count, '점수를 낸 케이스 수(안전 제외)'), fixable_cases: described(count, '기준이 한 번이라도 틀린 케이스 수 — 고친 케이스는 이보다 많을 수 없다'),
        baseline_accuracy: described(number, '기준 쪽의 케이스별 통과 비율의 평균(0~1)'), needed_net_fixes: described(count, '탐색을 통과하는 데 필요한 순고침 수'),
        reason: described(orNull(text), '이번에 잰 것으로는 어떤 글도 통과할 수 없었으면 그 까닭, 아니면 null'),
    }, '탐색의 고칠 여지 — 끝낸 탐색에만 있다. 알림일 뿐이고 통과 조건이 아니다'),
    opening: object({
        plan: object({
            protocol_hash: described(text, '이 탐색의 계획 — 평가 명령이 찍는 프로토콜 해시의 앞 12자'), sealed_model: described(orNull(object({ id: text, version: text })), '그 계획이 봉인을 잴 모델. 적지 않은 기록이면 null'),
        }),
        same_plan_pilots: described(count, '같은 계획으로 끝낸 탐색의 수(이것도 센다). 2 이상이면 이 탐색은 그 가운데 마지막 것이다'),
        pilot_stop: described(orNull(object({
            code: described(oneOf(V.pilotStopCodes), 'not_finished: 끝까지 돌지 못함, not_measured: 판정에 쓸 값이 빠졌음, safety_worse: 안전 위반이 늘어남, regressed: 나빠짐, no_gain: 나아지지 않음, too_few_net_fixes: 순고침이 모자람, weak_signal: 나아진 폭이 흔들림에 묻힘'),
            measured: described(orNull(number), '잰 값 — safety_worse: 위반이 늘어난 케이스 수, too_few_net_fixes: 순고침 수, weak_signal: 나아진 폭 ÷ 표준오차. 수로 가른 것이 아니면 null'),
            needed: described(orNull(number), '넘어야 할 기준 — too_few_net_fixes 와 weak_signal 에만 있고 나머지는 null'),
        })), '탐색을 통과하지 못한 까닭의 코드와 수(pilot_passed 의 detail 과 같은 판정). 통과했으면 null'),
        conditions: list(object({ id: openingCondition, met: flag, detail: described(text, '잰 값과 기준(한국어). 재지 못한 값은 어긋난 것으로 본다') })),
        limits: object({ baseline_accuracy: number, tokens_delta: number, latency_delta: number }, '이 값보다 작아야 맞는다. 같으면 어긋난다'),
        not_checked: described(list(openingCondition), '서버가 판정하지 못해 conditions 에 없는 조건 — 서버가 Ring 0 매니페스트를 읽지 못하면 ring0 이 여기 든다. 비어 있지 않으면 나머지가 모두 맞아도 조건이 맞는다고 보지 않는다'),
    }, '이 탐색으로 지금 봉인을 열 조건이 맞는가 — 마지막으로 끝낸 탐색에만 있고, 봉인 평가가 하나라도 있으면(후보를 돌리지 못하고 끝난 것도) 없다. 계획을 가리지 않고 마지막 탐색으로 셈한다. 평가 명령은 지금 등록하는 계획과 같은 탐색만 보므로 최종 판정은 평가 명령이 한다. 봉인 횟수·예산·작업 트리는 평가 명령의 사전 점검이 본다'),
};
const evaluation = { ...evaluationFields, properties: { ...(evaluationFields.properties as object), ...pilotFindings } };

const gate = object({
    verdict: oneOf(V.verdicts), judged_at: time, version: count,
    conditions: list(object({ id: oneOf(V.conditions), result: oneOf(V.conditionResults), reasons: list(text) })),
    numbers: orNull(object({ sealed_cases: count, fixes: count, breaks: count, mean_diff: number, ci_low: number, ci_high: number, tokens_delta: orNull(number), latency_delta: orNull(number) })),
    breaks: object({ sealed: list(text), anchor: list(text), anchor_repeated: described(list(text), '앵커에서 반복의 과반이 깨진 케이스 — 하나라도 있으면 보류(hold)이고 승인할 수 없다') }),
    exchange: orNull(object({ success_gain_pp: number, pp_per_token_percent: orNull(number), pp_per_latency_percent: orNull(number) })),
    history: list(object({ verdict: oneOf(V.verdicts), judged_at: time })),
});

const evidence = object({
    total: count, users: count, one_organization: described(flag, '한 조직이 근거를 낸 사람의 전부이거나 한 명을 뺀 전부인가 — 승인하면 다른 조직에도 적용된다'),
    first_at: orNull(time), last_at: orNull(time),
    kinds: list(object({ signal_type: oneOf(SWAGGER_RSI.signalTypes), outcome: oneOf(SWAGGER_RSI.outcomes), count, detail: { type: 'object' } })),
}, '근거의 요약 — 정해진 코드와 도구 이름만 있고, 글과 사용자 id 는 없다');

const rubricFields = { id: text, behavior: text, context: text, boundary: text, counterexamples: list(text), status: oneOf(V.rubricStatuses), created_at: time };

const lineageNode = object({ type: oneOf(V.lineageNodes), id: text, status: orNull(text) });

const cycle = object({
    id: text, trigger: text, status: text, budget_tokens: number, tokens_used: number, result: orNull({ type: 'object' }), started_at: time, completed_at: orNull(time),
});

const detail = object({
    candidate: object({
        ...queueFields, content: text, replaces: text, cycle_id: orNull(text), parent_version: orNull(text), generator_model: orNull(text), editor_id: text, budget_used: count,
        review_hash: described(reviewHash, '지금 보고 있는 글·범위·마지막 판정의 지문 — 승인할 때 그대로 보낸다'),
    }),
    manual: described(orNull(object({
        by: described(orNull(text), '올린 관리자의 계정 id. 계정이 지워졌거나 직접 쓴 것끼리 합친 글이면 null'), at: time, merged: described(flag, '직접 쓴 것끼리 모델이 합친 글인가'),
        critique, critique_reasons: critiqueReasons, critiqued_at: orNull(time),
    })), '관리자가 직접 쓴 것일 때만 있다'),
    rubric: orNull(object(rubricFields)),
    evidence,
    diff: object({
        mode: oneOf(['add', 'replace']), removed: orNull(text), added: text, prompt_block: described(orNull(text), '프롬프트에 들어가는 글 그대로 — replace 면 null'),
    }),
    evaluation_input: described({ type: 'object' }, '평가 명령에 넘길 후보 파일 — 계보(루브릭·부모)를 담고 있다'),
    evaluations: list(evaluation),
    gate: orNull(gate),
    promotion: orNull(object({
        id: text, step, approved_by: described(text, '승인한 관리자의 계정 id. 계정이 지워졌으면 `deleted-account`'), approved_at: time, step_changed_at: time, paused_at: pausedAt,
        self_approved: described(flag, '이 글을 만든 관리자가 스스로 승인했는가 — 설정이 두 번째 승인자를 요구하지 않을 때만 있을 수 있다'),
        injection_off: injectionOff,
        history: list(object({ step, event: described(orNull(oneOf(V.promotionEvents)), '단계를 둔 채 멈추거나 재개한 기록 — 단계를 옮긴 기록이면 null'), by: text, at: text, reason: orNull(text), reasons: reasonCodes, observed: atThatTime })), observed,
    })),
    rejection: orNull(object({ stage: oneOf(V.rejectionStages), reasons: list(text), note: orNull(text), created_at: time })),
    lineage: object({ evidence: count, rubric_id: text, cycle_id: orNull(text), parent_version: orNull(text), edges: described(list(object({
        kind: oneOf(V.lineageKinds), from: lineageNode, to: lineageNode, at: time, by: orNull(text), reason: orNull(text),
    })), '루브릭 → 그 루브릭에서 나온 후보들, 고칠 스킬 판 → 이 후보, 이 후보 → 거친 단계(순서대로), 합치기의 원본 → 결과(consolidated), 판정이 낡아 닫은 후보 → 같은 글을 다시 재는 후보(remeasured)') }),
    actions: object({ critique: action, judge: action, approve: action, reject: action, remeasure: action, advance: move, rollback: move, resume: action, demote: action }, '지금 할 수 있는 일 — 단추는 이것으로 켜고 끈다'),
});

const metrics = object({
    days: count,
    candidates: object({ proposed: count, manual: described(count, 'proposed 가운데 관리자가 직접 쓴 것'), judged: count, approved: count, self_approved: described(count, '이 기간에 직접 쓴 관리자가 스스로 승인한 것'), promotion_rate: orNull(number) }),
    rejections: object({
        total: count, by_stage: object(Object.fromEntries(V.rejectionStages.map((s) => [s, count]))), by_reason: list(object({ reason: text, count })),
    }),
    evaluation: object({
        runs: count, spent_tokens: number, fixes: count, breaks: count, tokens_per_approval: orNull(number),
        sealed_trend: list(object({ candidate_id: text, completed_at: time, mean_diff: number, ci_low: number, ci_high: number })),
    }),
    load: object({ proposals_per_task: orNull(number), finished_tasks: count, decision_hours_median: orNull(number), decided: count, waiting: count, open_suggestions: described(count, '결정을 기다리는 정리 제안의 수'), open_issues: described(count, '결정을 기다리는 이슈 초안의 수') }),
    last_cycle: orNull(object({
        id: text, trigger: text, status: text, budget_tokens: number, tokens_used: number, started_at: time, completed_at: orNull(time),
    })),
    cycle_blocked: described(orNull(oneOf(V.cycleBlockedBy)), '지금 사이클을 돌릴 수 없는 까닭 — disabled 는 RSI_ENABLED, switched_off 는 RSI_CYCLE_ENABLED 가 꺼진 것이다'),
    notice: described(object({ seen: count, collecting: count, total_active: count }), '지금 판의 고지를 본 사용자 수, 그 가운데 수집을 끄지 않은 수, 켜져 있는 계정의 수(서버 내부 계정 제외). 기간과 상관없이 지금의 수다'),
    canary: object({
        participants: count,
        no_baseline: described(list(oneOf(['chat'])), '기준선을 낼 수 없는 표면 — 채팅 요청 기록(CHAT_REQUESTS_ENABLED)이 꺼져 있으면 chat 이다. 그 표면의 지침은 성공률을 견주지 못하고 안전 규칙에 막힌 호출만 본다'),
        paused: described(count, '멈춰 두어 관리자의 결정을 기다리는 지침의 수'),
        live: list(object({
            candidate_id: text, kind: oneOf(V.kinds), surface: oneOf(V.surfaces), scope, hypothesis: text, origin, step, step_changed_at: time, paused_at: pausedAt, expires_at: time, observed,
        })),
        demotions: list(object({ candidate_id: text, at: time, from: described(orNull(step), '강등 직전의 단계 — 이력에 없으면 null'), by: text, reasons: reasonCodes, note: orNull(text), observed: atThatTime })),
        scopes: described(list(object({ surface: oneOf(V.surfaces), scope, live: count, overflow: count, turns: count, crowded: described(flag, '넘침이 잦은가 — 정리(합치기)를 먼저 제안할 범위') })), '범위마다 적용 중인 지침의 수(live), 그 범위의 지침이 걸린 채팅 턴·작업의 수(turns), 그 가운데 양이 넘쳐 싣지 못한 것이 있는 수(overflow). 많이 넘친 것부터'),
    }),
    expiry: object({ expired: count, demoted: count, auto_demoted: count, expiring: list(object({
        candidate_id: text, step, expires_at: time, reevaluated: described(flag, '만료일을 늘릴 봉인 재평가가 있는가 — false 면 만료일에 강등된다. 재다가 끝내지 못했거나 너무 자주 끊긴 것이면 만료일을 한 번 미룬다'),
    })) }),
});

const suggestion = object({
    id: text, kind: oneOf(V.suggestionKinds), surface: oneOf(V.surfaces), scope: described(orNull(scope), '대상이 여러 범위에 걸치면 null'), reasons: list(oneOf(V.suggestionReasons)), status: oneOf(V.suggestionStatuses),
    members: described(list(object({ candidate_id: text, kind: oneOf(V.kinds), scope, target: orNull(text), content: text, status: oneOf(V.statuses) })), '대상 지침. 충돌이면 둘이고, 은퇴면 하나다. 지워진 것은 빠진다'),
    draft: described(orNull(object({ content: text, hypothesis: text, generator_model: orNull(text) })), '합친 글 — 열려 있는 합치기에만 있다'),
    rubric_id: described(orNull(text), '이슈 초안의 근거 루브릭 — 이슈가 아니면 null'),
    issue: described(orNull(object({ title: text, body: described(text, '마크다운'), generator_model: orNull(text) })), '사람이 옮겨 적을 이슈 초안 — 열려 있거나 받아들인 이슈에만 있다. 서버는 어디에도 보내지 않는다'),
    decided_by: orNull(text), decided_at: orNull(time), note: orNull(text), result_candidate_id: described(orNull(text), '합치기를 받아들여 만든 후보'),
    retired_candidate_id: described(orNull(text), '은퇴나 충돌을 받아들여 강등한 후보'), created_at: time,
});
const suggestionOutcome = object({
    id: text, kind: oneOf(V.suggestionKinds), status: oneOf(V.suggestionStatuses), result_candidate_id: orNull(text), retired_candidate_id: described(orNull(text), '강등한 후보'),
});

const config = object({
    notice_enabled: described(flag, '로그인한 사용자에게 신호 수집의 고지를 띄우는가(RSI_NOTICE_ENABLED) — 고지를 본 사용자의 신호만 모은다'),
    enabled: described(flag, '신호를 모으는가(RSI_ENABLED)'), cycle_enabled: described(flag, '제안을 만드는 사이클이 도는가 — RSI_ENABLED 와 RSI_CYCLE_ENABLED 가 모두 켜져 있어야 true'), injection_enabled: flag, replaces_f2: flag, proposes_skill_revisions: flag, auto_promote: described(flag, '언제나 false'), kill_switch: flag,
    cycle_budget_tokens: count, eval_budget_tokens: object({ agent_task: count, chat: count, code_agent: count }), candidate_ttl_days: count,
    evidence_retention_days: count, rubric_draft_retention_days: count, canary_stages: list(oneOf(['admin', 'opt_in', 'all'])),
    canary_limits: object({ success_drop: number, denial_rise: number, tokens_rise: number, min_samples: count, min_standard_errors: number, safety_demote_users: count }, '카나리 감시의 기준'),
    proposal_limits: object({ max_per_cycle: count, max_pending: count }), allows_single_org_evidence: flag,
    code_agent_surface: described(flag, '코드 에이전트의 지침을 만들고 내려 주는가(RSI_CODE_AGENT_SURFACE_ENABLED) — false 면 그 표면은 증거만 모은다'),
    same_model_critic: described(flag, "제안('agent')과 비평('judge')이 같은 모델로 풀려, 사이클을 켜도 돌지 않는 배정인가 — 꺼져 있어도 답한다"),
    proposer_model: described(orNull(text), "제안·합치기에 쓰는 모델 — 'agent' 역할의 서버 전체 배정(관리자 화면 → 환경변수). 로컬 모델은 태그, 외부 모델은 `제공자:모델`, 없으면 null"),
    critic_model: described(orNull(text), "루브릭·비평·검토에 쓰는 모델 — 'judge' 역할의 서버 전체 배정. 적는 법은 proposer_model 과 같다"),
    manual_candidate: described(object({
        surfaces: list(object({
            surface: oneOf(V.surfaces), scope_types: list(oneOf(V.manualScopeTypes)), task_types: described(list(text), '작업 유형으로 쓸 수 있는 이름'),
            max_bytes: described(orNull(count), '경계 문장까지 더한 글의 UTF-8 바이트 상한 — 없으면 null'), kinds: list(object({ kind: oneOf(V.manualKinds), max_chars: count, max_lines: count }))
        })),
        min_chars: count, rationale_max_chars: count,
        critic_assigned: described(flag, "비평할 모델('judge')이 배정돼 있는가 — 아니면 올릴 수는 있지만 비평을 돌리기 전에는 승인할 수 없다"),
    }), '후보를 직접 쓸 때 고를 수 있는 것 — 글자와 줄의 상한은 경계 문장까지 더해 센다'),
    manual_second_approver: described(flag, '직접 쓴 지침을 쓴 관리자가 아닌 다른 관리자가 승인해야 하는가 — 재시작해야 바뀐다'),
    manual_critique_daily_tokens: described(count, '직접 쓴 후보의 비평에 24시간 동안 쓸 토큰'),
});

const events = object({
    events: described(list(object({
        candidate_id: text, kind: described(oneOf(V.eventKinds), 'demoted 는 카나리 감시가, expired 는 만료 정리가, evidence_lost 는 근거가 모두 지워져 내린 것. held 는 만료일을 한 번 미룬 것'),
        at: time, step: described(orNull(step), '그 일이 있기 직전의 단계'), reasons: reasonCodes,
    })), '새것부터. 최대 20건'),
    expiring: described(list(object({ candidate_id: text, step, expires_at: time })), '다시 재지 않으면 만료일에 내려갈 지침 — `since` 뒤에 가까워진 것만'),
    unread: described(count, '확인하지 않은 수 — 목록이 잘려도 모두 센 것이다'),
    seen_through: described(orNull(time), '실은 것 가운데 가장 나중의 때. 확인했으면 이것을 다음 `since` 로 보낸다'),
});

const query = (name: string, schema: Schema, description: string) => ({ name, in: 'query', required: false, schema, description });
const limit = query('limit', { type: 'integer', minimum: 1, maximum: V.listMax, default: V.listMax }, '최대 개수');
const pathId = { name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^[1-9]\\d{0,17}$' } };
const denied = { '401': failureResponse('인증 필요'), '403': failureResponse('관리자만') };
const json = (schema: Schema) => ({ content: { 'application/json': { schema } } });
const operation = (summary: string, data: Schema, over: { description?: string; parameters?: unknown[]; body?: Schema; status?: string; errors?: Record<string, unknown> } = {}) => ({
    tags: ['RSI'], summary, security: [{ bearerAuth: [] }],
    ...(over.description ? { description: over.description } : {}),
    ...(over.parameters ? { parameters: over.parameters } : {}),
    ...(over.body ? { requestBody: { required: true, ...json(over.body) } } : {}),
    responses: { [over.status ?? '200']: { description: '성공', ...json(envelope(data)) }, ...over.errors, ...denied },
});

const written = (maxLength: number, description: string): Schema => ({ type: 'string', minLength: V.textMinChars, maxLength, description });
const reason = { type: 'string', minLength: 1, maxLength: V.reasonMaxChars, description: '사유 — 감사 기록에 남는다' };
const critiqueErrors = {
    '429': failureResponse('RSI_CRITIQUE_BUDGET — 비평에 쓸 하루 예산이나 관리자 한 명의 몫(그 절반)이 남지 않음. 짧은 동안 너무 자주 불러도 429 다'),
    '503': failureResponse('RSI_CRITIC_UNAVAILABLE — 비평 모델이 답하지 못함. 아무것도 바뀌지 않는다'),
};
const decide = (summary: string, description: string, fields: Record<string, Schema> = {}, extra: Record<string, Schema> = {}, errors: Record<string, ReturnType<typeof failureResponse>> = {}) => ({
    post: operation(summary, object({ id: text, status: oneOf(V.statuses), step: orNull(step), ...extra }), {
        description, parameters: [pathId], body: object({ reason, ...fields }),
        errors: { '400': failureResponse('사유가 없거나 형식이 틀림'), '404': failureResponse('후보 없음'), '409': failureResponse('지금 할 수 없음 — `error.code` 는 `RSI_` 에 `blocked_by` 의 값을 대문자로 붙인 것이다(`RSI_JUDGMENT_OUTDATED`). 화면을 연 뒤에 바뀌었으면 `RSI_CHANGED`, kill-switch 때문이면 `RSI_KILL_SWITCH_ENGAGED`'), ...errors },
    }),
});
const suggestionDecision = (summary: string, description: string, optional: Record<string, Schema> = {}) => ({
    post: operation(summary, suggestionOutcome, {
        description, parameters: [pathId], body: { type: 'object', required: ['reason'], properties: { reason, ...optional } },
        errors: { '400': failureResponse('사유가 없거나 형식이 틀림'), '404': failureResponse('제안 없음'), '409': failureResponse('RSI_SUGGESTION_DECIDED — 이미 결정됐거나 대상 지침이 그사이 내려감') },
    }),
});
const base = '/api/admin/rsi';

export const rsiAdminPaths = {
    [`${base}/config`]: { get: operation('RSI 설정 보기', config, { description: '지금 적용 중인 플래그·예산·만료·카나리 단계. 읽기 전용이다.' }) },
    [`${base}/events`]: {
        get: operation('확인하지 않은 일', events, {
            description: '사람이 하지 않은 일 — 자동 강등·멈춤·만료일을 미룸·근거를 잃어 내려감 — 과 만료가 가까운 지침. 감사 기록에서 읽는다.',
            parameters: [query('since', time, '앞선 응답의 `seen_through`. 없으면 최근 30일')], errors: { '400': failureResponse('질의가 틀림') },
        }),
    },
    [`${base}/candidates`]: {
        get: operation('후보 큐', object({ counts: object(Object.fromEntries(V.statuses.map((s) => [s, count]))), candidates: list(object(queueFields)) }), {
            description: '승인 대기 → 평가 전·중 → 승인됨 → 끝남 순서, 같은 묶음에서는 새 것부터. `counts` 는 `status` 로 거르기 전의 수다.',
            parameters: [
                query('status', text, '상태 — 쉼표로 여러 개'), query('surface', oneOf(V.surfaces), '표면'),
                query('scope', text, '`<종류>` 또는 `<종류>:<id>` — 첫 쌍점 뒤가 모두 id 다'), limit,
            ],
            errors: { '400': failureResponse('질의가 틀림') },
        }),
        post: operation('후보 직접 쓰기', object({ id: text, status: oneOf(['draft']), critique }), {
            description: '관리자가 쓴 글을 초안 후보로 올린다. 사이클이 낸 후보와 같은 검사(길이·금지 내용·겹침·거부 원장·비평)를 지나고, 평가와 승인을 처음부터 거친다. 프롬프트에 바로 실리지 않는다. RSI_ENABLED 가 꺼져 있어도 된다. 비평 모델은 답하는 데 1분까지 걸린다. 비평할 모델이 배정돼 있지 않으면 비평 없이 올라가고(`critique` 가 null), 나중에 비평을 돌리기 전에는 승인할 수 없다. 물린 글은 거부 원장에 남지 않는다.',
            status: '201',
            body: {
                type: 'object', additionalProperties: false, required: ['surface', 'kind', 'scope', 'text', 'boundary', 'rationale'],
                properties: {
                    surface: oneOf(V.surfaces), kind: oneOf(V.manualKinds), scope: described(object({ type: oneOf(V.manualScopeTypes), id: text }), '전역은 없다'),
                    target: described(text, '도구 이름 — tool_guide 일 때만, 꼭 보낸다. 글의 맨 앞에 붙고 글자 수에 든다'),
                    text: written(V.textMaxChars, '지침의 글. 상한은 종류와 표면마다 더 작다(설정의 `manual_candidate`)'),
                    boundary: written(V.textMaxChars, '적용하지 않는 경우 — 한 줄. 글의 마지막 줄에 붙는다'),
                    rationale: written(V.rationaleMaxChars, '어떤 상황에서 왜 필요한가 — 후보의 가설이 되고 감사 기록에 남는다'),
                },
            },
            errors: {
                '400': failureResponse('빠진 항목이 있거나 형식이 틀림'),
                '409': failureResponse('저장하지 않음 — `error.code` 는 `RSI_` 에 첫 까닭을 대문자로 붙인 것이다(`RSI_DUPLICATE`, `RSI_EDIT_BUDGET`). 까닭이 여럿이면 `error.details.reasons` 에, 겹치거나 부딪히는 지침은 `error.details.matched` 에 있다. 비평 모델이 물린 글은 24시간 동안 다시 받지 않는다(`RSI_REFUSED_RECENTLY`). 같은 글을 다른 요청이 비평하고 있으면 `RSI_CRITIQUE_RUNNING`. kill-switch 때문이면 `RSI_KILL_SWITCH_ENGAGED`'),
                '429': critiqueErrors['429'],
                '503': failureResponse('저장하지 않음 — RSI_CRITIC_UNAVAILABLE(비평 모델이 답하지 못함) · RSI_AUDIT_UNAVAILABLE(감사 기록을 남기지 못함). 다시 올리면 된다'),
            },
        }),
    },
    [`${base}/candidates/{id}`]: {
        get: operation('후보 상세', detail, {
            description: '승인에 필요한 것 한 묶음. 후보의 글과 그 근거의 요약을 함께 준다 — 한 사용자의 증거로 만든 규칙을 모두에게 적용해도 되는지 사람이 본다.',
            parameters: [pathId], errors: { '404': failureResponse('후보 없음') },
        }),
    },
    [`${base}/candidates/{id}/critique`]: decide('비평 돌리기', "직접 쓴 후보를 'judge' 역할의 모델로 비평한다. 아직 비평하지 않은 것에만 한 번 한다(`actions.critique`). 다른 요청이 비평하고 있으면 409(`RSI_CRITIQUE_RUNNING`) 다. 물려도 후보를 닫지는 않고, 판정하면 게이트가 물린다.", {}, { critique, critique_reasons: critiqueReasons }, critiqueErrors),
    [`${base}/candidates/{id}/judge`]: decide('게이트 판정', '쌓인 평가 기록으로 게이트를 돌린다. 평가를 돌리지는 않는다. 직접 쓴 후보를 아직 비평하지 않았으면 먼저 비평하고, 비평할 수 없으면 보류한다. 다른 요청이 비평하고 있으면 409(`RSI_CRITIQUE_RUNNING`) 다.', {}, { verdict: oneOf(V.verdicts) }, { '429': failureResponse('아직 비평하지 않은 직접 쓴 후보를 짧은 동안 너무 자주 판정함') }),
    [`${base}/candidates/{id}/approve`]: decide('승인', '게이트를 통과한 후보를 승인한다. 아직 아무에게도 적용되지 않는다. `review_hash` 가 지금 후보와 다르면 409 다 — 화면을 연 뒤 글이나 판정이 바뀐 것이다. 판정한 뒤에 게이트 규칙이나 Ring 0 이 바뀌었거나 kill-switch 가 켜져 있어도 409 다. 직접 쓴 후보는 그 글을 만든 관리자(쓴 이, 합친 글이면 받아들인 이와 원본을 쓴 이)가 아닌 다른 관리자가 승인한다(`RSI_OWN_CANDIDATE`). 올린 관리자의 계정이 지워졌으면 아무도 승인할 수 없다(`RSI_WRITER_DELETED`) — 물리고 글을 고쳐 새로 올린다.', { review_hash: reviewHash }, { self_approved: described(flag, '이 글을 만든 관리자가 스스로 승인했다'), injection_off: injectionOff }),
    [`${base}/candidates/{id}/reject`]: decide('물리기', '결정 전 후보를 물리고 거부 원장에 남긴다. 같은 제안은 다시 올라오지 않는다.'),
    [`${base}/candidates/{id}/remeasure`]: decide('다시 재기', '통과한 판정이 낡은(`actions.approve.blocked_by` 가 `judgment_outdated`) 후보를 닫고, 같은 글의 초안 후보를 새로 만든다(`result_candidate_id`). 새 후보는 평가·판정·승인을 처음부터 거친다. 물리는 것과 달리 거부 원장에 남지 않는다. 낡았는지는 서버가 확인하고, 아니면 409 다.', {}, { result_candidate_id: text }),
    [`${base}/candidates/{id}/advance`]: decide('한 단계 넓히기', '`to` 가 지금의 다음 단계와 다르면 409 이고 아무것도 바뀌지 않는다. 멈춰 두었거나 kill-switch 가 켜져 있어도 409 다.', { to: step }),
    [`${base}/candidates/{id}/rollback`]: decide('한 단계 좁히기', '거부 원장에 남지 않고 다시 넓힐 수 있다.', { to: step }),
    [`${base}/candidates/{id}/resume`]: decide('재개', '멈춰 둔 지침을 같은 단계에서 다시 적용한다. 그때까지의 안전 이벤트는 확인한 것으로 보고 감시가 다시 세지 않는다. 멈추지 않았거나 kill-switch 가 켜져 있으면 409 다.'),
    [`${base}/candidates/{id}/demote`]: decide('강등', '적용을 그만두고 거부 원장에 남긴다. 되돌릴 수 없다. 이미 강등됐으면 아무것도 바꾸지 않고 지금 상태를 준다.'),
    [`${base}/cycles/run`]: {
        post: operation('사이클 시작', object({ id: text }), {
            description: '진단·루브릭·제안을 한 바퀴 돌린다. 끝을 기다리지 않는다.', status: '202',
            body: object({ budget_tokens: { type: 'integer', minimum: 1, description: '토큰 예산 — 설정한 상한을 넘을 수 없다' } }),
            errors: { '400': failureResponse('예산이 없거나 상한을 넘음'), '409': failureResponse('RSI_CYCLE_DISABLED(꺼져 있음) · RSI_CYCLE_SAME_MODEL_CRITIC(제안과 비평이 같은 모델) · RSI_CYCLE_RUNNING(이미 돌고 있음)') },
        }),
    },
    [`${base}/rubrics`]: {
        get: operation('루브릭 목록', object({ rubrics: list(object({
            ...rubricFields, surface: oneOf(V.surfaces), scope_type: text, scope_id: text, evidence: count, users: count, has_candidate: flag, origin,
            evidence_summary: described(evidence, '후보 상세의 `evidence` 와 같은 모양 — 종류는 많은 것부터 몇 개만'),
        })) }), { parameters: [query('status', oneOf(V.rubricStatuses), '상태'), limit], errors: { '400': failureResponse('질의가 틀림') } }),
    },
    [`${base}/cycles`]: {
        get: operation('사이클 목록', object({ cycles: list(cycle) }), { description: '최근 것부터.', parameters: [limit], errors: { '400': failureResponse('질의가 틀림') } }),
    },
    [`${base}/cycles/{id}`]: {
        get: operation('사이클 보기', object({
            cycle,
        }), { parameters: [pathId], errors: { '404': failureResponse('사이클 없음') } }),
    },
    [`${base}/suggestions`]: {
        get: operation('정리 제안 목록', object({ idle_days: described(count, '은퇴의 까닭 `unused`·`paused` 가 보는 기간(일) — 이만큼 실리지 않았거나 멈춰 있었다'), suggestions: list(suggestion) }), {
            description: '적용 중인 지침의 합치기·충돌·은퇴 제안과, 코드 결함으로 보이는 것의 이슈 초안. 사이클이 만들고, 관리자가 결정하기 전에는 아무것도 바뀌지 않는다. 열린 것 먼저, 같은 묶음에서는 새 것부터.',
            parameters: [query('status', oneOf(V.suggestionStatuses), '상태'), query('kind', oneOf(V.suggestionKinds), '종류'), limit], errors: { '400': failureResponse('질의가 틀림') },
        }),
    },
    [`${base}/suggestions/{id}/accept`]: suggestionDecision('정리 제안 받아들이기', '합치기는 합친 글로 초안 후보를 만든다(`result_candidate_id`) — 원본은 그대로이고 평가와 승인을 처음부터 거친다. 은퇴와 충돌은 지침 하나를 강등하며, 충돌이면 내릴 쪽을 `retire` 로 고른다. 이슈 초안은 옮겨 적었다는 기록만 남고 아무것도 바뀌지 않는다. 거부 원장에는 남지 않는다.', {
        retire: { type: 'string', pattern: '^[1-9]\\d{0,17}$', description: '충돌에서 내릴 쪽의 후보 id — 충돌일 때만, 꼭 보낸다' },
    }),
    [`${base}/suggestions/{id}/dismiss`]: suggestionDecision('정리 제안 물리기', '아무것도 바꾸지 않고, 같은 제안을 한동안 다시 올리지 않는다.'),
    [`${base}/metrics`]: {
        get: operation('지표', metrics, {
            description: '나눌 것이 없는 비율은 0 이 아니라 null 이다.',
            parameters: [query('days', { type: 'integer', minimum: 1, maximum: V.metricsMaxDays, default: 30 }, '돌아볼 날 수')], errors: { '400': failureResponse('질의가 틀림') },
        }),
    },
    [`${base}/canary/participants`]: {
        get: operation('카나리 참여자', object({ total: count, participants: list(object({ user_id: text, username: text, opted_in_at: time })) }), {
            parameters: [limit], errors: { '400': failureResponse('질의가 틀림') },
        }),
    },
};
