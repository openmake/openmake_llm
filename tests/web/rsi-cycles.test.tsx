/**
 * RSI 제안 사이클 — 예산 없이는 돌릴 수 없고, 막힌 까닭과 최근 실행이 멈춘 까닭을 보인다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { BASE, config, cycle, emptyMetrics, frame, metrics, routes, testId } from './rsi-fixtures';
import { CycleRuns } from '../../apps/web/components/admin/rsi/cycle-runs';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { RSI_RECENT_CYCLES } from '../../apps/web/lib/rsi-admin';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const RUN = `POST ${BASE}/cycles/run`;
const LIST = `GET ${BASE}/cycles`;
const RUNNING = (id: string, over = {}) => cycle(id, { status: 'running', result: { failed_rubrics: [] }, completed_at: null, ...over });

const open = (over: Routes = {}, options = {}, shown = config()) => mount(frame(<CycleRuns config={shown} />), routes(over), options);
const input = (v: View) => testId(v, 'rsi-cycle-run')!.querySelector<HTMLInputElement>('input')!;
const start = (v: View) => testId(v, 'rsi-cycle-run')!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const card = (v: View, id: string) => v.window.document.querySelector<HTMLElement>(`[data-cycle="${id}"]`);
const notes = (v: View, id: string) => [...card(v, id)!.querySelectorAll('[data-testid="rsi-cycle-notes"] li')].map((li) => li.textContent);

test('예산 상한을 적어야 돌릴 수 있다 — 비었거나 상한을 넘거나 정수가 아니면 막힌다', async () => {
  let cycles = [cycle('7')];
  const v = await open({
    [LIST]: () => ok({ cycles }),
    [RUN]: () => { cycles = [RUNNING('8', { trigger: 'admin' }), ...cycles]; return ok({ id: '8' }); },
  });
  try {
    assert.equal(start(v).disabled, true, '빈칸');
    for (const bad of ['0', '-5', '200001', '1.5']) {
      await v.type(input(v), bad);
      assert.equal(start(v).disabled, true, bad);
      assert.equal(input(v).getAttribute('aria-invalid'), 'true', bad);
    }
    assert.ok(v.text().includes('1부터 200,000까지'));
    await v.type(input(v), '50000');
    await v.click(start(v));
    await v.until(() => card(v, '8') !== null, '새 사이클');
    assert.deepEqual(v.calls.filter((c) => c.method === 'POST').map((c) => c.body), [{ budget_tokens: 50000 }]);
    assert.ok(card(v, '8')!.textContent!.includes(t.cycleStatuses.running) && card(v, '7'), '새것이 위에, 앞의 것도 그대로');
    assert.equal(input(v).value, '');
  } finally { await v.cleanup(); }
});

test('돌릴 수 없으면 까닭을 보이고 막는다 — 같은 모델이면 모델 배정으로 안내한다', async () => {
  for (const [blocked, shown] of [['same_model_critic', config()], ['disabled', config({ enabled: false })], ['switched_off', config({ cycle_enabled: false })]] as const) {
    const v = await open({ [`GET ${BASE}/metrics`]: () => ok({ ...metrics(), cycle_blocked: blocked }) }, {}, shown);
    try {
      assert.ok(testId(v, 'rsi-cycle-run')!.textContent!.includes(t.cycleBlocked[blocked]));
      assert.equal(input(v).disabled, true);
      // 적어 둔 뒤에 막힌 경우 — 값이 맞아도 돌리지 않는다
      await v.type(input(v), '50000');
      assert.equal(start(v).disabled, true);
      testId(v, 'rsi-cycle-run')!.querySelector('form')!.dispatchEvent(new v.window.Event('submit', { bubbles: true, cancelable: true }));
      await v.settle();
      assert.deepEqual(v.calls.filter((c) => c.method === 'POST'), []);
      assert.equal(testId(v, 'rsi-cycle-run')!.querySelector('a')?.getAttribute('href') ?? null, blocked === 'same_model_critic' ? '/admin/model-roles' : null);
    } finally { await v.cleanup(); }
  }
});

test('답을 기다리는 동안에는 단추로도 Enter 로도 다시 돌리지 않는다', async () => {
  let answer = (_: Response) => {};
  const v = await open({ [RUN]: () => new Promise<Response>((resolve) => { answer = resolve; }) });
  const runs = () => v.calls.filter((c) => c.method === 'POST').length;
  try {
    await v.type(input(v), '50000');
    await v.click(start(v));
    assert.deepEqual([start(v).disabled, input(v).disabled], [true, true]);
    await act(async () => { testId(v, 'rsi-cycle-run')!.querySelector('form')!.dispatchEvent(new v.window.Event('submit', { bubbles: true, cancelable: true })); });
    await v.settle();
    assert.equal(runs(), 1);
    await act(async () => { answer(ok({ id: '8' })); });
    await v.until(() => input(v).value === '', '끝남');
    assert.equal(runs(), 1);
  } finally { await v.cleanup(); }
});

test('이미 도는 것이 있으면(409) 서버의 까닭을 보이고 적은 예산을 남긴다', async () => {
  const v = await open({ [RUN]: () => fail(409, 'CONFLICT', '이미 돌고 있는 사이클이 있습니다') });
  try {
    await v.type(input(v), '50000');
    await v.click(start(v));
    await v.until(() => testId(v, 'rsi-cycle-run')!.querySelector('[role="alert"]') !== null, '까닭');
    assert.match(testId(v, 'rsi-cycle-run')!.querySelector('[role="alert"]')!.textContent!, /이미 돌고 있는 사이클이 있습니다/);
    assert.equal(input(v).value, '50000');
  } finally { await v.cleanup(); }
});

test('최근 실행: 서버가 준 순서대로 멈춘 까닭과 버린 까닭을 풀어 보인다', async () => {
  const v = await open({
    [LIST]: () => ok({ cycles: [cycle('7', { result: {
      rubrics: { saved: 2, rejected: { 'schema:rubrics.0': 1, copied_evidence: 3 }, skipped_for_budget: 1 },
      proposals: { saved: 0, rejected: { critic_error: 1, brand_new: 1 }, skipped_for_budget: 2 }, critic_independent: false, failed_rubrics: ['4', '9'],
      sleep: { suggested: {}, rejected: {}, skipped_for_budget: 0, skipped_for_limit: 2 },
    } }), cycle('5', { status: 'failed', result: { failed_rubrics: [], error: 'stale', proposals_blocked: 'pending_full' } })] }),
  });
  try {
    await v.until(() => card(v, '5') !== null, '최근 실행');
    assert.deepEqual([...v.window.document.querySelectorAll('[data-cycle]')].map((c) => c.getAttribute('data-cycle')), ['7', '5']);
    assert.deepEqual(notes(v, '7'), ['예산이 모자라 3건을 건너뜀', '열린 정리 제안이 가득 차 2건을 올리지 못함', '후보로 만들지 못한 루브릭: #4, #9', t.cycles.sameModel]);
    assert.deepEqual(notes(v, '5'), [t.cycleErrors.stale, t.cycleBlocked.pending_full]);
    const text = card(v, '7')!.textContent!;
    assert.ok(text.includes(`${t.reasons.copied_evidence} 3 · 답의 형식이 틀림: rubrics.0 1`) && text.includes(`${t.reasons.critic_error} 1 · brand_new 1`), text);
    assert.deepEqual(v.calls.filter((c) => c.path.includes('/cycles')).map((c) => c.path), [`${BASE}/cycles?limit=${RSI_RECENT_CYCLES}`], '한 번에 읽는다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('도는 중이면 끝날 때까지 다시 읽고, 끝나면 멈춘다', async () => {
  const before = CLIENT_TIMING.RSI_CYCLE_POLL_MS;
  (CLIENT_TIMING as { RSI_CYCLE_POLL_MS: number }).RSI_CYCLE_POLL_MS = 20;
  let running = true;
  const v = await open({ [LIST]: () => ok({ cycles: [running ? RUNNING('7') : cycle('7')] }) });
  const reads = () => v.calls.filter((c) => c.path.startsWith(`${BASE}/cycles?`)).length;
  try {
    await v.until(() => reads() >= 3, '다시 읽음');
    running = false;
    await v.until(() => card(v, '7')!.textContent!.includes(t.cycleStatuses.completed), '끝남');
    const done = reads();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(reads(), done);
  } finally { (CLIENT_TIMING as { RSI_CYCLE_POLL_MS: number }).RSI_CYCLE_POLL_MS = before; await v.cleanup(); }
});

test('오래 끝나지 않는 사이클은 상한까지만 묻고 알린다 — 단추를 누르면 다시 묻는다', async () => {
  const timing = CLIENT_TIMING as { RSI_CYCLE_POLL_MS: number; RSI_CYCLE_POLL_MAX_MS: number };
  const before = { ...timing };
  Object.assign(timing, { RSI_CYCLE_POLL_MS: 20, RSI_CYCLE_POLL_MAX_MS: 150 });
  let cycles = [RUNNING('7')];
  const v = await open({ [LIST]: () => ok({ cycles }), [RUN]: () => { cycles = [RUNNING('8'), cycle('7', { status: 'failed' })]; return ok({ id: '8' }); } });
  const reads = () => v.calls.filter((c) => c.path.startsWith(`${BASE}/cycles?`)).length;
  const notice = () => testId(v, 'rsi-cycle-poll-stopped');
  try {
    assert.ok(notice() === null, '묻는 동안에는 알리지 않는다');
    await v.until(() => notice() !== null, '멈춤을 알림');
    assert.ok(reads() >= 3, `상한 전에는 되풀이해 묻는다: ${reads()}`);
    await v.settle(60);
    const stopped = reads();
    await v.settle(120);
    assert.equal(reads(), stopped, '더 묻지 않는다');
    await v.click(notice()!.querySelector('button')!);
    await v.until(() => reads() >= stopped + 3, '다시 되풀이해 물음');
    await v.until(() => notice() !== null, '다시 멈춤');
    await v.type(input(v), '50000');
    await v.click(start(v));
    await v.until(() => card(v, '8') !== null, '새 사이클');
    assert.ok(notice() === null, '새 사이클은 처음부터 지켜본다');
    const fresh = reads();
    await v.until(() => reads() >= fresh + 2, '새 사이클을 되풀이해 물음');
    assert.deepEqual(v.intlErrors, []);
  } finally { Object.assign(timing, before); await v.cleanup(); }
});

test('사이클의 메모와 버린 까닭도 숨은 글자를 드러낸다', async () => {
  const v = await open({
    [`GET ${BASE}/metrics`]: () => ok({ ...metrics(), cycle_blocked: 'new\u200Bcode' }),
    [LIST]: () => ok({ cycles: [cycle('7', { status: 'failed', result: {
      rubrics: { saved: 0, rejected: { 'schema:<b>\u202Ex': 1 }, skipped_for_budget: 0 }, failed_rubrics: ['4\u2060'], error: 'odd\u200B', proposals_blocked: 'odd\u00AD',
    } })] }),
  });
  const marks = (el: Element) => [...el.querySelectorAll('[data-hidden-char]')].map((m) => m.textContent);
  try {
    await v.until(() => card(v, '7') !== null, '최근 실행');
    assert.deepEqual(marks(card(v, '7')!.querySelector('[data-testid="rsi-cycle-notes"]')!), ['U+200B', 'U+00AD', 'U+2060']);
    assert.deepEqual(marks(card(v, '7')!.querySelector('dl')!), ['U+202E']);
    assert.ok(card(v, '7')!.textContent!.includes('<b>') && !card(v, '7')!.querySelector('b'));
    assert.deepEqual(marks(testId(v, 'rsi-cycle-run')!), ['U+200B']);
  } finally { await v.cleanup(); }
});

test('돈 사이클이 없으면 빈 상태이고, 목록 경로가 없는 서버도 오류로 보이지 않는다 — 영어 문구도 빠짐없다', async () => {
  const v = await open({ [`GET ${BASE}/metrics`]: () => ok(emptyMetrics()), [LIST]: () => ok({ cycles: [] }) }, { locale: 'en', messages: en });
  try {
    await v.until(() => v.text().includes(en.adminRsi.metrics.noCycle), '빈 상태');
    assert.ok(v.text().includes(en.adminRsi.cycles.runHelp));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
  const old = await open({ [LIST]: () => fail(404, 'NOT_FOUND', '없는 경로') });
  try {
    await old.until(() => old.text().includes(t.state.unavailable), '없는 기능');
    assert.ok(testId(old, 'rsi-cycle-run'));
    assert.ok(old.window.document.querySelector('[role="alert"]') === null);
  } finally { await old.cleanup(); }
});
