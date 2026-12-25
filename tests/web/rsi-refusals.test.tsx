/**
 * RSI 거절과 자동 조치의 까닭 — 서버는 코드로 주고 화면이 제 말로 적는다. 코드를 모르는 서버·모르는 코드면 서버의 문장이 그대로 남는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { type ReactNode } from 'react';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { BASE, candidate, confirmWith, config, detail, frame, metrics, observed, paused, promoted, queue, routes, rubric, testId } from './rsi-fixtures';
import { CanaryDashboard } from '../../apps/web/components/admin/rsi/canary-dashboard';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import { CandidateQueue } from '../../apps/web/components/admin/rsi/candidate-queue';
import { CycleRuns } from '../../apps/web/components/admin/rsi/cycle-runs';
import { RubricReview } from '../../apps/web/components/admin/rsi/rubric-review';
import { RsiCanaryOptIn } from '../../apps/web/components/settings/rsi-canary-opt-in';
import { ApiError } from '../../apps/web/lib/api-client';
import { rsiRefusalCode } from '../../apps/web/lib/rsi-admin';
import { connectToastHost } from '../../apps/web/lib/toast';
import en from '../../apps/web/messages/en.json';

const e = en.adminRsi;
const DETAIL = `${BASE}/candidates/12`;
const KOREAN = '서버가 적은 문장';
const open = (ui: ReactNode, over: Routes) => mount(frame(ui), routes(over), { locale: 'en', messages: en });
const alert = (v: View) => v.window.document.querySelector('[role="alert"]')?.textContent;

test('거절(409)과 지금 하지 못한 것(429·503)의 코드만 까닭으로 읽는다', () => {
  const error = (status: number, code?: string) => new ApiError(status, 'x', { error: { code } });
  assert.equal(rsiRefusalCode(error(409, 'RSI_ALREADY_DECIDED')), 'already_decided');
  assert.deepEqual([rsiRefusalCode(error(429, 'RSI_CRITIQUE_BUDGET')), rsiRefusalCode(error(503, 'RSI_CRITIC_UNAVAILABLE'))], ['critique_budget', 'critic_unavailable']);
  for (const other of [error(400, 'RSI_CHANGED'), error(409, 'INTERNAL_ERROR'), error(409), new ApiError(409, 'x', null), new Error('x'), null]) assert.equal(rsiRefusalCode(other), null);
});

test('후보의 결정이 거절되면 까닭을 화면의 말로 보인다 — 코드가 없거나 모르는 코드면 서버의 문장', async () => {
  for (const [code, text] of [
    ['RSI_CHANGED', e.actions.changed], ['RSI_JUDGMENT_OUTDATED', e.blocked.judgment_outdated], ['RSI_ALREADY_DECIDED', e.blocked.already_decided],
    ['RSI_KILL_SWITCH_ENGAGED', e.actions.stoppedMeanwhile], ['RSI_BRAND_NEW', KOREAN], ['INTERNAL_ERROR', KOREAN],
  ]) {
    const v = await open(<CandidateDetail id="12" />, { [`GET ${DETAIL}`]: () => ok(detail()), [`POST ${DETAIL}/reject`]: () => fail(409, code, KOREAN) });
    try {
      await v.click(testId(v, 'rsi-actions')!.querySelector<HTMLButtonElement>('[data-action="reject"]')!);
      await confirmWith(v, 'no longer needed');
      await v.until(() => testId(v, 'rsi-actions')!.querySelector('[role="alert"]') !== null, code);
      assert.equal(testId(v, 'rsi-actions')!.querySelector('[role="alert"]')!.textContent, text, code);
    } finally { await v.cleanup(); }
  }
});

test('사이클·루브릭·참여 신청의 거절도 같다', async () => {
  for (const [code, text] of [['RSI_CYCLE_RUNNING', e.refused.cycle_running], ['RSI_CYCLE_SAME_MODEL_CRITIC', e.cycleBlocked.same_model_critic], ['RSI_CYCLE_SWITCHED_OFF', e.cycleBlocked.switched_off], ['RSI_CYCLE_DISABLED', e.cycleBlocked.disabled]]) {
    const v = await open(<CycleRuns config={config()} />, { [`POST ${BASE}/cycles/run`]: () => fail(409, code, KOREAN) });
    try {
      const form = testId(v, 'rsi-cycle-run')!;
      await v.type(form.querySelector('input')!, '5000');
      await v.click(form.querySelector('button[type="submit"]')!);
      await v.until(() => Boolean(alert(v)), code);
      assert.ok(alert(v)!.includes(text) && !alert(v)!.includes(KOREAN), alert(v));
    } finally { await v.cleanup(); }
  }
  for (const [code, text] of [['RSI_CANARY_NOT_OPEN', en.settings.rsiCanary.notAccepting], ['RSI_CANARY_COLLECTION_OFF', en.settings.rsiCanary.collectionOff], ['CONFLICT', KOREAN]]) {
    const v = await open(<RsiCanaryOptIn />, { 'GET /api/rsi/canary': () => ok({ opted_in: false, available: true }), 'PUT /api/rsi/canary': () => fail(409, code, KOREAN) });
    try {
      await v.click(v.window.document.querySelector<HTMLInputElement>('input[role="switch"], input[type="checkbox"]')!);
      await v.until(() => Boolean(alert(v)), code);
      assert.equal(alert(v), text);
    } finally { await v.cleanup(); }
  }
  const toasts: string[] = [];
  const release = connectToastHost((x) => { toasts.push(x.message); });
  const v = await open(<RubricReview />, { [`GET ${BASE}/rubrics`]: () => ok({ rubrics: [rubric('4')] }), [`POST ${BASE}/rubrics/4/review`]: () => fail(409, 'RSI_RUBRIC_HAS_CANDIDATE', KOREAN) });
  try {
    await v.click(v.byText('button', e.rubrics.accept)!);
    await confirmWith(v, 'good');
    await v.until(() => toasts.length > 0, '알림');
    assert.deepEqual(toasts, [e.refused.rubric_has_candidate]);
  } finally { release(); await v.cleanup(); }
});

test('통과했지만 판정이 낡은 후보는 목록에서 안다', async () => {
  const rows = [candidate('1', { status: 'gated', verdict: 'pass', judgment_outdated: true }), candidate('2', { status: 'gated', verdict: 'pass', judgment_outdated: false }), candidate('3', { status: 'gated', verdict: 'pass' })];
  const v = await open(<CandidateQueue filter={{}} onFilter={() => {}} />, { [`GET ${BASE}/candidates`]: () => ok(queue(rows)) });
  try {
    const marked = [...v.window.document.querySelectorAll('tbody tr')].map((r) => r.textContent!.includes(e.queue.outdated));
    assert.deepEqual(marked, [true, false, false]);
  } finally { await v.cleanup(); }
});

const MEASURED = observed({ state: 'breached', samples: 41, success_rate: 0.6, median_tokens: 52000, baseline: { samples: 240, success_rate: 0.86, denial_rate: 0.05, avg_tokens: 40000, median_tokens: 40000 }, safety_events: 3, safety_users: 2, violations: ['success_drop'] });
const CAUSE = `${e.reasons.success_drop} (86% → 60%)`;
const entry = (over = {}) => ({ step: 'demoted', event: null, by: 'system:canary', at: '2026-12-25T06:00:00.000Z', reason: KOREAN, reasons: ['success_drop', 'tokens_rise', 'safety_event'], observed: MEASURED, ...over });

test('감시가 내린 까닭: 그때의 수치와 함께 화면의 말로 적고, 같은 문장을 되풀이하지 않는다', async () => {
  const shown = promoted();
  const rejection = { stage: 'canary', reasons: ['success_drop'], note: KOREAN, created_at: '2026-12-25T06:00:00.000Z' };
  const draw = async (last: object) => {
    const v = await open(<CandidateDetail id="12" />, { [`GET ${DETAIL}`]: () => ok({ ...shown, rejection, promotion: { ...shown.promotion!, history: [...shown.promotion!.history, last] } }) });
    try {
      await v.until(() => v.text().includes(e.detail.rejection), '상세');
      assert.deepEqual(v.intlErrors, []);
      return { text: v.text(), cause: testId(v, 'rsi-stage-cause')?.textContent };
    } finally { await v.cleanup(); }
  };
  const { text, cause } = await draw(entry());
  assert.equal(cause, `${CAUSE}${e.reasons.tokens_rise} (40K → 52K)${e.reasons.safety_event} (${e.paused.eventsValue.replace('{events}', '3').replace('{users}', '2')})${e.canary.samples} 41`);
  assert.ok(!text.includes(KOREAN), text);
  // 수치가 없는 옛 기록·모르는 코드·사람이 적은 사유는 글을 그대로 둔다
  for (const other of [{ observed: null }, { reasons: [] }, { reasons: ['success_drop', 'brand_new'] }, { by: '7' }]) {
    const plain = await draw(entry(other));
    assert.equal(plain.cause, undefined, JSON.stringify(other));
    assert.ok(plain.text.includes(KOREAN), JSON.stringify(other));
  }
});

test('자동으로 멈춘 까닭과 카나리의 강등 목록도 화면의 말로 적는다', async () => {
  const base = paused();
  const stopped = { ...base, promotion: { ...base.promotion!, history: [entry({ step: 'active', event: 'paused' })] } };
  const v = await open(<CandidateDetail id="12" />, { [`GET ${DETAIL}`]: () => ok(stopped) });
  try {
    await v.until(() => testId(v, 'rsi-pause-facts') !== null, '멈춘 까닭');
    assert.ok(testId(v, 'rsi-pause-facts')!.textContent!.includes(CAUSE) && !v.text().includes(KOREAN));
  } finally { await v.cleanup(); }
  const m = metrics();
  const demotion = { candidate_id: '9', at: '2026-12-25T06:00:00.000Z', from: 'canary:all', by: 'system:canary', reasons: ['success_drop'], note: KOREAN };
  const board = await open(<CanaryDashboard config={config()} />, { [`GET ${BASE}/metrics`]: () => ok({ ...m, canary: { ...m.canary, demotions: [{ ...demotion, observed: MEASURED }, { ...demotion, candidate_id: '8' }] } }) });
  try {
    const rows = [...board.window.document.querySelectorAll('tr')].filter((r) => r.querySelector('a[href*="candidate=9"], a[href*="candidate=8"]')).map((r) => r.textContent!);
    assert.equal(rows.length, 2);
    assert.ok(rows[0].includes(CAUSE) && !rows[0].includes(KOREAN), rows[0]);
    assert.ok(rows[1].includes(KOREAN) && rows[1].includes(e.reasons.success_drop), rows[1]);
  } finally { await board.cleanup(); }
});
