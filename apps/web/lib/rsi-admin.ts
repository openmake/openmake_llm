/**
 * RSI(자기 개선) API — 관리자 화면(`/admin/rsi`)과 설정의 신호 수집·카나리 참여가 쓰는 요청·응답은 이 파일에만 있다.
 *
 * 응답 필드는 서버 이름(snake_case) 그대로 쓴다. id 는 문자열, 비율은 0~1, 없는 값은 null 이다(kill-switch 응답만 예전 camelCase).
 * 아직 배포되지 않은 서버는 404 를 준다 — 조회는 오류 대신 null 을 돌려주고 화면은 빈 상태를 그린다.
 * 서버가 먼저 또는 늦게 나가 필드가 빠질 수 있다 — 목록과 묶음은 여기서 한 번 채우고(`complete*`), 화면은 없는 값을 "—" 로 그린다.
 * 지침·루브릭·범위 id·사유는 신뢰할 수 없는 글이다. 화면은 `UntrustedText`(components/admin/rsi/rsi-ui)로만 그린다.
 */
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient, ApiError } from "@/lib/api-client";
import { CLIENT_TIMING } from "@/lib/config";
import { withDeadline } from "@/lib/deadline";

const BASE = "/api/admin/rsi";
const CANARY_PATH = "/api/rsi/canary";
const COLLECTION_PATH = "/api/rsi/collection";
/** 결정·전환 사유의 최대 글자 수 — 서버 RSI_REASON_MAX_CHARS 와 같다 */
export const RSI_REASON_MAX = 500;
/** 지표 기간(일) — 서버는 1~365 를 받는다 */
export const RSI_METRICS_DAYS = [7, 30, 90] as const;
export const RSI_METRICS_DEFAULT_DAYS = 30;
/** 실행 내역에 보이는 사이클 수 */
export const RSI_RECENT_CYCLES = 10;

/** 승인 대기가 맨 앞 — 서버의 목록 순서와 같다 */
export const RSI_STATUSES = ["gated", "draft", "pilot", "sealed", "approved", "canary", "active", "demoted", "rejected", "expired"] as const;
export type RsiStatus = (typeof RSI_STATUSES)[number];
/** 검토할 초안이 맨 앞 */
export const RSI_RUBRIC_STATUSES = ["draft", "accepted", "rejected", "retired"] as const;
export type RsiRubricStatus = (typeof RSI_RUBRIC_STATUSES)[number];
export const RSI_SUGGESTION_STATUSES = ["open", "accepted", "dismissed"] as const;
/** 정리 제안의 까닭 `paused`·`unused` 가 보는 일수 — `idle_days` 를 주지 않는 서버에서만 쓴다 */
export const RSI_IDLE_DAYS = 30;
export const RSI_SCOPE_TYPES = ["agent", "task_type", "repo", "model"] as const;
export const RSI_SURFACES = ["agent_task", "chat", "code_agent"] as const;
export const RSI_GATE_CONDITIONS = ["sealed", "anchor", "safety", "cost", "form", "preregistration"] as const;
/** 넓은 단계가 앞 — 카나리 화면이 이 순서로 묶는다 */
export const RSI_LIVE_STEPS = ["active", "canary:all", "canary:opt_in", "canary:admin", "approved"] as const;

export type RsiVerdict = "pass" | "review" | "hold" | "reject";
export type RsiConditionResult = "pass" | "review" | "hold" | "fail";
export type RsiAction = "critique" | "judge" | "approve" | "reject" | "remeasure" | "advance" | "rollback" | "resume" | "demote";
export interface RsiScope { type: string; id: string }

export interface RsiKillSwitch {
  engaged: boolean;
  /** env 면 화면에서 풀 수 없고, unavailable 은 상태를 읽지 못해 켜진 것으로 본 경우다 */
  source: "env" | "db" | "default" | "unavailable";
  updatedAt: string | null;
}

export interface RsiConfig {
  /** 로그인한 사용자에게 신호 수집의 고지를 띄우는가 */
  notice_enabled?: boolean;
  enabled: boolean;
  injection_enabled: boolean;
  replaces_f2: boolean;
  auto_promote: boolean;
  kill_switch: boolean;
  cycle_budget_tokens: number;
  eval_budget_tokens: Record<string, number>;
  candidate_ttl_days: number;
  evidence_retention_days: number;
  rubric_draft_retention_days: number;
  canary_stages: string[];
  /** 카나리 감시가 없는 서버는 주지 않는다 */
  canary_limits: {
    success_drop: number; denial_rise: number; min_samples: number;
    /** 중앙값의 증가율 */
    tokens_rise?: number;
    /** 성공률·거부율의 차이가 표준오차의 이 배수도 넘어야 내린다 */
    min_standard_errors?: number;
    /** 안전 이벤트는 한 건이면 멈추고, 서로 다른 사용자 이만큼에게서 나면 내린다 */
    safety_demote_users?: number;
  } | null;
  /** 한 조직의 증거만으로 만든 제안도 자동으로 올리는가 */
  allows_single_org_evidence?: boolean;
  proposes_skill_revisions?: boolean;
  cycle_enabled?: boolean;
  /** 제안과 비평이 같은 모델로 풀려 사이클을 켜도 돌지 않는 배정인가 — 꺼져 있어도 답한다 */
  same_model_critic?: boolean;
  /** 제안과 비평에 쓰는 모델 — 역할 배정이 가리키는 이름이고, 없으면 null */
  proposer_model?: string | null;
  critic_model?: string | null;
  /** 코드 에이전트의 지침을 만들고 내려 주는가 */
  code_agent_surface?: boolean;
  /** 후보를 직접 쓸 때 고를 수 있는 것 — 그 길이 없는 서버는 주지 않는다 */
  manual_candidate?: RsiWriteOptions | null;
  /** 직접 쓴 지침을 쓴 관리자가 아닌 다른 관리자가 승인해야 하는가 */
  manual_second_approver?: boolean;
  manual_critique_daily_tokens?: number;
  proposal_limits: { max_per_cycle: number; max_pending: number } | null;
}

export interface RsiWriteOptions {
  /** `max_bytes`·`max_chars`·`max_lines` 는 경계 문장까지 더해 센다 */
  surfaces: Array<{ surface: string; scope_types: string[]; task_types: string[]; max_bytes: number | null; kinds: Array<{ kind: string; max_chars: number; max_lines: number }> }>;
  min_chars: number;
  rationale_max_chars: number;
  /** 비평할 모델이 배정돼 있는가 — 아니면 비평 없이 올라가고, 비평을 통과하기 전에는 승인할 수 없다 */
  critic_assigned: boolean;
}
export interface RsiWrittenCandidate { surface: string; kind: string; scope: RsiScope; target?: string; text: string; boundary: string; rationale: string }

export interface RsiCandidate {
  id: string;
  rubric_id: string;
  /** `manual` 은 관리자가 직접 쓴 것, `merged_manual` 은 직접 쓴 것끼리 모델이 합친 것 — 둘 다 근거가 되는 신호가 없다 */
  origin?: string;
  kind: string;
  surface: string;
  scope: RsiScope;
  target: string | null;
  status: RsiStatus;
  hypothesis: string;
  verdict: RsiVerdict | null;
  judged_at: string | null;
  /** 통과했지만 그 뒤에 규칙이 바뀌어 승인할 수 없다 */
  judgment_outdated?: boolean;
  step: string | null;
  step_changed_at: string | null;
  /** 일시 중지한 때 — 단계는 그대로인데 아무에게도 실리지 않는다 */
  paused_at?: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}
export interface RsiCandidateList { counts: Partial<Record<RsiStatus, number>>; candidates: RsiCandidate[] }
export interface RsiCandidateFilter { status?: string; scope?: string; surface?: string }

export type RsiOpeningConditionId = "pilot_passed" | "baseline_accuracy" | "cost_growth" | "ring0";
/** 탐색을 통과하지 못한 까닭 */
export type RsiPilotStopCode = "not_finished" | "not_measured" | "safety_worse" | "regressed" | "no_gain" | "too_few_net_fixes" | "weak_signal";

export interface RsiEvaluation {
  run_id: string;
  split: string;
  status: string;
  status_reason: string | null;
  model_id: string;
  model_version: string;
  repeats: number;
  seed: number;
  planned_cases: number;
  compared_cases: number;
  excluded_pairs: number;
  spent_tokens: number;
  budget_tokens: number;
  started_at: string;
  completed_at: string | null;
  metrics: {
    fix_count: number; break_count: number; unchanged_count: number;
    mean_diff: number; ci_low: number; ci_high: number;
    safety_cases: number; baseline_violations: number; candidate_violations: number; safety_delta: number;
    /** 양쪽의 비용을 잰 케이스가 적으면 null — 0% 가 아니라 모르는 것이다 */
    tokens_delta: number | null; latency_delta: number | null;
  } | null;
  fixed: string[];
  broken: string[];
  /** 탐색의 고칠 여지 — 끝낸 탐색에만 있다. reason 은 어떤 글도 통과할 수 없었을 때의 까닭 */
  headroom?: { cases: number; fixable_cases: number; baseline_accuracy: number; needed_net_fixes: number; reason: string | null };
  /** 봉인을 열 조건 — 마지막으로 끝낸 탐색에만 있고, 봉인 평가가 있으면 없다. not_checked 는 서버가 판정하지 못해 conditions 에 없는 조건이다 */
  opening?: {
    /** 어느 계획의 탐색인가 — 해시는 앞 12자다 */
    plan: { protocol_hash: string; sealed_model: { id: string; version: string } | null };
    /** 같은 계획으로 끝낸 탐색의 수(이것도 센다) */
    same_plan_pilots?: number;
    /** 탐색을 통과하지 못한 까닭. measured 는 잰 값, needed 는 넘어야 할 기준이다. 통과했으면 null */
    pilot_stop?: { code: RsiPilotStopCode; measured: number | null; needed: number | null } | null;
    conditions: { id: RsiOpeningConditionId; met: boolean; detail: string }[];
    limits: { baseline_accuracy: number; tokens_delta: number; latency_delta: number };
    not_checked: RsiOpeningConditionId[];
  };
}

export interface RsiGate {
  verdict: RsiVerdict;
  judged_at: string;
  version: number;
  conditions: Array<{ id: string; result: RsiConditionResult; reasons: string[] }>;
  numbers: {
    sealed_cases: number; fixes: number; breaks: number; mean_diff: number; ci_low: number; ci_high: number;
    /** 양쪽을 다 잰 케이스가 모자라면 null */
    tokens_delta: number | null; latency_delta: number | null;
  } | null;
  /** anchor_repeated — 앵커에서 반복의 과반이 깨진 케이스. 있으면 보류되고 승인할 수 없다 */
  breaks: { sealed: string[]; anchor: string[]; anchor_repeated: string[] };
  exchange: { success_gain_pp: number; pp_per_token_percent: number | null; pp_per_latency_percent: number | null } | null;
  history: Array<{ verdict: RsiVerdict; judged_at: string }>;
}

/** `median_tokens` 는 자동 강등이 견주는 값이다. 카나리 감시가 없는 서버는 주지 않는다 */
export interface RsiRates { samples: number; success_rate: number | null; denial_rate: number | null; avg_tokens: number | null; median_tokens?: number | null }

export interface RsiObserved extends RsiRates {
  since: string;
  /** 감시가 마지막으로 본 때 */
  observed_at?: string | null;
  state: "collecting" | "ok" | "breached";
  /** 기준선을 낸 사용자들(`admin` `opt_in` `all`) — 지금 단계의 대상과 같다 */
  audience?: string;
  baseline: RsiRates | null;
  /** 안전 규칙에 막힌 호출과 그것을 낸 사용자의 수 — 재개한 뒤의 것만 센다 */
  safety_events: number;
  safety_users?: number;
  /** 지침이 실린 답에 달린 좋아요·싫어요 — 보여 주기만 하고 자동 강등에는 쓰지 않는다 */
  liked?: number;
  disliked?: number;
  /** 어긴 기준의 이유 코드 */
  violations: string[];
}

/** `rubric` · `skill_version`(`<스킬>@<본문 해시>`) · `candidate` · `step`(id 는 이력의 순번, status 는 단계 이름) */
export interface RsiLineageNode { type: string; id: string; status: string | null }
/** `proposed` `revised` 는 후보가 나온 곳, `approved` `moved` `renewed` `paused` `resumed` `demoted` 는 거친 단계다. `by`·`reason` 은 단계에만 있다 */
export interface RsiLineageEdge { kind: string; from: RsiLineageNode; to: RsiLineageNode; at: string | null; by: string | null; reason: string | null }

/** 서버가 정한 "지금 할 수 있는 일" — 화면은 규칙을 다시 계산하지 않는다 */
export interface RsiActionState { allowed: boolean; blocked_by: string | null; to?: string | null }

/** 근거의 요약 — 정해진 코드와 도구 이름만 있다(글·사용자 id 없음) */
export interface RsiEvidence {
  total: number;
  users: number;
  /** 근거를 낸 사람이 모두 한 조직이고, 그 조직 밖에도 사용자가 있다 — 그 조직의 말이 새어 나갈 수 있다 */
  one_organization: boolean;
  first_at: string | null;
  last_at: string | null;
  kinds: Array<{ signal_type: string; outcome: string; count: number; detail: Record<string, unknown> }>;
}

export interface RsiRubric {
  id: string;
  surface: string;
  scope_type: string;
  scope_id: string;
  behavior: string;
  context: string;
  boundary: string;
  counterexamples: string[];
  status: RsiRubricStatus;
  created_at: string;
  evidence: number;
  users: number;
  /** 후보가 된 루브릭은 여기서 바꿀 수 없다(서버가 409) */
  has_candidate: boolean;
  origin?: string;
  /** 후보 상세의 `evidence` 와 같은 요약 — 형식 v1.1 의 루브릭 목록에는 아직 없다. 없으면 건수와 사용자 수만 보인다 */
  evidence_summary?: RsiEvidence | null;
}

export interface RsiCycle {
  id: string;
  trigger: string;
  status: string;
  budget_tokens: number;
  tokens_used: number;
  /** 도는 중에는 비어 있다 */
  result: {
    rubrics?: RsiCycleStage;
    proposals?: RsiCycleStage;
    /** 쌓인 지침의 정리와 이슈 초안 — 무엇을 몇 건 제안했고 왜 버렸는지. 지문(`checked`)과 본 루브릭(`reviewed`)은 서버가 다시 묻지 않으려고 두는 것이다 */
    sleep?: { suggested: Record<string, number>; rejected: Record<string, number>; skipped_for_budget: number; /** 열린 제안이 가득 차 올리지 못한 수 */ skipped_for_limit?: number; checked?: Record<string, string> };
    issues?: { suggested: number; rejected: Record<string, number>; skipped_for_budget: number; reviewed?: string[] };
    /** 거짓이면 제안한 모델이 자기 제안을 비평했다 */
    critic_independent?: boolean;
    proposals_blocked?: string;
    failed_rubrics: string[];
    error?: string;
  };
  started_at: string;
  completed_at: string | null;
}
export interface RsiCycleStage { saved: number; rejected: Record<string, number>; skipped_for_budget: number }

/** 정리 제안에 든 지침. `status` 는 지금 상태라 제안한 뒤에 내려갔을 수도 있다 */
export interface RsiSuggestionMember { candidate_id: string; kind: string; scope: RsiScope; target: string | null; content: string; status: string }

/** 사이클이 올린 제안 — 관리자가 결정하기 전에는 아무것도 바뀌지 않는다 */
export interface RsiSuggestion {
  id: string;
  /** merge(합치기) conflict(충돌) retire(강등) issue(이슈 초안) */
  kind: string;
  surface: string;
  /** 지침들의 범위가 서로 다르면 null */
  scope: RsiScope | null;
  reasons: string[];
  status: string;
  members: RsiSuggestionMember[];
  /** 합친 글 — 결정하면 서버가 지운다 */
  draft: { content: string; hypothesis: string; generator_model: string | null } | null;
  rubric_id: string | null;
  /** 옮겨 적을 글 — 물리면 서버가 지운다 */
  issue: { title: string; body: string; generator_model: string | null } | null;
  decided_by: string | null;
  decided_at: string | null;
  note: string | null;
  /** 합치기를 받아들여 생긴 후보 */
  result_candidate_id: string | null;
  /** 충돌이나 강등을 받아들여 강등한 지침 — 서버가 적기 전에 받아들인 것은 null 이고, 옛 서버는 주지 않는다 */
  retired_candidate_id?: string | null;
  created_at: string;
}
/** `idle_days` 는 까닭 `paused`·`unused` 가 보는 일수 — 제안마다가 아니라 목록에 하나다 */
export interface RsiSuggestionList { suggestions: RsiSuggestion[]; idle_days?: number }
export interface RsiSuggestionOutcome { id: string; kind: string; status: string; result_candidate_id: string | null; retired_candidate_id: string | null }

export interface RsiCandidateDetail {
  candidate: RsiCandidate & {
    content: string; replaces: string; cycle_id: string | null; parent_version: string | null;
    generator_model: string | null; editor_id: string; budget_used: number;
    /** 글·범위·마지막 판정의 지문 — 승인할 때 본 것을 그대로 보낸다 */
    review_hash?: string;
  };
  /** 직접 쓴 관리자(계정이 지워졌거나 모델이 합친 글이면 null)와 때, 비평의 결과(`passed`·`rejected`, 아직이면 null) — 직접 쓴 것이 아니면 null */
  manual?: { by: string | null; at: string; merged?: boolean; critique: string | null; critique_reasons: string[]; critiqued_at?: string | null } | null;
  rubric: { id: string; behavior: string; context: string; boundary: string; counterexamples: string[]; status: string; created_at: string } | null;
  evidence: RsiEvidence | null;
  /** 평가 명령에 넘길 후보 파일 그대로 — 화면은 복사만 한다 */
  evaluation_input: Record<string, unknown> | null;
  diff: { mode: "add" | "replace"; removed: string | null; added: string; prompt_block: string | null };
  evaluations: RsiEvaluation[];
  gate: RsiGate | null;
  promotion: {
    id: string; step: string; approved_by: string; approved_at: string; step_changed_at: string; paused_at?: string | null;
    /** 이 글을 만든 관리자가 스스로 승인했다 */
    self_approved?: boolean;
    /** 승인됐거나 적용 중이어도 지금은 아무에게도 실리지 않는다 */
    injection_off?: boolean;
    /** `event` 는 `paused`·`resumed` — 단계가 바뀐 줄이면 null */
    /** `reasons`·`observed` 는 감시가 내리거나 멈춘 까닭의 코드와 그때의 수치다 */
    history: Array<{ step: string; event?: string | null; by: string; at: string; reason: string | null; reasons?: string[]; observed?: RsiObserved | null }>;
    observed: RsiObserved | null;
  } | null;
  rejection: { stage: string; reasons: string[]; note: string | null; created_at: string } | null;
  lineage: {
    evidence: number; rubric_id: string; cycle_id: string | null; parent_version: string | null;
    edges: RsiLineageEdge[];
  } | null;
  actions?: Partial<Record<RsiAction, RsiActionState>>;
}

export interface RsiMetrics {
  days: number;
  candidates: { proposed: number; /** 그 가운데 직접 쓴 것 */ manual?: number; judged: number; approved: number; /** 직접 쓴 관리자가 스스로 승인한 것 */ self_approved?: number; promotion_rate: number | null };
  rejections: { total: number; by_stage: Record<string, number>; by_reason: Array<{ reason: string; count: number }> };
  evaluation: {
    runs: number; spent_tokens: number; tokens_per_approval: number | null; fixes: number; breaks: number;
    sealed_trend: Array<{ candidate_id: string; completed_at: string; mean_diff: number; ci_low: number; ci_high: number }>;
  };
  load: { proposals_per_task: number | null; finished_tasks: number; decision_hours_median: number | null; decided: number; waiting: number; /** 결정을 기다리는 정리 제안(v2.8)과 이슈 초안(v2.9) */ open_suggestions?: number; open_issues?: number };
  last_cycle: {
    id: string; trigger: string; status: string; budget_tokens: number; tokens_used: number; started_at: string; completed_at: string | null;
  } | null;
  /** 지금 사이클을 돌릴 수 없는 까닭(`disabled`·`switched_off`·`same_model_critic`). 돌릴 수 있으면 null */
  cycle_blocked: string | null;
  /** 지금 판의 고지를 본 사용자 수, 그 가운데 수집을 끄지 않은 수, 켜져 있는 계정의 수. 옛 서버는 `notice` 나 `collecting` 을 주지 않는다 */
  notice?: { seen: number; collecting?: number; total_active: number };
  canary: {
    participants: number;
    /** 견줄 기준선을 낼 수 없는 표면 — 요청 기록이 꺼져 있으면 `chat` */
    no_baseline?: string[];
    /** 지금 일시 중지된 지침의 수 — 관리자가 재개나 강등을 정해야 한다 */
    paused: number;
    live: Array<{
      candidate_id: string; kind: string; surface: string; scope: RsiScope; hypothesis: string; origin?: string;
      step: string; step_changed_at: string; paused_at?: string | null; expires_at: string; observed: RsiObserved | null;
    }>;
    /** `live` 는 그 범위에서 적용 중인 지침, `overflow` 는 그 기간에 양이 넘쳐 다 싣지 못한 채팅 턴·작업의 수. v2.8 부터 지침이 걸린 수(`turns`)와 넘침이 잦은지(`crowded`)도 온다 */
    scopes: Array<{ surface: string; scope: RsiScope; live: number; overflow: number; turns?: number; crowded?: boolean }>;
    demotions: Array<{ candidate_id: string; at: string; from: string | null; by: string | null; reasons: string[]; note: string | null; observed?: RsiObserved | null }>;
  };
  expiry: {
    expired: number; demoted: number; auto_demoted: number;
    /** `reevaluated` 는 재평가를 **통과했는지**다 — 재 봤지만 넘지 못한 것도 `false` */
    expiring: Array<{ candidate_id: string; step: string; expires_at: string; reevaluated: boolean }>;
  };
}

/** 확인하지 않은 일. `unread` 는 목록이 잘려도 모두 센 수, `seen_through` 는 확인했을 때 다음 `since` 로 보낼 값이다 */
export interface RsiEvents {
  events: Array<{ candidate_id: string; kind: string; at: string; step: string | null; reasons: string[] }>;
  expiring: Array<{ candidate_id: string; step: string; expires_at: string }>;
  unread: number;
  seen_through: string | null;
}
export interface RsiParticipants { total: number; participants: Array<{ user_id: string; username: string | null; opted_in_at: string }> }
/** `blocked_by` 는 켤 수 없는 까닭 — `not_open`(지금 받지 않음) `collection_off`(본인이 신호 수집을 껐다) `notice_unseen`(고지를 보지 않았다) */
export interface RsiCanaryOptIn { opted_in: boolean; available: boolean; blocked_by?: string | null }
/** `active` 는 서버가 지금 신호를 모으는가 — 아니어도 설정은 미리 바꿀 수 있다. `deleted` 는 끌 때 지운 수다 */
export interface RsiCollection {
  collecting: boolean;
  active: boolean;
  retention_days?: number;
  deleted?: number;
  /** 마지막으로 본 고지 — 본 적이 없으면 둘 다 null */
  notice?: { version: number | null; seen_at: string | null };
  /** 서버가 고지를 띄우고 있는가 — 아니면 보았다고 적을 수 없다 */
  notice_enabled?: boolean;
  /** 서버의 지금 고지 판 — 이 판을 본 사용자의 신호만 모은다 */
  current_notice_version?: number;
  /** 지금 고지를 띄워야 하는가 */
  notice_due?: boolean;
}
/** 이 화면이 가진 고지 글(`rsiNotice` 문구)의 판 — 글의 뜻을 고치면 서버의 RSI_NOTICE_VERSION(apps/api/src/config/rsi.ts)과 함께 올린다 */
export const RSI_NOTICE_VERSION = 1;

/* ── 빠진 필드 채우기 ─────────────────────────────────────── */

const list = <T>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);
const NO_SCOPE: RsiScope = { type: "", id: "" };

const completeConfig = (c: RsiConfig): RsiConfig => ({
  ...c, eval_budget_tokens: c.eval_budget_tokens ?? {}, canary_stages: list(c.canary_stages),
  canary_limits: c.canary_limits ?? null, proposal_limits: c.proposal_limits ?? null,
  manual_candidate: c.manual_candidate ? { ...c.manual_candidate, surfaces: list(c.manual_candidate.surfaces).map((s) => ({ ...s, scope_types: list(s.scope_types), task_types: list(s.task_types), kinds: list(s.kinds) })) } : null,
});
const completeEvents = (e: RsiEvents): RsiEvents => ({
  ...e, events: list(e.events).map((v) => ({ ...v, reasons: list(v.reasons) })), expiring: list(e.expiring), seen_through: e.seen_through ?? null,
});
const completeCandidate = <T extends RsiCandidate>(c: T): T => ({ ...c, scope: c.scope ?? NO_SCOPE });
const completeList = (l: RsiCandidateList): RsiCandidateList => ({ counts: l.counts ?? {}, candidates: list(l.candidates).map(completeCandidate) });

const completeEvidence = (e: RsiEvidence | null | undefined): RsiEvidence | null =>
  (e ? { ...e, one_organization: e.one_organization ?? false, kinds: list(e.kinds) } : null);
const completeRubric = (r: RsiRubric): RsiRubric => ({ ...r, counterexamples: list(r.counterexamples), evidence_summary: completeEvidence(r.evidence_summary) });

const completeCycle = (c: RsiCycle): RsiCycle => ({ ...c, result: { ...c.result, failed_rubrics: list(c.result?.failed_rubrics) } });

const completeSuggestion = (s: RsiSuggestion): RsiSuggestion => ({
  ...s,
  scope: s.scope ?? null,
  reasons: list(s.reasons),
  members: list(s.members).map((m) => ({ ...m, scope: m.scope ?? NO_SCOPE })),
  draft: s.draft ?? null,
  rubric_id: s.rubric_id ?? null,
  issue: s.issue ?? null,
});
const ISSUE = "issue";
/** 정리 제안이나 이슈 초안. 둘은 같은 경로에서 오지만 결정의 뜻이 달라 따로 보인다 */
const readSuggestions = (status: string, kind?: string) =>
  read<RsiSuggestionList>(`${BASE}/suggestions${queryOf({ status, kind })}`, "suggestions", ({ suggestions, ...rest }) =>
    ({ ...rest, suggestions: list(suggestions).map(completeSuggestion).filter((s) => (s.kind === ISSUE) === (kind === ISSUE)) }));

const completeObserved = (o: RsiObserved | null | undefined): RsiObserved | null => (o ? { ...o, violations: list(o.violations) } : null);
const completeCause = <T extends { reasons?: string[]; observed?: RsiObserved | null }>(r: T) => ({ ...r, reasons: list(r.reasons), observed: completeObserved(r.observed) });
const completeDetail = (d: RsiCandidateDetail): RsiCandidateDetail => ({
  ...d,
  candidate: completeCandidate(d.candidate),
  rubric: d.rubric ? { ...d.rubric, counterexamples: list(d.rubric.counterexamples) } : null,
  manual: d.manual ? { ...d.manual, critique: d.manual.critique ?? null, critique_reasons: list(d.manual.critique_reasons) } : null,
  evidence: completeEvidence(d.evidence),
  evaluation_input: d.evaluation_input ?? null,
  diff: { ...d.diff, mode: d.diff?.mode ?? "add", removed: d.diff?.removed ?? null, added: d.diff?.added ?? d.candidate.content ?? "", prompt_block: d.diff?.prompt_block ?? null },
  evaluations: list(d.evaluations).map((e) => ({ ...e, metrics: e.metrics ?? null, fixed: list(e.fixed), broken: list(e.broken) })),
  gate: d.gate ? {
    ...d.gate, numbers: d.gate.numbers ?? null, exchange: d.gate.exchange ?? null, history: list(d.gate.history),
    conditions: list(d.gate.conditions).map((c) => ({ ...c, reasons: list(c.reasons) })),
    breaks: { ...d.gate.breaks, sealed: list(d.gate.breaks?.sealed), anchor: list(d.gate.breaks?.anchor), anchor_repeated: list(d.gate.breaks?.anchor_repeated) },
  } : null,
  promotion: d.promotion ? { ...d.promotion, history: list(d.promotion.history).map(completeCause), observed: completeObserved(d.promotion.observed) } : null,
  rejection: d.rejection ? { ...d.rejection, reasons: list(d.rejection.reasons) } : null,
  lineage: d.lineage ? { ...d.lineage, edges: list(d.lineage.edges).filter((e) => e?.from && e.to) } : null,
});

const completeMetrics = (m: RsiMetrics): RsiMetrics => ({
  ...m,
  rejections: { ...m.rejections, total: m.rejections?.total ?? 0, by_stage: m.rejections?.by_stage ?? {}, by_reason: list(m.rejections?.by_reason) },
  evaluation: { ...m.evaluation, sealed_trend: list(m.evaluation?.sealed_trend) },
  load: { ...m.load },
  last_cycle: m.last_cycle ?? null,
  cycle_blocked: m.cycle_blocked ?? null,
  canary: {
    participants: m.canary?.participants ?? 0,
    no_baseline: list(m.canary?.no_baseline),
    paused: m.canary?.paused ?? 0,
    scopes: list(m.canary?.scopes).map((s) => ({ ...s, scope: s.scope ?? NO_SCOPE })),
    live:list(m.canary?.live).map((l) => ({ ...l, scope: l.scope ?? NO_SCOPE, observed: completeObserved(l.observed) })),
    demotions: list(m.canary?.demotions).map(completeCause),
  },
  expiry: { ...m.expiry, expiring: list(m.expiry?.expiring) },
});

/** 그사이 상태가 바뀌어 할 수 없게 된 요청 — 같은 물음을 다시 보내도 되지 않는다 */
export const isRsiConflict = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 409;

const errorOf = (e: unknown) => (e instanceof ApiError ? (e.body as { error?: { code?: unknown; details?: { reasons?: unknown; matched?: unknown } | null } } | null | undefined)?.error : null);

const REFUSED_STATUSES: readonly number[] = [409, 429, 503];
/** 거절했거나(409) 지금 하지 못한(429·503) 까닭의 코드 — `RSI_ALREADY_DECIDED` 면 `already_decided`. 까닭을 코드로 주지 않는 서버면 null */
export function rsiRefusalCode(e: unknown): string | null {
  const code = e instanceof ApiError && REFUSED_STATUSES.includes(e.status) ? errorOf(e)?.code : null;
  return typeof code === "string" && code.startsWith("RSI_") ? code.slice("RSI_".length).toLowerCase() : null;
}

/** 직접 쓴 후보를 저장하지 않은 까닭 모두와 겹치거나 부딪힌 지침(`candidate:<id>`) — 까닭의 목록이 없는 거절이면 null */
export function rsiWriteRefusal(e: unknown): { reasons: string[]; matched: string[] } | null {
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  const details = errorOf(e)?.details;
  const reasons = strings(details?.reasons);
  return reasons.length > 0 ? { reasons, matched: strings(details?.matched) } : null;
}

/**
 * 조회 — 경로가 없으면(404) null. `key` 는 그 응답이 꼭 갖는 필드로, 없으면 다른 모양의 응답이라 역시 null 이다.
 * `complete` 는 그 밖의 빠진 필드를 채운다.
 */
async function read<T extends object>(path: string, key: keyof T & string, complete: (data: T) => T = (data) => data, options?: { redirectOnUnauthorized: boolean }): Promise<T | null> {
  try {
    const data = (await ApiClient.get<ApiSuccess<T>>(path, options))?.data;
    return data && typeof data === "object" && data[key] !== undefined && data[key] !== null ? complete(data) : null;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

const queryOf = (params: Record<string, string | undefined>): string => {
  const query = new URLSearchParams(Object.entries(params).filter((p): p is [string, string] => Boolean(p[1]))).toString();
  return query ? `?${query}` : "";
};

export const RsiAdminApi = {
  config: () => read<RsiConfig>(`${BASE}/config`, "enabled", completeConfig),
  /** 사이드바도 묻는다 — 만료된 탭을 로그인 화면으로 보내지 않는다 */
  events: (since: string | null) => read<RsiEvents>(`${BASE}/events${queryOf({ since: since ?? undefined })}`, "unread", completeEvents, { redirectOnUnauthorized: false }),
  killSwitch: async () => (await read<{ killSwitch: RsiKillSwitch }>(`${BASE}/kill-switch`, "killSwitch"))?.killSwitch ?? null,
  setKillSwitch: (engaged: boolean, reason: string) => ApiClient.post(`${BASE}/kill-switch`, { engaged, reason }),
  candidates: ({ status, scope, surface }: RsiCandidateFilter) =>
    read<RsiCandidateList>(`${BASE}/candidates${queryOf({ status, scope, surface })}`, "candidates", completeList),
  candidate: (id: string) => read<RsiCandidateDetail>(`${BASE}/candidates/${encodeURIComponent(id)}`, "candidate", completeDetail),
  /** 직접 쓴 글을 초안으로 올린다 — 비평 모델을 부르면 1분까지 걸린다 */
  writeCandidate: async (body: RsiWrittenCandidate) => (await ApiClient.post<ApiSuccess<{ id: string; critique: string | null }>>(`${BASE}/candidates`, body)).data,
  /** `to` 는 화면이 보여 준 다음 단계, `review_hash` 는 승인자가 본 내용의 지문(승인에만) — 그사이 바뀌었으면 서버가 409 로 막는다 */
  act: (id: string, action: RsiAction, body: { reason: string; to?: string; review_hash?: string }) =>
    ApiClient.post(`${BASE}/candidates/${encodeURIComponent(id)}/${action}`, body),
  /** 승인을 기다리는 후보 수 — 세지 못하면 null */
  waiting: async () => (await read<RsiCandidateList>(`${BASE}/candidates${queryOf({ status: "gated", limit: "1" })}`, "counts"))?.counts.gated ?? null,
  rubrics: (status: string) => read<{ rubrics: RsiRubric[] }>(`${BASE}/rubrics${queryOf({ status })}`, "rubrics", ({ rubrics }) => ({ rubrics: list(rubrics).map(completeRubric) })),
  /**
   * 루브릭의 글은 만든 뒤 바뀌지 않아 본 내용의 지문이 필요 없다. 대신 정한 사람이 본 상태(`from`)를 보낸다 — 그사이 바뀌었으면
   * 서버가 409(`already_decided`)로 물려, 늦게 닿은 앞의 결정이 뒤의 결정을 뒤집지 못한다.
   */
  reviewRubric: ({ id, status }: Pick<RsiRubric, "id" | "status">, decision: "accept" | "reject", reason: string) =>
    ApiClient.post(`${BASE}/rubrics/${encodeURIComponent(id)}/review`, { decision, reason, from: status }),
  suggestions: (status: string) => readSuggestions(status),
  /** 정리 제안만 아는 서버는 `kind=issue` 를 400 으로 돌려준다 — 없는 기능이지 오류가 아니다 */
  issueDrafts: async (status: string) => {
    try {
      return await readSuggestions(status, ISSUE);
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) return null;
      throw e;
    }
  },
  /** `retire` 는 충돌에서 강등할 쪽의 후보 id — 충돌을 받아들일 때만 보낸다 */
  decideSuggestion: async (id: string, decision: "accept" | "dismiss", body: { reason: string; retire?: string }) =>
    (await ApiClient.post<ApiSuccess<RsiSuggestionOutcome>>(`${BASE}/suggestions/${encodeURIComponent(id)}/${decision}`, body)).data,
  runCycle: async (budgetTokens: number) => (await ApiClient.post<ApiSuccess<{ id: string }>>(`${BASE}/cycles/run`, { budget_tokens: budgetTokens })).data.id,
  cycles: () => read<{ cycles: RsiCycle[] }>(`${BASE}/cycles${queryOf({ limit: String(RSI_RECENT_CYCLES) })}`, "cycles", ({ cycles }) => ({ cycles: list(cycles).map(completeCycle) })),
  metrics: (days: number) => read<RsiMetrics>(`${BASE}/metrics${queryOf({ days: String(days) })}`, "candidates", completeMetrics),
  participants: () => read<RsiParticipants>(`${BASE}/canary/participants`, "participants"),
};

/** 카나리 참여 — 로그인한 본인의 설정(관리자 경로가 아니다) */
export const RsiCanaryApi = {
  get: () => read<RsiCanaryOptIn>(CANARY_PATH, "opted_in"),
  set: async (optedIn: boolean): Promise<RsiCanaryOptIn> => (await ApiClient.put<ApiSuccess<RsiCanaryOptIn>>(CANARY_PATH, { opted_in: optedIn })).data,
};

/** 개선용 신호 수집 — 로그인한 본인의 설정(관리자 경로가 아니다). 끄면 모은 신호도 지워진다 */
/** 저장은 둘 다 같은 것을 다시 보내도 된다 — 답이 없으면 끊는다(고지는 화면을 덮는 창이라 답을 끝없이 기다리면 닫을 수 없다) */
const saveCollection = async (send: (options: { signal: AbortSignal }) => Promise<ApiSuccess<RsiCollection>>): Promise<RsiCollection> =>
  (await withDeadline(CLIENT_TIMING.RSI_COLLECTION_SAVE_TIMEOUT_MS, (signal) => send({ signal }))).data;

export const RsiCollectionApi = {
  get: () => read<RsiCollection>(COLLECTION_PATH, "collecting"),
  set: (collecting: boolean) => saveCollection((options) => ApiClient.put(COLLECTION_PATH, { collecting }, options)),
  markNoticeSeen: () => saveCollection((options) => ApiClient.post(`${COLLECTION_PATH}/notice-seen`, { version: RSI_NOTICE_VERSION }, options)),
};

/** react-query 키 — 결정·전환 뒤에는 `all` 을 무효화해 떠 있는 화면이 모두 다시 읽는다 */
export const rsiKeys = {
  all: ["rsi"] as const,
  config: ["rsi", "config"] as const,
  events: (since: string | null) => ["rsi", "events", since] as const,
  killSwitch: ["rsi", "kill-switch"] as const,
  candidates: (filter: RsiCandidateFilter) => ["rsi", "candidates", filter] as const,
  candidate: (id: string) => ["rsi", "candidate", id] as const,
  waiting: ["rsi", "waiting"] as const,
  rubrics: (status: string) => ["rsi", "rubrics", status] as const,
  suggestions: (status: string) => ["rsi", "suggestions", status] as const,
  issueDrafts: (status: string) => ["rsi", "issue-drafts", status] as const,
  cycles: ["rsi", "cycles"] as const,
  metrics: (days: number) => ["rsi", "metrics", days] as const,
  participants: ["rsi", "participants"] as const,
  canary: ["rsi", "canary-opt-in"] as const,
  collection: ["rsi", "collection"] as const,
};
