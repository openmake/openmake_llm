/**
 * RSI 카나리·지표·설정·계보 보기 — 기준선 대비 지표와 자동 강등, 나눌 것이 없는 비율, 읽기 전용 값.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { fail, mount, ok, type Routes } from './install-harness';
import { BASE, byLabel, choose, config, emptyMetrics, frame, metrics, observed, routes, testId } from './rsi-fixtures';
import { CanaryDashboard } from '../../apps/web/components/admin/rsi/canary-dashboard';
import { MetricsView } from '../../apps/web/components/admin/rsi/metrics-view';
import { SettingsView } from '../../apps/web/components/admin/rsi/settings-view';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { RsiAdminApi, rsiKeys } from '../../apps/web/lib/rsi-admin';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const METRICS = `GET ${BASE}/metrics`;

function Settings() {
  return <SettingsView query={useQuery({ queryKey: rsiKeys.config, queryFn: RsiAdminApi.config })} />;
}

test('카나리: 단계별 지침과 기준선 대비 지표, 자동 강등과 사람의 강등을 나눠 보인다', async () => {
  const v = await mount(frame(<CanaryDashboard config={config()} />), routes());
  try {
    const doc = v.window.document;
    // 넓은 단계가 위
    assert.deepEqual([...doc.querySelectorAll('[data-step]')].map((s) => s.getAttribute('data-step')), ['active', 'canary:admin']);
    const row = doc.querySelector('[data-observed="12"]')!.textContent!;
    for (const part of ['83%', '기준 86% · -3%p', '8%', '기준 5% · +3%p', '-5%', t.canary.states.breached]) assert.ok(row.includes(part), `${part} — ${row}`);
    assert.ok(doc.querySelector('[data-observed="15"]')!.textContent!.includes(t.canary.notObserved));
    assert.equal(doc.querySelector('[data-observed="12"] a')!.getAttribute('href'), '/admin/rsi?candidate=12');
    const demotions = [...testId(v, 'rsi-demotions')!.querySelectorAll('tbody tr')].map((r) => r.textContent!);
    assert.ok(demotions[0].includes(t.actorSystem) && demotions[0].includes(t.reasons.success_drop) && demotions[0].includes(t.steps.canary_opt_in));
    assert.ok(!demotions[1].includes(t.actorSystem) && demotions[1].includes('사용자 불만'));
    assert.match(v.text(), /성공률이 -5%p 이하로 내려가거나 거부율이 \+4%p 이상/);
    assert.ok(!v.text().includes(t.canary.injectionOff));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('카나리: 어긴 기준을 적고, 서버가 주면 자동 강등이 견주는 토큰 중앙값과 그 기준을 보인다', async () => {
  const base = metrics();
  const seen = observed({ state: 'breached', median_tokens: 30000, baseline: { ...observed().baseline!, median_tokens: 20000 }, violations: ['success_drop', 'tokens_rise'] });
  const live = base.canary.live.map((l) => (l.candidate_id === '12' ? { ...l, observed: seen } : l));
  const v = await mount(frame(<CanaryDashboard config={config({ canary_limits: { ...config().canary_limits!, tokens_rise: 0.5 } })} />), routes({ [`GET ${BASE}/metrics`]: () => ok({ ...base, canary: { ...base.canary, live } }) }));
  try {
    const row = v.window.document.querySelector('[data-observed="12"]')!;
    assert.deepEqual([...row.querySelectorAll('li')].map((li) => li.textContent), [t.reasons.success_drop, t.reasons.tokens_rise]);
    assert.ok(row.textContent!.includes('3만') && row.textContent!.includes('+50%'), row.textContent!);
    const head = row.closest('table')!.querySelector('thead')!.textContent!;
    assert.ok(head.includes(t.canary.medianTokens) && !head.includes(t.canary.avgTokens), head);
    assert.match(v.text(), /토큰 중앙값이 \+50% 이상 늘어도 강등/);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('카나리: 감시가 마지막으로 본 때를 적는다 — 주지 않는 서버면 비워 둔다', async () => {
  const base = metrics();
  const at = '2026-12-25T03:05:00.000Z';
  const live = base.canary.live.map((l) => (l.candidate_id === '12' ? { ...l, observed: observed({ observed_at: at }) } : l));
  const label = t.canary.observedAt.replace('{time}', '').trim();
  const state = (v: Awaited<ReturnType<typeof mount>>) => v.window.document.querySelector('[data-observed="12"]')!.textContent!;
  const v = await mount(frame(<CanaryDashboard config={config()} />), routes({ [METRICS]: () => ok({ ...base, canary: { ...base.canary, live } }) }));
  try {
    assert.ok(state(v).includes(label), state(v));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
  const old = await mount(frame(<CanaryDashboard config={config()} />), routes());
  try {
    assert.ok(!state(old).includes(label), state(old));
  } finally { await old.cleanup(); }
});

test('카나리: 언제 멈추고 언제 내리는지 서버가 준 값으로 적는다 — 주지 않은 기준은 적지 않는다', async () => {
  const v = await mount(frame(<CanaryDashboard config={config()} />), routes());
  try {
    assert.match(v.text(), /\(표본 40건부터\).*표준오차의 2\.5배도.*안전 이벤트는 한 건이면 일시 중지하고, 서로 다른 사용자 3명 이상/);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
  const { min_standard_errors: _, safety_demote_users: __, ...early } = config().canary_limits!;
  const old = await mount(frame(<CanaryDashboard config={config({ canary_limits: early })} />), routes());
  try {
    assert.ok(!old.text().includes('표준오차') && !old.text().includes('서로 다른 사용자'), old.text());
  } finally { await old.cleanup(); }
});

test('카나리: 누구의 일과 견준 기준선인지 적는다', async () => {
  const base = metrics();
  for (const audience of ['admin', 'opt_in', 'all'] as const) {
    const live = base.canary.live.map((l) => ({ ...l, observed: observed({ audience }) }));
    const v = await mount(frame(<CanaryDashboard config={config()} />), routes({ [METRICS]: () => ok({ ...base, canary: { ...base.canary, live } }) }));
    try { assert.ok(v.text().includes(t.canary.audiences[audience]), audience); } finally { await v.cleanup(); }
  }
});

test('카나리: 답에 달린 좋아요·싫어요를 적고, 견줄 기준이 없는 표면은 자동 강등이 반쪽임을 알린다 — 모르는 서버면 둘 다 없다', async () => {
  const m = metrics();
  const [live] = m.canary.live;
  const draw = async (over: object, seen: object) => {
    const v = await mount(frame(<CanaryDashboard config={config()} />), routes({ [`GET ${BASE}/metrics`]: () => ok({ ...m, canary: { ...m.canary, ...over, live: [{ ...live, observed: observed(seen) }] } }) }));
    try {
      await v.until(() => v.window.document.querySelector('[data-observed]') !== null, '관측');
      assert.deepEqual(v.intlErrors, []);
      return { row: v.window.document.querySelector('[data-observed]')!.textContent!, notice: testId(v, 'rsi-no-baseline')?.textContent };
    } finally { await v.cleanup(); }
  };
  const text = (liked: number, disliked: number) => t.canary.feedback.replace('{liked}', String(liked)).replace('{disliked}', String(disliked));
  const shown = await draw({ no_baseline: ['chat'] }, { liked: 0, disliked: 2 });
  assert.ok(shown.row.includes(text(0, 2)), shown.row);
  assert.equal(shown.notice, t.canary.noBaseline.replace('{surface}', t.surfaces.chat));
  for (const [over, seen] of [[{}, {}], [{ no_baseline: [] }, { liked: 0, disliked: 0 }]]) {
    const none = await draw(over, seen);
    assert.ok(!none.row.includes(t.canary.feedback.split(' ')[0]), none.row);
    assert.equal(none.notice, undefined);
  }
});

test('카나리: 범위별로 적용 중인 수와 넘쳐서 빠진 횟수를 보인다 — 없으면 칸도 없다', async () => {
  const v = await mount(frame(<CanaryDashboard config={config()} />), routes());
  try {
    const rows = [...testId(v, 'rsi-scopes')!.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent));
    assert.deepEqual(rows, [
      [`${t.scopeTypes.task_type} sandbox:interactive`, t.surfaces.agent_task, '6', '17'],
      [`${t.scopeTypes.model} model-a`, t.surfaces.chat, '1', '0'],
    ]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
  const none = await mount(frame(<CanaryDashboard config={config()} />), routes({ [METRICS]: () => ok(emptyMetrics()) }));
  try { assert.ok(testId(none, 'rsi-scopes') === null); } finally { await none.cleanup(); }
});

test('카나리: 지침이 걸린 횟수와 자주 넘치는 범위 — 몇 번 넘친 것만으로 강조하지 않고, 이 수를 모르는 서버면 칸을 두지 않는다', async () => {
  const base = metrics();
  const [often, rare] = base.canary.scopes;
  const scopes = [{ ...often, turns: 40, overflow: 17, crowded: true }, { ...rare, turns: 900, overflow: 2, crowded: false }];
  const v = await mount(frame(<CanaryDashboard config={config()} />), routes({ [METRICS]: () => ok({ ...base, canary: { ...base.canary, scopes } }) }));
  try {
    const table = testId(v, 'rsi-scopes')!;
    assert.ok([...table.querySelectorAll('th')].some((th) => th.textContent === t.canary.scopeTurns));
    const rows = [...table.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].slice(3));
    assert.deepEqual(rows.map((r) => r.map((td) => td.textContent)), [['40', `17${t.canary.scopeCrowded}`], ['900', '2']]);
    assert.deepEqual(rows.map((r) => r[1].className.includes('text-warn')), [true, false]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
  const older = await mount(frame(<CanaryDashboard config={config()} />), routes());
  try {
    const table = testId(older, 'rsi-scopes')!;
    assert.equal(table.textContent!.includes(t.canary.scopeTurns), false);
    assert.ok(table.querySelector('tbody td:last-child')!.className.includes('text-warn'), '넘침이 잦은지 모르면 넘친 것을 강조한다');
  } finally { await older.cleanup(); }
});

test('카나리: 열어 두면 주기적으로 다시 읽는다', async () => {
  const timing = CLIENT_TIMING as { RSI_CANARY_REFRESH_MS: number };
  const before = timing.RSI_CANARY_REFRESH_MS;
  timing.RSI_CANARY_REFRESH_MS = 20;
  const v = await mount(frame(<CanaryDashboard config={config()} />), routes());
  try {
    await v.until(() => v.calls.filter((c) => c.path.startsWith(`${BASE}/metrics`)).length >= 3, '다시 읽음');
  } finally { timing.RSI_CANARY_REFRESH_MS = before; await v.cleanup(); }
});

test('카나리: 아무것도 없으면 빈 상태, 주입이 꺼져 있으면 알린다. 참여자는 펼칠 때 읽는다', async () => {
  const empty = await mount(frame(<CanaryDashboard config={config({ injection_enabled: false })} />), routes({ [METRICS]: () => ok(emptyMetrics()) }));
  try {
    for (const part of [t.canary.empty, t.canary.noDemotions, t.canary.injectionOff]) assert.ok(empty.text().includes(part), part);
    assert.ok(empty.byText('button', t.canary.showParticipants) === undefined, '참여자가 없으면 펼칠 것도 없다');
  } finally { await empty.cleanup(); }

  const v = await mount(frame(<CanaryDashboard config={config()} />), routes({
    [`GET ${BASE}/canary/participants`]: () => ok({ total: 1, participants: [{ user_id: '3', username: 'tester', opted_in_at: '2026-12-25T01:00:00.000Z' }] }),
  }));
  const asked = () => v.calls.some((c) => c.path.includes('/participants'));
  try {
    assert.equal(asked(), false);
    await v.click(v.button(t.canary.showParticipants));
    await v.until(() => v.text().includes('tester'), '참여자');
  } finally { await v.cleanup(); }
});

test('지표: 승격률·거부 사유·평가 비용·승인 소요·만료를 보이고 기간을 바꾸면 다시 묻는다', async () => {
  const v = await mount(frame(<MetricsView />), routes());
  try {
    const stats = testId(v, 'rsi-stats')!.textContent!;
    for (const part of ['25%', '3050만', '0.02', '6.5시간']) assert.ok(stats.includes(part), `${part} — ${stats}`);
    const rejections = testId(v, 'rsi-rejections')!.textContent!;
    for (const part of [t.reasons.duplicate, `${t.conditions.sealed}: ${t.reasons.no_gain}`, 'brand_new_code', `${t.rejectionStages.critic} 5`]) assert.ok(rejections.includes(part), part);
    assert.ok(!rejections.includes(t.rejectionStages.expiry), '0건인 단계는 뺀다');
    for (const part of ['+2%p ~ +16%p', t.metrics.reevaluatedNo, `#7 · ${t.cycleStatuses.completed}`, '41,000 / 200,000']) assert.ok(v.text().includes(part), part);
    await choose(v, byLabel(v, 'select', t.metrics.period), '90');
    await v.until(() => v.calls.at(-1)!.path === `${BASE}/metrics?days=90`, '90일로 다시 물음');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('지표: 고지를 확인한 사용자와 그중 신호 수집을 켜 둔 사용자의 수를 보인다 — 주지 않는 서버면 줄이 없다', async () => {
  for (const notice of [{ seen: 1100, collecting: 0, total_active: 1200 }, { seen: 1100, total_active: 1200 }, undefined]) {
    const v = await mount(frame(<MetricsView />), routes({ [METRICS]: () => ok({ ...metrics(), notice }) }));
    try {
      await v.until(() => v.text().includes(t.metrics.finishedTasks), '지표');
      assert.equal(v.text().includes(`${t.metrics.noticeSeen}1,100 / 1,200명`), notice !== undefined);
      assert.equal(v.text().includes(t.metrics.noticeSeen), notice !== undefined);
      assert.equal(v.text().includes(`${t.metrics.noticeCollecting}0 / 1,100명`), notice?.collecting === 0);
      assert.equal(v.text().includes(t.metrics.noticeCollecting), notice?.collecting === 0);
    } finally { await v.cleanup(); }
  }
});

test('지표: 재평가는 "통과했는지"로 적는다 — 재 봤지만 넘지 못한 것을 안 한 것으로 적지 않고, 만료로 강등된 까닭을 우리말로 보인다', async () => {
  const base = metrics();
  const expiring = [
    { candidate_id: '15', step: 'active', expires_at: '2027-01-01T00:00:00.000Z', reevaluated: false },
    { candidate_id: '16', step: 'canary:all', expires_at: '2027-01-02T00:00:00.000Z', reevaluated: true },
  ];
  const by_reason = [{ reason: 'reevaluation_failed', count: 2 }, { reason: 'not_reevaluated', count: 1 }, { reason: 'schema:x\u202Ey', count: 1 }];
  const v = await mount(frame(<MetricsView />), routes({ [METRICS]: () => ok({ ...base, rejections: { ...base.rejections, by_reason }, expiry: { ...base.expiry, expiring } }) }));
  try {
    const row = (id: string) => [...v.window.document.querySelectorAll('tr')].find((r) => r.textContent!.startsWith(`#${id}`))!.textContent!;
    assert.match(row('15'), /통과한 기록 없음.*자동 강등/);
    assert.match(row('16'), /통과.*자동 연장/);
    assert.ok(!row('15').includes('안 함'), row('15'));
    const rejections = testId(v, 'rsi-rejections')!.textContent!;
    assert.ok(!rejections.includes('reevaluation_failed') && rejections.includes(t.reasons.reevaluation_failed), rejections);
    assert.ok(rejections.includes(t.reasons.not_reevaluated), rejections);
    assert.equal(testId(v, 'rsi-rejections')!.querySelector('[data-hidden-char]')?.textContent, 'U+202E', '이유에 붙은 필드 이름의 숨은 글자');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('지표: 아직 없으면 비율은 0% 가 아니라 "—" 이고, 오류와 없는 서버를 구분한다', async () => {
  const v = await mount(frame(<MetricsView />), routes({ [METRICS]: () => ok(emptyMetrics()) }));
  try {
    const stats = testId(v, 'rsi-stats')!.textContent!;
    assert.equal(stats.split('—').length - 1, 4);
    assert.ok(!stats.includes('0%') && !stats.includes('NaN'));
    for (const part of [t.metrics.noRejections, t.metrics.noExpiring, t.metrics.noCycle]) assert.ok(v.text().includes(part), part);
  } finally { await v.cleanup(); }
  for (const [status, alert] of [[500, true], [404, false]] as const) {
    const other = await mount(frame(<MetricsView />), routes({ [METRICS]: () => fail(status, 'X', '이유') }));
    try {
      await other.until(() => other.text().includes(alert ? '이유' : t.state.unavailable), String(status));
      assert.equal(other.window.document.querySelector('[role="alert"]') !== null, alert);
    } finally { await other.cleanup(); }
  }
});

test('설정: 지금 값과 환경변수 이름을 읽기 전용으로 보인다', async () => {
  const v = await mount(frame(<Settings />), routes());
  try {
    const table = testId(v, 'rsi-settings')!;
    assert.equal(table.querySelectorAll('input, button, select, textarea, [role="switch"]').length, 0, '바꾸는 요소가 없다');
    const row = (env: string) => [...table.querySelectorAll('tbody tr')].find((r) => r.querySelector('code')?.textContent === env)?.textContent ?? '';
    for (const [env, value] of [
      ['RSI_ENABLED', t.on], ['RSI_AUTO_PROMOTE', t.off], ['RSI_KILL_SWITCH', t.off], ['RSI_CYCLE_BUDGET_TOKENS', '200,000 토큰'], ['RSI_EVAL_BUDGET_CHAT_TOKENS', '10,000,000 토큰'],
      ['RSI_CANDIDATE_TTL_DAYS', '90일'], ['RSI_EVIDENCE_RETENTION_DAYS', '60일'], ['RSI_RUBRIC_DRAFT_RETENTION_DAYS', '30일'], ['RSI_CANARY_STAGES', `${t.steps.canary_admin} → ${t.steps.canary_opt_in}`],
      ['RSI_ALLOW_SINGLE_ORG_EVIDENCE', t.off], ['RSI_PROPOSE_SKILL_REVISIONS', t.on], ['RSI_CODE_AGENT_SURFACE_ENABLED', t.on],
    ]) assert.ok(row(env).includes(value), `${env}: ${row(env)}`);
    assert.equal(table.querySelector('a')!.getAttribute('href'), '/admin/system-settings');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('설정: 서버가 주지 않은 스위치를 꺼짐으로 적지 않는다', async () => {
  const { allows_single_org_evidence: _, proposes_skill_revisions: __, cycle_enabled: ___, code_agent_surface: ____, ...early } = config();
  const v = await mount(frame(<Settings />), routes({ [`GET ${BASE}/config`]: () => ok(early) }));
  try {
    const rows = [...testId(v, 'rsi-settings')!.querySelectorAll('tbody tr')].map((r) => r.textContent!);
    for (const env of ['RSI_ALLOW_SINGLE_ORG_EVIDENCE', 'RSI_PROPOSE_SKILL_REVISIONS', 'RSI_CYCLE_ENABLED', 'RSI_CODE_AGENT_SURFACE_ENABLED']) {
      const text = rows.find((r) => r.includes(env))!;
      assert.ok(text.includes('—') && !text.includes(t.off), text);
    }
  } finally { await v.cleanup(); }
});

test('영어 문구로도 빠짐없이 그린다', async () => {
  const v = await mount(frame(<><CanaryDashboard config={config({ injection_enabled: false })} /><MetricsView /><Settings /></>), routes() as Routes, { locale: 'en', messages: en });
  try {
    for (const part of [en.adminRsi.canary.states.breached, en.adminRsi.metrics.promotionRate, en.adminRsi.settings.rows.ttl]) assert.ok(v.text().includes(part), part);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
