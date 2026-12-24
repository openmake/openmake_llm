/**
 * RSI 루브릭 검토 — 루브릭과 근거가 나란히 있고, 받아들일 때 누출을 확인하게 하며, 후보가 된 것은 바꾸지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { BASE, byLabel, choose, confirmWith, detail, dialog, frame, newClient, routes, rubric, testId } from './rsi-fixtures';
import { RubricReview } from '../../apps/web/components/admin/rsi/rubric-review';
import type { RsiRubric } from '../../apps/web/lib/rsi-admin';
import { connectToastHost } from '../../apps/web/lib/toast';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const LIST = `GET ${BASE}/rubrics`;
const REVIEW = `POST ${BASE}/rubrics/4/review`;

const open = (rubrics: RsiRubric[], over: Routes = {}, options = {}) => mount(frame(<RubricReview />), routes({ [LIST]: () => ok({ rubrics }), ...over }), options);
const card = (v: View, id: string) => v.window.document.querySelector<HTMLElement>(`[data-rubric="${id}"]`)!;
const button = (v: View, id: string, decision: string) => card(v, id).querySelector<HTMLButtonElement>(`[data-decision="${decision}"]`);
/** 목록을 읽을 때 물은 상태 */
const lists = (v: View) => v.calls.filter((c) => c.method === 'GET' && c.path.startsWith(`${BASE}/rubrics`)).map((c) => new URL(c.path, 'http://localhost').searchParams.get('status'));

test('초안마다 루브릭 네 항목과 근거를 나란히 보인다 — 신호 종류를 주지 않는 서버면 건수만', async () => {
  const v = await open([rubric('4'), rubric('5', { users: 1, evidence_summary: { ...detail().evidence!, users: 1 } })]);
  try {
    for (const part of ['행동 4', '있는 파일을 고칠 때', '새 파일은 아니다', '빈 폴더에서 시작', '사용자 3명에게서 나온 신호 9건', t.detail.noKinds, 'sandbox:interactive']) assert.ok(card(v, '4').textContent!.includes(part), part);
    assert.equal(card(v, '4').querySelector('[data-testid="rsi-narrow-evidence"]'), null);
    assert.ok(card(v, '5').textContent!.includes('tool=edit_file error_kind=not_found') && !card(v, '5').textContent!.includes(t.detail.noKinds));
    assert.equal(card(v, '5').querySelector('[data-testid="rsi-narrow-evidence"]')!.textContent, t.detail.oneUser);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('받아들이기: 사유 없이는 막히고, 확인 창이 무슨 일이 생기는지와 확인할 글을 보이고, 결정을 보낸 뒤 다시 읽는다', async () => {
  let rubrics = [rubric('4', { users: 1 })];
  const v = await open([], { [LIST]: () => ok({ rubrics }), [REVIEW]: () => { rubrics = []; return ok({ id: '4', status: 'accepted' }); } });
  try {
    await v.click(button(v, '4', 'accept')!);
    const text = dialog(v)!.textContent!;
    for (const part of [t.rubrics.acceptConfirm, t.leak.check, t.detail.oneUser, '행동 4', '있는 파일을 고칠 때', '새 파일은 아니다', '빈 폴더에서 시작']) assert.ok(text.includes(part), part);
    assert.equal(dialog(v)!.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled, true, '사유 없음');
    await confirmWith(v, '남의 정보가 없음');
    await v.until(() => v.text().includes(t.rubrics.empty), '검토할 것이 없어짐');
    assert.equal(dialog(v), null);
    assert.deepEqual(v.calls.filter((c) => c.method === 'POST').map((c) => c.body), [{ decision: 'accept', reason: '남의 정보가 없음' }]);
  } finally { await v.cleanup(); }
});

test('물리기는 누출을 묻지 않고, 그사이 후보가 되었으면(409) 창을 닫고 서버의 까닭을 알린다', async () => {
  const toasts: unknown[] = [];
  const release = connectToastHost((toast) => { toasts.push([toast.tone, toast.message]); });
  const v = await open([rubric('4')], { [REVIEW]: () => fail(409, 'CONFLICT', '이미 후보로 옮겨진 루브릭입니다') });
  try {
    await v.click(button(v, '4', 'reject')!);
    assert.equal(testId(v, 'rsi-leak-check'), null);
    const before = lists(v).length;
    await confirmWith(v, '근거가 약함');
    await v.until(() => dialog(v) === null, '닫힘');
    assert.deepEqual(toasts, [['error', '이미 후보로 옮겨진 루브릭입니다']]);
    assert.ok(lists(v).length > before, '다시 읽음');
  } finally { release(); await v.cleanup(); }
});

test('상태에 따라 할 수 있는 결정만 있다 — 후보가 되었거나 쓰지 않는 루브릭은 바꿀 수 없다', async () => {
  const v = await open([
    rubric('1', { status: 'draft' }), rubric('2', { status: 'accepted' }), rubric('3', { status: 'rejected' }), rubric('4', { status: 'accepted', has_candidate: true }), rubric('5', { status: 'retired' }),
  ]);
  try {
    const decisions = (id: string) => [...card(v, id).querySelectorAll('[data-decision]')].map((b) => b.getAttribute('data-decision'));
    assert.deepEqual(['1', '2', '3', '4', '5'].map(decisions), [['accept', 'reject'], ['reject'], ['accept'], [], []]);
    assert.ok(card(v, '4').textContent!.includes(t.rubrics.hasCandidate));
    assert.equal(card(v, '4').querySelector('a')!.getAttribute('href'), '/admin/rsi');
  } finally { await v.cleanup(); }
});

test('검토 대기부터 보이고, 상태로 거른다', async () => {
  const v = await open([]);
  try {
    assert.ok(v.text().includes(t.rubrics.empty));
    await choose(v, byLabel(v, 'select', t.queue.status), 'accepted');
    await v.until(() => v.text().includes(t.rubrics.emptyFiltered), '거른 빈 상태');
    await choose(v, byLabel(v, 'select', t.queue.status), '');
    assert.deepEqual(lists(v), ['draft', 'accepted', null]);
  } finally { await v.cleanup(); }
});

test('카드의 루브릭 네 항목과 증거 상세도 숨은 글자를 드러낸다', async () => {
  const kinds = [{ signal_type: 'tool_error', outcome: 'failure', count: 1, detail: { tool: 'edit\u200Dfile' } }];
  const v = await open([rubric('4', { behavior: 'a\u200B', context: 'b\u202E', boundary: 'c\u2060', counterexamples: ['d\u00AD', 'e\u3164'], evidence_summary: { ...detail().evidence!, kinds } })]);
  try {
    assert.deepEqual([...card(v, '4').querySelectorAll('[data-hidden-char]')].map((m) => m.textContent), ['U+200B', 'U+202E', 'U+2060', 'U+00AD', 'U+3164', 'U+200D']);
  } finally { await v.cleanup(); }
});

test('받아들일 때는 연 순간에 본 내용의 지문을 싣는다 — 서버가 주지 않으면 싣지 않고, 물릴 때도 싣지 않는다', async () => {
  const hash = 'a'.repeat(64);
  for (const [decision, given, sent] of [['accept', hash, hash], ['accept', undefined, undefined], ['reject', hash, undefined]] as const) {
    const client = newClient();
    let rubrics = [rubric('4', { review_hash: given })];
    const v = await mount(frame(<RubricReview />, { client }), routes({ [LIST]: () => ok({ rubrics }), [REVIEW]: () => ok({ id: '4', status: 'accepted' }) }));
    try {
      await v.click(button(v, '4', decision)!);
      // 창을 연 뒤 목록이 다시 읽혀 내용이 바뀌어도, 본 것의 지문을 보낸다
      rubrics = [rubric('4', { behavior: '바뀐 행동', review_hash: given && 'b'.repeat(64) })];
      await act(async () => { await client.invalidateQueries(); });
      await v.until(() => card(v, '4').textContent!.includes('바뀐 행동'), '다시 읽힘');
      await confirmWith(v, '확인함');
      await v.until(() => dialog(v) === null, '닫힘');
      assert.deepEqual(v.calls.filter((c) => c.method === 'POST').map((c) => c.body), [{ decision, reason: '확인함', ...(sent ? { review_hash: sent } : {}) }]);
    } finally { await v.cleanup(); }
  }
});

test('루브릭의 글은 글자로만 그린다 — 확인 창에서도', async () => {
  const evil = '<img src=x onerror=alert(1)> https://evil.example \u202Egnp.exe';
  const v = await open([rubric('4', { behavior: evil, scope_id: evil })]);
  try {
    await v.click(button(v, '4', 'accept')!);
    assert.equal(v.window.document.querySelectorAll('img, a[href*="evil"]').length, 0);
    assert.equal(testId(v, 'rsi-leak-check')!.querySelector('[data-hidden-char]')!.textContent, 'U+202E');
  } finally { await v.cleanup(); }
});

test('영어 문구로도 빠짐없이 그린다', async () => {
  const v = await open([rubric('4', { users: 1 }), rubric('5', { status: 'accepted', has_candidate: true })], {}, { locale: 'en', messages: en });
  try {
    await v.click(button(v, '4', 'accept')!);
    for (const part of [en.adminRsi.rubrics.help, en.adminRsi.leak.check, en.adminRsi.rubrics.hasCandidate]) assert.ok(v.text().includes(part), part);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
