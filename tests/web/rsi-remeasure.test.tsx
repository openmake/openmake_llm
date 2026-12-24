/**
 * RSI 다시 재기 — 판정이 낡은 후보를 닫고 같은 글을 새 후보로 잇는다. 거부와 달리 버리는 것이 아니므로, 닫힌 후보에서 새 후보로 갈 수 있어야 한다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { mount, ok, type View } from './install-harness';
import { BASE, blocked, confirmWith, detail, dialog, frame, GATED_ACTIONS, lineageEdges, routes, testId } from './rsi-fixtures';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import type { RsiCandidateDetail, RsiLineageEdge } from '../../apps/web/lib/rsi-admin';
import { connectToastHost } from '../../apps/web/lib/toast';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const AT = '2026-12-25T06:00:00.000Z';
const PATH = `${BASE}/candidates/12`;
const OUTDATED = { ...GATED_ACTIONS, approve: blocked('judgment_outdated'), remeasure: { allowed: true, blocked_by: null } };
const succession = (kind: string, from: string, to: string, status = 'draft'): RsiLineageEdge =>
  ({ kind, from: { type: 'candidate', id: from, status: 'expired' }, to: { type: 'candidate', id: to, status }, at: AT, by: '7', reason: '규칙이 바뀜' });
const withEdges = (edges: RsiLineageEdge[], over: Partial<RsiCandidateDetail> = {}) => detail({ lineage: { ...detail().lineage!, edges }, ...over });
const open = (data: () => RsiCandidateDetail, options = {}, posted: () => void = () => undefined) =>
  mount(frame(<CandidateDetail id="12" />), routes({
    [`GET ${PATH}`]: () => ok(data()),
    [`POST ${PATH}/remeasure`]: () => { posted(); return ok({ id: '12', result_candidate_id: '31' }); },
  }), options);
const shownActions = (v: View) => [...v.window.document.querySelectorAll<HTMLButtonElement>('button[data-action]')].map((b) => [b.dataset.action, b.disabled]);
const links = (root: Element) => [...root.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]);

test('낡은 판정: 거부하지 않고 다시 잴 수 있다 — 무슨 일이 일어나는지 알리고 사유를 받아 보낸 뒤, 새 후보로 이어 준다', async () => {
  let shown = detail({ actions: OUTDATED });
  const toasts: string[] = [];
  const release = connectToastHost((toast) => { toasts.push(toast.message); });
  const v = await open(() => shown, {}, () => {
    const { candidate } = detail();
    shown = withEdges([...lineageEdges().slice(0, 2), succession('remeasured', '12', '31')], { candidate: { ...candidate, status: 'expired' }, actions: { ...GATED_ACTIONS, approve: blocked('expired'), reject: blocked('already_decided'), remeasure: blocked('expired') } });
  });
  try {
    assert.deepEqual(shownActions(v), [['approve', true], ['remeasure', false], ['reject', false]]);
    assert.equal(testId(v, 'rsi-remeasured'), null);
    await v.click(v.byText('button', t.actions.remeasure)!);
    assert.ok(dialog(v)!.textContent!.includes(t.actions.remeasureConfirm));
    await confirmWith(v, '게이트 판이 올랐다');
    await v.until(() => dialog(v) === null && testId(v, 'rsi-remeasured') !== null, '닫힌 후보의 안내');
    assert.deepEqual(v.calls.filter((c) => c.method === 'POST').map((c) => ({ path: c.path, body: c.body })), [{ path: `${PATH}/remeasure`, body: { reason: '게이트 판이 올랐다' } }]);
    assert.deepEqual(toasts, [t.actions.remeasureDone]);
    const notice = testId(v, 'rsi-remeasured')!;
    assert.ok(notice.textContent!.includes(t.detail.remeasured));
    assert.deepEqual(links(notice), [['#31', '/admin/rsi?candidate=31']]);
    assert.deepEqual(shownActions(v), [], '닫힌 후보에 누를 수 없는 단추를 늘어놓지 않는다');
    assert.deepEqual(links(testId(v, 'rsi-actions')!), [[t.actions.openNext.replace('{id}', '31'), '/admin/rsi?candidate=31']], '단추를 누른 자리에서 새 후보로 간다');
    assert.deepEqual(v.intlErrors, []);
  } finally { release(); await v.cleanup(); }
});

test('판정이 지금 규칙의 것이거나 다시 재기를 모르는 서버면 단추가 없다', async () => {
  const { remeasure: _, ...before } = OUTDATED;
  for (const actions of [{ ...GATED_ACTIONS, remeasure: blocked('judgment_current') }, before]) {
    const v = await open(() => detail({ actions }));
    try {
      assert.deepEqual(shownActions(v).map(([name]) => name), ['approve', 'reject']);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('계보: 다시 재거나 합친 후보를 승인 단계로 그리지 않고, 앞과 뒤의 후보로 이어 준다', async () => {
  const rubric = lineageEdges()[0].from;
  const v = await open(() => withEdges([
    ...lineageEdges(),
    // 앞뒤의 후보도 같은 루브릭에서 나왔다
    ...['9', '40'].map((id): RsiLineageEdge => ({ ...lineageEdges()[0], from: rubric, to: { type: 'candidate', id, status: 'expired' } })),
    succession('remeasured', '9', '12'),
    succession('consolidated', '12', '40', 'gated'),
    // 함께 합쳐진 다른 원본 — 이 후보의 앞도 뒤도 아니다
    succession('consolidated', '13', '40', 'gated'),
  ]));
  try {
    const levels = [...testId(v, 'rsi-lineage')!.children];
    const at = (name: string) => levels.findIndex((li) => li.querySelector(`[data-testid="rsi-lineage-${name}"]`));
    const self = levels.findIndex((li) => li.querySelector('[aria-current="true"]'));
    assert.deepEqual([at('before'), self, at('after')], [1, 2, levels.length - 1], '앞 → 이 후보 → 단계들 → 뒤');
    assert.equal(levels.length, 3 + 6 + 1, '단계 수는 그대로');
    assert.ok(levels[1].textContent!.includes(t.lineage.before.remeasured) && levels[1].textContent!.includes(t.statuses.expired));
    assert.deepEqual(links(levels[1]), [['#9', '/admin/rsi?candidate=9']]);
    assert.ok(levels.at(-1)!.textContent!.includes(t.lineage.after.consolidated));
    assert.deepEqual(links(levels.at(-1)!), [['#40', '/admin/rsi?candidate=40']]);
    assert.equal(testId(v, 'rsi-lineage')!.textContent!.includes('#13'), false);
    assert.deepEqual(links(testId(v, 'rsi-lineage-siblings')!), [['#11', '/admin/rsi?candidate=11']], '앞뒤로 적은 후보를 두 번 적지 않는다');
    assert.notDeepEqual(shownActions(v), [], '합쳐진 원본은 닫힌 것이 아니라 스스로 결정한다');
    assert.equal(testId(v, 'rsi-remeasured'), null, '합쳐진 것은 다시 재는 것이 아니다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('영어 문구로도 그린다', async () => {
  const before = await open(() => detail({ actions: OUTDATED }), { locale: 'en', messages: en });
  try { assert.ok(before.text().includes(en.adminRsi.actions.remeasure)); } finally { await before.cleanup(); }
  const v = await open(() => withEdges([succession('remeasured', '12', '31'), succession('consolidated', '8', '12')]), { locale: 'en', messages: en });
  try {
    for (const text of [en.adminRsi.actions.openNext.replace('{id}', '31'), en.adminRsi.detail.remeasured, en.adminRsi.lineage.after.remeasured, en.adminRsi.lineage.before.consolidated]) assert.ok(v.text().includes(text), text);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
