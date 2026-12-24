/**
 * RSI 승인을 막는 것 — 앵커가 되풀이해 깨진 후보, 규칙이 바뀌어 낡은 판정, 본 내용의 지문이 없는 응답. 막기만 하지 않고 다음에 할 일을 적는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { mount, ok, type View } from './install-harness';
import { BASE, detail, frame, GATED_ACTIONS, gate, routes, testId } from './rsi-fixtures';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import type { RsiCandidateDetail } from '../../apps/web/lib/rsi-admin';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const PATH = `${BASE}/candidates/12`;
const open = (data: RsiCandidateDetail | (() => Response)) =>
  mount(frame(<CandidateDetail id="12" />), routes({ [`GET ${PATH}`]: typeof data === 'function' ? data : () => ok(data) }));
const action = (v: View, name: string) => v.window.document.querySelector<HTMLButtonElement>(`button[data-action="${name}"]`);
const needsStep = (v: View) => v.window.document.getElementById('rsi-blocked-approve')!.classList.contains('text-warn');
const posts = (v: View) => v.calls.filter((c) => c.method === 'POST').map((c) => ({ path: c.path, body: c.body }));

test('앵커가 되풀이해 깨진 후보: 게이트 맨 위에서 승인할 수 없다고 알리고 깨진 케이스를 적는다. 한 번 깨진 것만으로는 알리지 않는다', async () => {
  const conditions = gate().conditions.map((c) => (c.id === 'anchor' ? { ...c, result: 'hold' as const, reasons: ['anchor_repeated_break'] } : c));
  const v = await open(detail({
    gate: gate({ verdict: 'hold', conditions, breaks: { sealed: [], anchor: ['agent-task/case-c', 'agent-task/case-d'], anchor_repeated: ['agent-task/case-c'] } }),
    actions: { ...GATED_ACTIONS, approve: { allowed: false, blocked_by: 'gate_not_passed' } },
  }));
  try {
    const notice = testId(v, 'rsi-anchor-repeated')!;
    assert.ok(notice.textContent!.includes(t.detail.anchorBlocked), notice.textContent!);
    assert.deepEqual([...notice.querySelectorAll('li')].map((li) => li.textContent), ['agent-task/case-c']);
    const first = v.window.document.querySelector('[data-condition]')!;
    assert.ok(notice.compareDocumentPosition(first) & v.window.Node.DOCUMENT_POSITION_FOLLOWING, '여섯 조건보다 위');
    assert.match(v.window.document.querySelector('[data-condition="anchor"]')!.textContent!, new RegExp(`${t.results.hold}.*${t.reasons.anchor_repeated_break}`));
    assert.equal(action(v, 'approve')!.disabled, true);
    assert.equal(needsStep(v), false, '관리자가 풀 수 있는 까닭이 아니다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
  const once = await open(detail({ gate: gate({ breaks: { sealed: [], anchor: ['agent-task/case-c'], anchor_repeated: [] } }) }));
  try { assert.ok(testId(once, 'rsi-anchor-repeated') === null); } finally { await once.cleanup(); }
  // 규칙이 바뀌기 전에 난 판정에는 되풀이해 깨진 케이스가 있어도 보류가 아니다
  const older = await open(detail({ gate: gate({ breaks: { sealed: [], anchor: ['agent-task/case-c'], anchor_repeated: ['agent-task/case-c'] } }) }));
  try {
    const notice = testId(older, 'rsi-anchor-repeated')!.textContent!;
    assert.ok(notice.includes('agent-task/case-c') && !notice.includes(t.detail.anchorBlocked), notice);
  } finally { await older.cleanup(); }
});

test('판정한 뒤에 규칙이 바뀐 후보: 통과라고 적혀 있어도 낡은 판정이라고 알리고, 승인을 막고 다음에 할 일을 적는다', async () => {
  const v = await open(detail({ actions: { ...GATED_ACTIONS, approve: { allowed: false, blocked_by: 'judgment_outdated' } } }));
  try {
    assert.equal(testId(v, 'rsi-outdated')!.textContent, t.detail.judgmentOutdated);
    assert.equal(action(v, 'approve')!.disabled, true);
    assert.equal(v.window.document.getElementById('rsi-blocked-approve')!.textContent, t.blocked.judgment_outdated);
    assert.equal(needsStep(v), true, '다음에 할 일이 있는 까닭은 눈에 띄게');
    assert.equal(action(v, 'reject')!.disabled, false, '물릴 수는 있다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
  const now = await open(detail());
  try { assert.ok(testId(now, 'rsi-outdated') === null); } finally { await now.cleanup(); }
});

test('본 내용의 지문이 없으면: 승인을 보내지 않고 새로 고침을 안내한다 — 받으면 승인할 수 있다', async () => {
  const { review_hash: _, ...early } = detail().candidate;
  let shown: RsiCandidateDetail = detail({ candidate: early });
  const v = await open(() => ok(shown));
  try {
    assert.equal(action(v, 'approve')!.disabled, true);
    assert.equal(v.window.document.getElementById('rsi-blocked-approve')!.textContent, t.blocked.no_review_hash);
    assert.equal(action(v, 'reject')!.disabled, false, '다른 결정에는 지문이 필요 없다');
    shown = detail();
    await v.click(v.byText('button', t.refresh)!);
    await v.until(() => !action(v, 'approve')!.disabled, '승인할 수 있음');
    assert.ok(v.byText('button', t.refresh) === undefined);
    assert.deepEqual(posts(v), []);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
