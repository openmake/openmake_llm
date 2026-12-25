/**
 * RSI 응답의 견본(`rsi-admin-api-examples.json`)과 화면의 대조 — 화면 타입(`lib/rsi-admin`)이 견본의 필드를 하나라도 모르거나, 견본에 없는
 * 필드를 기대하면 실패한다. 견본이 서버 계약과 맞는지는 `apps/api/src/__tests__/web/rsi-admin-api-examples.test.ts` 가 본다. 계약이 바뀌면 견본부터 바꾼다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import React, { type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import ts from 'typescript';
import { mount, ok } from './install-harness';
import { BASE, frame, routes } from './rsi-fixtures';
import examples from './rsi-admin-api-examples.json';
import { CanaryDashboard } from '../../apps/web/components/admin/rsi/canary-dashboard';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import { CandidateQueue } from '../../apps/web/components/admin/rsi/candidate-queue';
import { MetricsView } from '../../apps/web/components/admin/rsi/metrics-view';
import { SettingsView } from '../../apps/web/components/admin/rsi/settings-view';
import { IssueDraftsView, SuggestionsView } from '../../apps/web/components/admin/rsi/suggestions-view';
import { RsiCanaryOptIn } from '../../apps/web/components/settings/rsi-canary-opt-in';
import { RsiCollectionSetting } from '../../apps/web/components/settings/rsi-collection';
import { RsiAdminApi, rsiKeys } from '../../apps/web/lib/rsi-admin';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const WEB = resolve(process.cwd(), 'apps/web');

/** 견본마다 맞춰 볼 타입. `Full` 은 화면이 "없을 수도 있다"고 둔 필드까지 견본에 있어야 한다는 뜻이다 */
const TYPES = {
  config: 'Full<Api.RsiConfig>',
  queue: 'Full<Api.RsiCandidateList>',
  // 동작에 따라 `to` 가 없고, 고칠 여지와 봉인을 열 조건은 끝낸 탐색에만 있다
  detail: `Full<Omit<Api.RsiCandidateDetail, 'actions' | 'evaluations'>> & Pick<Api.RsiCandidateDetail, 'actions'>
    & { evaluations: (Full<Omit<Api.RsiEvaluation, 'headroom' | 'opening'>> & Pick<Api.RsiEvaluation, 'headroom' | 'opening'>)[] }`,
  pilotEvaluation: 'Full<Api.RsiEvaluation>',
  metrics: 'Full<Api.RsiMetrics>',
  observed: 'Full<Api.RsiObserved>',
  events: 'Full<Api.RsiEvents>',
  canary: 'Full<Api.RsiCanaryOptIn>',
  participants: 'Full<Api.RsiParticipants>',
  // `deleted` 는 바꿨을 때만 온다
  collection: 'Api.RsiCollection',
  collectionOff: 'Full<Api.RsiCollection>',
  suggestions: 'Full<Api.RsiSuggestionList>',
  issues: 'Full<Api.RsiSuggestionList>',
  decidedSuggestion: 'Api.RsiSuggestionOutcome',
} as const;
type Name = keyof typeof TYPES;

/** 응답들을 화면 타입의 값으로 적어 컴파일한다. 이름마다 오류 글을 돌려준다 — 없으면 빈 목록 */
function mismatches(responses: Array<[Name, unknown]>): string[][] {
  const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(resolve(WEB, 'tsconfig.json'), ts.sys.readFile).config, ts.sys, WEB);
  const sources = new Map(responses.map(([name, body], i) => [resolve(WEB, 'lib', `rsi-example-${i}.ts`), `
    import type * as Api from './rsi-admin';
    type Full<T> = T extends (infer U)[] ? Full<U>[] : T extends object ? { [K in keyof T]-?: Full<T[K]> } : T;
    export const example: ${TYPES[name]} = ${JSON.stringify(body)};
  `]));
  const compiler: ts.CompilerOptions = { ...options, noEmit: true, incremental: false, skipLibCheck: true, types: [] };
  const host = ts.createCompilerHost(compiler);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (file) => sources.has(file) || fileExists(file);
  host.readFile = (file) => sources.get(file) ?? readFile(file);
  host.getSourceFile = (file, version, ...rest) => {
    const text = sources.get(file);
    return text === undefined ? getSourceFile(file, version, ...rest) : ts.createSourceFile(file, text, version);
  };
  const program = ts.createProgram([...sources.keys()], compiler, host);
  return [...sources.keys()].map((file) => ts.getPreEmitDiagnostics(program, program.getSourceFile(file)).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')));
}

test('문서의 예시 응답을 화면 타입이 남김없이 읽는다 — 모르는 필드도, 견본에 없는 필드도 찾아낸다', () => {
  const names = Object.keys(TYPES) as Name[];
  // 대조가 헛돌지 않는지도 함께 본다: 서버가 필드를 더했을 때와 뺐을 때
  const { paused_at: _, ...lost } = examples.queue.candidates[0];
  const added = { ...examples.metrics, canary: { ...examples.metrics.canary, brand_new: 1 } };
  const results = mismatches([...names.map((name): [Name, unknown] => [name, examples[name]]), ['metrics', added], ['queue', { ...examples.queue, candidates: [lost] }]]);
  assert.deepEqual(Object.fromEntries(names.map((name, i) => [name, results[i]])), Object.fromEntries(names.map((name) => [name, []])));
  assert.match(results.at(-2)!.join('\n'), /brand_new/);
  assert.match(results.at(-1)!.join('\n'), /paused_at/);
});

function Settings() {
  return <SettingsView query={useQuery({ queryKey: rsiKeys.config, queryFn: RsiAdminApi.config })} />;
}
const watched = { ...examples.metrics, canary: { ...examples.metrics.canary, live: examples.metrics.canary.live.map((l) => ({ ...l, observed: examples.observed })) } };
const SCREENS: Array<[string, ReactNode, string[]]> = [
  ['큐', <CandidateQueue key="q" filter={{}} onFilter={() => {}} />, [examples.queue.candidates[0].hypothesis, 'sandbox:interactive', t.verdicts.pass]],
  ['상세', <CandidateDetail key="d" id="12" />, ['파일을 고치기 전에', t.steps.canary_admin, 'agent-task/case-b', t.reasons.tokens_over_limit]],
  ['카나리', <CanaryDashboard key="c" config={examples.config as never} />, ['83%', t.canary.audiences.admin, '표준오차의 2.5배', t.reasons.success_drop]],
  ['지표', <MetricsView key="m" />, ['25%', t.reasons.duplicate]],
  ['정리 제안', <SuggestionsView key="g" />, ['합친 글', t.suggestions.reasons.duplicate, '#31']],
  ['이슈 초안', <IssueDraftsView key="i" />, ['문서 변환 도구가 되풀이해 시간을 넘긴다', t.issues.reasons.widespread_error, `${t.detail.rubric} #8`]],
  ['설정', <Settings key="s" />, ['RSI_PROPOSE_SKILL_REVISIONS', '200,000 토큰']],
  ['본인 설정', <React.Fragment key="u"><RsiCollectionSetting /><RsiCanaryOptIn /></React.Fragment>, [ko.settings.rsiCollection.inactive, ko.settings.rsiCanary.title]],
];
for (const [name, ui, parts] of SCREENS) {
  test(`문서의 예시 응답으로 그린다: ${name}`, async () => {
    const v = await mount(frame(ui), routes({
      [`GET ${BASE}/config`]: () => ok(examples.config),
      [`GET ${BASE}/candidates`]: () => ok(examples.queue),
      [`GET ${BASE}/candidates/12`]: () => ok({ ...examples.detail, promotion: { ...examples.detail.promotion, observed: examples.observed } }),
      [`GET ${BASE}/metrics`]: () => ok(watched),
      [`GET ${BASE}/suggestions`]: () => ok({ suggestions: [...examples.suggestions.suggestions, ...examples.issues.suggestions] }),
      'GET /api/rsi/canary': () => ok(examples.canary),
      'GET /api/rsi/collection': () => ok(examples.collection),
    }));
    try {
      const text = v.text();
      for (const part of parts) assert.ok(text.includes(part), `${part} — ${text.slice(0, 600)}`);
      assert.ok(!/NaN|undefined|Invalid Date/.test(text), text);
      assert.ok(v.window.document.querySelector('[role="alert"]') === null);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  });
}

test('문서에 적힌 막힌 까닭과 이유 코드마다 사람이 읽을 글이 있다', () => {
  const blocked = [
    'not_judged', 'gate_not_passed', 'judgment_outdated', 'kind_not_supported', 'scope_not_supported', 'expired', 'already_decided', 'not_approved', 'widest', 'narrowest',
    'paused', 'not_paused', 'kill_switch',
  ];
  const reasons = [
    'not_evaluated', 'evaluation_running', 'evaluation_budget_exceeded', 'evaluation_invalid', 'inconsistent_record', 'regressed', 'sample_too_small', 'no_gain', 'interval_below_margin',
    'no_net_fix', 'anchor_regressed', 'anchor_below_margin', 'anchor_repeated_break', 'anchor_empty', 'safety_worse', 'safety_not_measured', 'cost_not_measured', 'tokens_over_limit', 'latency_over_limit',
    'unscoped', 'edit_budget', 'no_boundary', 'no_evidence', 'overlaps_guidance', 'kind_not_measurable', 'not_registered', 'candidate_changed', 'too_few_repeats', 'thresholds_missing',
    'thresholds_loosened', 'other_content_measured', 'registered_late', 'sealed_reused', 'case_disclosed', 'interrupted_too_often', 'ring0_unverified', 'ring0_changed', 'overfit', 'duplicate', 'conflict',
    'widens_scope', 'weakens_safety', 'identifying', 'rejected_before', 'rejected', 'demoted', 'safety_event', 'success_drop', 'denial_rise', 'tokens_rise', 'not_reevaluated', 'reevaluation_failed',
  ];
  assert.deepEqual(blocked.filter((code) => !(code in t.blocked)), []);
  assert.deepEqual(reasons.filter((code) => !(code in t.reasons)), []);
});
