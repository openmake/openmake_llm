/**
 * RSI 화면은 서버보다 먼저 또는 늦게 나갈 수 있다 — 응답에서 어느 필드가 빠지거나 null 이어도 보기가 죽지 않고 나머지를 그린다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { mount, ok } from './install-harness';
import { BASE, candidate, config, cycle, detail, frame, gate, lineageEdges, metrics, observed, paused, pilot, promoted, queue, routes, rubric, testId } from './rsi-fixtures';
import { CanaryDashboard } from '../../apps/web/components/admin/rsi/canary-dashboard';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import { CandidateQueue } from '../../apps/web/components/admin/rsi/candidate-queue';
import { CycleRuns } from '../../apps/web/components/admin/rsi/cycle-runs';
import { MetricsView } from '../../apps/web/components/admin/rsi/metrics-view';
import { LineageView } from '../../apps/web/components/admin/rsi/lineage-view';
import { RubricReview } from '../../apps/web/components/admin/rsi/rubric-review';
import { SettingsView } from '../../apps/web/components/admin/rsi/settings-view';
import { RsiAdminApi, rsiKeys } from '../../apps/web/lib/rsi-admin';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;

/** 필드 하나씩의 경로 — 배열은 첫 항목만 들여다본다 */
function pathsOf(value: unknown, at: string[] = []): string[][] {
  if (Array.isArray(value)) return value.length > 0 ? pathsOf(value[0], [...at, '0']) : [];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, v]) => [[...at, key], ...pathsOf(v, [...at, key])]);
}
/** 그 경로만 지우거나(undefined) null 로 바꾼 사본 */
function without(value: unknown, path: string[], to: null | undefined): unknown {
  const copy = structuredClone(value) as Record<string, unknown>;
  const parent = path.slice(0, -1).reduce((o, key) => o[key] as Record<string, unknown>, copy);
  if (to === undefined) delete parent[path.at(-1)!]; else parent[path.at(-1)!] = null;
  return copy;
}

function Settings() { return <SettingsView query={useQuery({ queryKey: rsiKeys.config, queryFn: RsiAdminApi.config })} />; }
function Canary() { return <CanaryDashboard config={useQuery({ queryKey: rsiKeys.config, queryFn: RsiAdminApi.config }).data} />; }

function Cycles() { return <CycleRuns config={useQuery({ queryKey: rsiKeys.config, queryFn: RsiAdminApi.config }).data} />; }

const review = gate({ breaks: { sealed: [], anchor: [], anchor_repeated: ['agent-task/case-c'] }, exchange: { success_gain_pp: 9, pp_per_token_percent: 0.7, pp_per_latency_percent: null } });
const rejection = { stage: 'admin', reasons: ['rejected'], note: 'x', created_at: '2026-12-25T01:00:00.000Z' };
const halted = { ...metrics(), canary: { ...metrics().canary, paused: 1, live: metrics().canary.live.map((l) => ({ ...l, paused_at: '2026-12-25T03:05:00.000Z', observed: paused().promotion!.observed })) } };
/** [보기, 화면, 경로, 응답] */
const SCREENS: Array<[string, ReactNode, string, object]> = [
  ['설정', <Settings key="s" />, 'config', config()],
  ['카나리의 기준', <Canary key="l" />, 'config', config()],
  ['카나리', <Canary key="c" />, 'metrics', metrics()],
  ['지표', <MetricsView key="m" />, 'metrics', metrics()],
  ['멈춘 지침이 있는 카나리', <Canary key="h" />, 'metrics', { ...halted, canary: { ...halted.canary, demotions: [] } }],
  ['멈춘 뒤 상세', <CandidateDetail key="w" id="12" />, 'candidates/12', paused()],
  ['루브릭', <RubricReview key="r" />, 'rubrics', { rubrics: [rubric('4', { evidence_summary: detail().evidence })] }],
  ['사이클의 예산', <Cycles key="b" />, 'config', config()],
  ['사이클', <Cycles key="y" />, 'cycles', { cycles: [cycle('7', { result: { ...cycle('7').result, proposals: { saved: 0, rejected: { duplicate: 2 }, skipped_for_budget: 1 }, proposals_blocked: 'pending_full', failed_rubrics: ['4'], error: 'error' } })] }],
  ['후보 큐', <CandidateQueue key="q" filter={{}} onFilter={() => {}} />, 'candidates', queue([candidate('12')])],
  ['승인 전 상세', <CandidateDetail key="d" id="12" />, 'candidates/12', detail({ gate: review, rejection })],
  ['탐색을 끝낸 상세', <CandidateDetail key="o" id="12" />, 'candidates/12', { ...detail(), evaluations: [pilot({ headroom: { ...pilot().headroom!, reason: '서버의 글' } })] }],
  ['승인 뒤 상세', <CandidateDetail key="p" id="12" />, 'candidates/12', promoted({ promotion: { ...promoted().promotion!, observed: observed({ median_tokens: 30000, violations: ['success_drop'] }) } })],
  ['계보', <LineageView key="l" />, 'candidates/12', detail({ lineage: { ...detail().lineage!, edges: lineageEdges().slice(2) } })],
];

for (const [name, ui, path, body] of SCREENS) {
  test(`${name}: 응답에서 어느 필드가 빠지거나 null 이어도 그린다`, async () => {
    for (const field of pathsOf(body)) for (const to of [undefined, null] as const) {
      const v = await mount(frame(ui), routes({ [`GET ${BASE}/${path}`]: () => ok(without(body, field, to)) }));
      try {
        assert.ok(v.window.document.querySelector('[role="alert"]') === null, field.join('.'));
        assert.ok(v.text().length > 0 && !/NaN|undefined|Invalid Date/.test(v.text()), `${field.join('.')} → ${v.text().slice(0, 300)}`);
        assert.deepEqual(v.intlErrors, [], field.join('.'));
      } finally { await v.cleanup(); }
    }
  });
}

test('카나리 기준이 없는 서버(감시 배포 전): 설정은 그 칸만 비우고, 카나리는 기준 안내를 뺀다', async () => {
  const { canary_limits: _, ...early } = config();
  const v = await mount(frame(<><Settings /><Canary /></>), routes({ [`GET ${BASE}/config`]: () => ok(early) }));
  try {
    const row = [...testId(v, 'rsi-settings')!.querySelectorAll('tbody tr')].find((r) => r.textContent!.startsWith(t.settings.rows.canaryLimits))!;
    assert.equal(row.querySelectorAll('td')[1].textContent, '—');
    assert.ok(testId(v, 'rsi-demotions'), '카나리의 나머지는 그대로');
  } finally { await v.cleanup(); }
});
