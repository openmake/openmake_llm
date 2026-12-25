/**
 * RSI 일시 중지 — 안전 이벤트로 멈춘 지침은 단계가 그대로라 적용 중인 것으로 읽히기 쉽다. 어디서나 멈췄다고 알리고,
 * 재개는 무엇이 일어났는지 보인 뒤에만 받는다. kill-switch 가 켜져 있으면 적용을 늘리는 단추를 미리 막는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import {
  BASE, candidate, CANARY_ACTIONS, config, confirmWith, detail, dialog, frame, GATED_ACTIONS, metrics, newClient, observed, paused, PAUSED_ACTIONS, PAUSED_AT,
  promoted, queue, routes, testId,
} from './rsi-fixtures';
import { CanaryDashboard } from '../../apps/web/components/admin/rsi/canary-dashboard';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import { CandidateQueue } from '../../apps/web/components/admin/rsi/candidate-queue';
import { MetricsView } from '../../apps/web/components/admin/rsi/metrics-view';
import { formatFull } from '../../apps/web/lib/date-format';
import type { RsiCandidateDetail } from '../../apps/web/lib/rsi-admin';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const PATH = `${BASE}/candidates/12`;
const open = (data: RsiCandidateDetail | (() => Response), over: Routes = {}, options = {}) =>
  mount(frame(<CandidateDetail id="12" />), routes({ [`GET ${PATH}`]: typeof data === 'function' ? data : () => ok(data), ...over }), options);
const action = (v: View, name: string) => v.window.document.querySelector<HTMLButtonElement>(`button[data-action="${name}"]`);
const why = (v: View, name: string) => v.window.document.getElementById(`rsi-blocked-${name}`)?.textContent;
const posts = (v: View) => v.calls.filter((c) => c.method === 'POST').map((c) => ({ path: c.path, body: c.body }));
const reads = (v: View) => v.calls.filter((c) => c.method === 'GET' && c.path === PATH).length;
const liveWith = (at: string | null, count: number) => {
  const base = metrics();
  const live = base.canary.live.map((l) => (l.candidate_id === '12' ? { ...l, paused_at: at, observed: observed({ state: 'breached', safety_events: 2, safety_users: 1 }) } : l));
  return { ...base, canary: { ...base.canary, paused: count, live } };
};

test('멈춘 후보의 상세: 멈췄다고 알리고, 멈춘 때·안전 이벤트의 수·까닭을 보인다. 넓히기는 막고 다음에 할 일을 적는다', async () => {
  const v = await open(paused());
  try {
    const notice = testId(v, 'rsi-paused')!.textContent!;
    for (const part of [t.paused.title, t.paused.help, formatFull(PAUSED_AT, 'ko'), '2건 · 사용자 1명', '안전 규칙에 막힌 도구 호출이 있었습니다']) assert.ok(notice.includes(part), `${part} — ${notice}`);
    assert.ok(v.window.document.querySelector('header')!.textContent!.includes(t.paused.badge), '제목 옆 배지');
    const row = v.window.document.querySelector('[data-observed]')!.textContent!;
    assert.ok(row.includes(t.canary.states.breachedPaused) && !row.includes('강등'), row);
    assert.deepEqual([action(v, 'resume')!.disabled, action(v, 'advance')!.disabled, action(v, 'rollback')!.disabled, action(v, 'demote')!.disabled], [false, true, false, false]);
    assert.equal(why(v, 'advance'), t.blocked.paused);
    // 이력 — 단계는 같고 일어난 일이 다르다
    const history = [...v.window.document.querySelectorAll('tbody tr')].map((r) => r.textContent!).filter((text) => text.includes(t.steps.canary_admin));
    assert.deepEqual(history.map((text) => text.includes(t.lineage.kinds.paused)), [false, true]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('재개: 무엇이 일어났는지 보인 뒤 사유를 받아 보내고, 다시 읽는다', async () => {
  let shown = paused();
  const v = await open(() => ok(shown), { [`POST ${PATH}/resume`]: () => { shown = promoted(); return ok({ id: '12', status: 'canary', step: 'canary:admin' }); } });
  try {
    await v.click(action(v, 'resume')!);
    const text = dialog(v)!.textContent!;
    for (const part of [t.actions.resumeConfirm, formatFull(PAUSED_AT, 'ko'), '2건 · 사용자 1명', '안전 규칙에 막힌 도구 호출이 있었습니다']) assert.ok(text.includes(part), `${part} — ${text}`);
    await confirmWith(v, '한 사용자의 요청 탓으로 확인함');
    await v.until(() => dialog(v) === null && testId(v, 'rsi-paused') === null, '재개됨');
    assert.deepEqual(posts(v), [{ path: `${PATH}/resume`, body: { reason: '한 사용자의 요청 탓으로 확인함' } }]);
    assert.ok(action(v, 'resume') === null, '멈추지 않은 지침에는 재개 단추가 없다');
    assert.ok(testId(v, 'rsi-actions')!.querySelector('[role="alert"]') === null, '성공했는데 바뀌었다고 알리지 않는다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('재개 창: 열 때 다시 읽어, 멈춘 뒤에 더 나온 안전 이벤트까지 보인다', async () => {
  let shown = paused();
  const v = await open(() => ok(shown));
  try {
    const before = reads(v);
    const now = paused();
    shown = { ...now, promotion: { ...now.promotion!, observed: { ...now.promotion!.observed!, safety_events: 7, safety_users: 1 } } };
    await v.click(action(v, 'resume')!);
    await v.until(() => Boolean(dialog(v)?.textContent!.includes('7건 · 사용자 1명')), '새 수치');
    assert.equal(reads(v), before + 1);
  } finally { await v.cleanup(); }
});

test('재개 창을 연 사이 다른 관리자가 재개했으면: 창을 닫고 상태가 바뀌었다고 알린다', async () => {
  const client = newClient();
  let shown = paused();
  const v = await mount(frame(<CandidateDetail id="12" />, { client }), routes({ [`GET ${PATH}`]: () => ok(shown) }));
  try {
    await v.click(action(v, 'resume')!);
    assert.ok(dialog(v));
    shown = promoted();
    await act(async () => { await client.invalidateQueries(); });
    await v.until(() => dialog(v) === null, '닫힘');
    assert.equal(testId(v, 'rsi-actions')!.querySelector('[role="alert"]')?.textContent, t.actions.changed);
    assert.deepEqual(posts(v), []);
  } finally { await v.cleanup(); }
});

test('멈춘 적이 없거나 재개를 모르는 서버: 재개 단추와 알림이 없다', async () => {
  const { resume: _, ...early } = CANARY_ACTIONS;
  for (const data of [promoted(), promoted({ actions: early })]) {
    const v = await open(data);
    try {
      assert.ok(action(v, 'resume') === null);
      assert.ok(testId(v, 'rsi-paused') === null);
      assert.ok(!v.text().includes(t.paused.badge));
      assert.equal(action(v, 'advance')!.disabled, false);
    } finally { await v.cleanup(); }
  }
});

test('관리자가 내린 지침은 임계를 넘었어도 자동으로 강등했다고 적지 않는다', async () => {
  const base = paused();
  const v = await open({
    ...base, candidate: { ...base.candidate, status: 'demoted', step: 'demoted', paused_at: null },
    promotion: { ...base.promotion!, step: 'demoted', paused_at: null, history: [...base.promotion!.history, { step: 'demoted', event: null, by: '7', at: PAUSED_AT, reason: '원인을 찾지 못함' }] },
  });
  try {
    const row = v.window.document.querySelector('[data-observed]')!.textContent!;
    assert.ok(row.includes(t.canary.states.breached) && !row.includes('자동 강등') && !row.includes(t.paused.badge), row);
  } finally { await v.cleanup(); }
});

test('후보 큐: 멈춘 후보에만 배지가 붙는다', async () => {
  const rows = [candidate('30', { status: 'canary', step: 'canary:opt_in', paused_at: PAUSED_AT }), candidate('31', { status: 'canary', step: 'canary:opt_in' })];
  const v = await mount(frame(<CandidateQueue filter={{}} onFilter={() => {}} />), routes({ [`GET ${BASE}/candidates`]: () => ok(queue(rows)) }));
  try {
    const drawn = [...v.window.document.querySelectorAll('[data-candidate]')].map((r) => r.textContent!.includes(t.paused.badge));
    assert.deepEqual(drawn, [true, false]);
  } finally { await v.cleanup(); }
});

test('카나리와 지표: 멈춘 지침이 있으면 맨 위에서 알리고 그 후보로 잇는다 — 없으면 알리지 않는다', async () => {
  for (const ui of [<CanaryDashboard key="c" config={config()} />, <MetricsView key="m" />]) {
    const v = await mount(frame(ui), routes({ [`GET ${BASE}/metrics`]: () => ok(liveWith(PAUSED_AT, 1)) }));
    try {
      const notice = testId(v, 'rsi-paused-notice')!;
      assert.ok(notice.textContent!.includes(t.paused.notice.replace('{count}', '1')), notice.textContent!);
      assert.deepEqual([...notice.querySelectorAll('a')].map((a) => a.getAttribute('href')), ['/admin/rsi?candidate=12'], '멈춘 것만');
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
    const none = await mount(frame(ui), routes());
    try { assert.ok(testId(none, 'rsi-paused-notice') === null); } finally { await none.cleanup(); }
  }
});

test('카나리: 멈춘 지침의 줄에 배지가 붙고, 임계를 넘은 것이 강등된 것처럼 읽히지 않는다', async () => {
  for (const [at, state, badge] of [[PAUSED_AT, t.canary.states.breachedPaused, true], [null, t.canary.states.breached, false]] as const) {
    const v = await mount(frame(<CanaryDashboard config={config()} />), routes({ [`GET ${BASE}/metrics`]: () => ok(liveWith(at, at ? 1 : 0)) }));
    try {
      const row = v.window.document.querySelector('[data-observed="12"]')!;
      assert.ok(row.textContent!.includes(state) && !row.textContent!.includes('강등'), row.textContent!);
      assert.equal(row.querySelector('td')!.textContent!.includes(t.paused.badge), badge);
      assert.ok(row.textContent!.includes(t.canary.safetyUsers.replace('{count}', '1')), '안전 이벤트를 낸 사용자의 수');
    } finally { await v.cleanup(); }
  }
});

test('kill-switch 가 켜져 있으면: 승인·넓히기·재개를 누르기 전에 막고 까닭을 보인다. 거부·되돌리기·강등은 된다', async () => {
  const off = { allowed: false, blocked_by: 'kill_switch' };
  const cases: Array<[RsiCandidateDetail, string[], string[]]> = [
    [detail({ actions: { ...GATED_ACTIONS, approve: off } }), ['approve'], ['reject']],
    [promoted({ actions: { ...CANARY_ACTIONS, advance: { ...off, to: null } } }), ['advance'], ['rollback', 'demote']],
    [paused({ actions: { ...PAUSED_ACTIONS, resume: off } }), ['resume'], ['rollback', 'demote']],
  ];
  for (const [data, blocked, free] of cases) {
    const v = await open(data);
    try {
      for (const name of blocked) {
        assert.equal(action(v, name)!.disabled, true, name);
        assert.equal(why(v, name), t.blocked.kill_switch);
        assert.equal(action(v, name)!.getAttribute('aria-describedby'), `rsi-blocked-${name}`);
      }
      for (const name of free) assert.equal(action(v, name)!.disabled, false, name);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('창을 연 사이 kill-switch 가 켜졌으면(409): 창을 닫고 까닭을 화면의 말로 보이며, 다시 읽은 상태로 막는다', async () => {
  let shown = paused();
  const v = await open(() => ok(shown), {
    [`POST ${PATH}/resume`]: () => { shown = paused({ actions: { ...PAUSED_ACTIONS, resume: { allowed: false, blocked_by: 'kill_switch' } } }); return fail(409, 'RSI_KILL_SWITCH_ENGAGED', 'kill-switch 가 켜져 있습니다'); },
  });
  try {
    await v.click(action(v, 'resume')!);
    await confirmWith(v, '확인함');
    await v.until(() => why(v, 'resume') === t.blocked.kill_switch, '막힘');
    assert.ok(dialog(v) === null);
    assert.equal(testId(v, 'rsi-actions')!.querySelector('[role="alert"]')!.textContent, t.actions.stoppedMeanwhile);
  } finally { await v.cleanup(); }
});

test('영어 문구로도 빠짐없이 그린다', async () => {
  const v = await open(paused(), {}, { locale: 'en', messages: en });
  try {
    await v.click(action(v, 'resume')!);
    assert.ok(dialog(v)!.textContent!.includes(en.adminRsi.actions.resumeConfirm) && v.text().includes(en.adminRsi.paused.title));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('지침을 싣는 것이 꺼져 있으면 단계 옆에 알리고 넓히기를 막은 까닭을 적는다 — 코드 에이전트면 그 설정을, 내린 지침이면 알리지 않는다', async () => {
  const base = promoted();
  const off = (surface: string, step = base.promotion!.step): RsiCandidateDetail => ({
    ...base, candidate: { ...base.candidate, surface }, promotion: { ...base.promotion!, step, injection_off: true, observed: observed({}) },
    actions: { ...CANARY_ACTIONS, advance: { allowed: false, blocked_by: 'injection_off' } },
  });
  for (const [data, notice, samples] of [
    [off('chat'), t.canary.injectionOff, false], [off('code_agent'), t.canary.codeAgentOff, true], [off('chat', 'demoted'), undefined, false],
    [{ ...off('chat'), promotion: base.promotion }, undefined, false],
  ] as const) {
    const v = await open(data);
    try {
      assert.equal(testId(v, 'rsi-injection-off')?.textContent, notice);
      assert.equal(v.text().includes(t.canary.codeAgentSamples), samples);
      if (notice) assert.equal(why(v, 'advance'), t.blocked.injection_off);
    } finally { await v.cleanup(); }
  }
});
