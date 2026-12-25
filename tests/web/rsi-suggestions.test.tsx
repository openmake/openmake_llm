/**
 * RSI 정리 제안과 이슈 초안 — 무엇을 왜 정리하자는지 보고 정한다. 강등은 되돌릴 수 없으므로 무엇이 내려가는지 확인 창에 글을 보이고,
 * 이슈 초안은 사람이 복사해 갈 뿐 어디에도 보내지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { BASE, byLabel, choose, confirmWith, cycle, dialog, frame, metrics, routes, testId } from './rsi-fixtures';
import { CycleRuns } from '../../apps/web/components/admin/rsi/cycle-runs';
import { MetricsView } from '../../apps/web/components/admin/rsi/metrics-view';
import { IssueDraftsView, SuggestionsView } from '../../apps/web/components/admin/rsi/suggestions-view';
import type { RsiSuggestion, RsiSuggestionMember } from '../../apps/web/lib/rsi-admin';
import { connectToastHost } from '../../apps/web/lib/toast';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const s = t.suggestions;
const LIST = `GET ${BASE}/suggestions`;
const AT = '2026-12-25T06:00:00.000Z';
const SCOPE = { type: 'agent', id: 'coder' };
const member = (id: string, over: Partial<RsiSuggestionMember> = {}): RsiSuggestionMember =>
  ({ candidate_id: id, kind: 'prompt', scope: SCOPE, target: null, content: `지침 ${id} <b>글</b>`, status: 'active', ...over });
const suggestion = (id: string, kind: string, over: Partial<RsiSuggestion> = {}): RsiSuggestion => ({
  id, kind, surface: 'chat', scope: SCOPE, reasons: [kind === 'merge' ? 'duplicate' : kind], status: 'open', members: [member('31'), member('32')],
  draft: null, rubric_id: null, issue: null, decided_by: null, decided_at: null, note: null, result_candidate_id: null, created_at: AT, ...over,
});
const merge = (over: Partial<RsiSuggestion> = {}) => suggestion('1', 'merge', { draft: { content: '합친 지침 <i>글</i>', hypothesis: '같은 말을 줄인다', generator_model: 'model-a' }, ...over });
const conflict = (over: Partial<RsiSuggestion> = {}) => suggestion('2', 'conflict', { scope: null, members: [member('31'), member('32', { scope: { type: 'model', id: 'model-a' }, status: 'canary' })], ...over });
const retire = (reason = 'unused', over: Partial<RsiSuggestion> = {}) => suggestion('3', 'retire', { reasons: [reason], members: [member('31')], ...over });
const issue = (over: Partial<RsiSuggestion> = {}) => suggestion('20', 'issue', {
  surface: 'agent_task', reasons: ['widespread_error'], members: [], rubric_id: '8',
  issue: { title: '변환 도구가 시간을 넘긴다', body: '## 무엇이 잘못되나\n<img src=x> [링크](https://example.com)', generator_model: 'model-a' }, ...over,
});
const outcome = (id: string, kind: string, over = {}) => ({ id, kind, status: 'accepted', result_candidate_id: null, retired_candidate_id: null, ...over });

const open = (ui: React.ReactNode, over: Routes, options = {}) => mount(frame(ui), routes(over), options);
const card = (v: View, id: string) => v.window.document.querySelector<HTMLElement>(`[data-suggestion="${id}"]`);
const accept = (root: ParentNode | null) => root!.querySelector<HTMLButtonElement>('[data-decision="accept"]');
const dismiss = (root: ParentNode | null) => root!.querySelector<HTMLButtonElement>('[data-decision="dismiss"]');
const posts = (v: View) => v.calls.filter((c) => c.method === 'POST').map((c) => [c.path.slice(BASE.length), c.body]);
const asked = (v: View) => v.calls.filter((c) => c.path.startsWith(`${BASE}/suggestions`) && c.method === 'GET').map((c) => c.path.split('?')[1] ?? '');
/** 알림을 모은다 */
const collect = () => { const toasts: Array<[string, string]> = []; const release = connectToastHost((x) => { toasts.push([x.tone, x.message]); }); return { toasts, release }; };

test('합치기: 원본들과 합친 글을 나란히 보이고, 받아들이면 새 후보로 가는 길을 남긴다', async () => {
  let shown = [merge()];
  const { toasts, release } = collect();
  const v = await open(<SuggestionsView />, { [LIST]: () => ok({ suggestions: shown }), [`POST ${BASE}/suggestions/1/accept`]: () => { shown = []; return ok(outcome('1', 'merge', { result_candidate_id: '57' })); } });
  try {
    const c = card(v, '1')!;
    for (const part of [s.kinds.merge, s.reasons.duplicate, 'coder', '지침 31 <b>글</b>', '지침 32 <b>글</b>']) assert.ok(c.textContent!.includes(part), part);
    const draft = testId(v, 'rsi-merge-draft')!.textContent!;
    for (const part of ['합친 지침 <i>글</i>', '같은 말을 줄인다', 'model-a']) assert.ok(draft.includes(part), `글자 그대로: ${part}`);
    assert.ok(!draft.includes('지침 31'));
    assert.ok(c.querySelector('b, i') === null);
    assert.equal(c.querySelectorAll('[data-decision="accept"]').length, 1);
    await v.click(accept(c)!);
    assert.ok(dialog(v)!.textContent!.includes(s.mergeConfirm));
    await confirmWith(v, '같은 말');
    await v.until(() => testId(v, 'rsi-merged') !== null && card(v, '1') === null, '새 후보 안내');
    assert.deepEqual(posts(v), [['/suggestions/1/accept', { reason: '같은 말' }]]);
    assert.equal(testId(v, 'rsi-merged')!.querySelector('a')!.getAttribute('href'), '/admin/rsi?candidate=57');
    assert.ok(v.text().includes(s.empty));
    assert.deepEqual(toasts, [['success', s.mergeDone]]);
    assert.deepEqual(v.intlErrors, []);
  } finally { release(); await v.cleanup(); }
});

test('충돌: 강등할 쪽을 고르고, 그 글을 확인한 뒤 고른 후보를 보낸다 — 범위가 다르면 지침마다 적는다', async () => {
  const v = await open(<SuggestionsView />, { [LIST]: () => ok({ suggestions: [conflict()] }), [`POST ${BASE}/suggestions/2/accept`]: () => ok(outcome('2', 'conflict', { retired_candidate_id: '32' })) });
  try {
    const c = card(v, '2')!;
    assert.ok(c.textContent!.includes(s.manyScopes));
    const second = c.querySelector('[data-member="32"]')!;
    assert.ok(second.textContent!.includes(`${t.scopeTypes.model} model-a`) && second.textContent!.includes(t.statuses.canary));
    assert.equal(second.querySelector('a')!.getAttribute('href'), '/admin/rsi?candidate=32');
    assert.deepEqual([...c.querySelectorAll('[data-decision="accept"]')].map((b) => b.textContent), ['#31 강등', '#32 강등']);
    await v.click(accept(second)!);
    const text = dialog(v)!.textContent!;
    assert.ok(text.includes(s.demoteConfirm) && text.includes('지침 32 <b>글</b>') && !text.includes('지침 31'), text);
    await confirmWith(v, '32 가 낡음');
    await v.until(() => dialog(v) === null, '닫힘');
    assert.deepEqual(posts(v), [['/suggestions/2/accept', { reason: '32 가 낡음', retire: '32' }]]);
    assert.ok(testId(v, 'rsi-merged') === null, '생긴 후보가 없다');
  } finally { await v.cleanup(); }
});

test('강등 제안의 기간은 서버가 준 일수로 적는다', async () => {
  const v = await open(<SuggestionsView />, { [LIST]: () => ok({ suggestions: [retire('unused')], idle_days: 45 }) });
  try { assert.ok(card(v, '3')!.textContent!.includes('45일 동안')); } finally { await v.cleanup(); }
});

test('강등 제안: 까닭을 말로 풀고 기간을 적으며, 고를 것이 없으므로 `retire` 를 보내지 않는다', async () => {
  for (const [reason, text] of [['unused', '30일 동안'], ['paused', '30일 넘게'], ['superseded', s.reasons.superseded], ['new_reason', 'new_reason']]) {
    const v = await open(<SuggestionsView />, { [LIST]: () => ok({ suggestions: [retire(reason)] }), [`POST ${BASE}/suggestions/3/accept`]: () => ok(outcome('3', 'retire', { retired_candidate_id: '31' })) });
    try {
      assert.ok(card(v, '3')!.textContent!.includes(text), reason);
      await v.click(accept(card(v, '3'))!);
      assert.ok(dialog(v)!.textContent!.includes('지침 31 <b>글</b>'));
      await confirmWith(v, '쓰이지 않음');
      await v.until(() => dialog(v) === null, '닫힘');
      assert.deepEqual(posts(v), [['/suggestions/3/accept', { reason: '쓰이지 않음' }]]);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('물리기는 지침을 그대로 둔다고 알리고, 그사이 결정됐으면(409) 창을 닫고 까닭을 알린 뒤 다시 읽는다', async () => {
  let shown = [retire()];
  const { toasts, release } = collect();
  const v = await open(<SuggestionsView />, { [LIST]: () => ok({ suggestions: shown }), [`POST ${BASE}/suggestions/3/dismiss`]: () => { shown = []; return fail(409, 'CONFLICT', '이미 결정된 제안입니다'); } });
  try {
    await v.click(dismiss(card(v, '3'))!);
    assert.ok(dialog(v)!.textContent!.includes(s.dismissConfirm));
    await confirmWith(v, '아직 필요함');
    await v.until(() => dialog(v) === null && card(v, '3') === null, '다시 읽음');
    assert.deepEqual(posts(v), [['/suggestions/3/dismiss', { reason: '아직 필요함' }]]);
    assert.deepEqual(toasts, [['error', '이미 결정된 제안입니다']]);
  } finally { release(); await v.cleanup(); }
});

test('결정한 제안: 누가 왜 정했는지와 생긴 후보를 보이고 단추는 없다 — 상태로 거를 수 있다', async () => {
  const decided = merge({ status: 'accepted', draft: null, decided_by: '7', decided_at: AT, note: '<b>겹침</b>', result_candidate_id: '57' });
  const v = await open(<SuggestionsView />, { [LIST]: () => ok({ suggestions: [decided] }) });
  try {
    await choose(v, byLabel<HTMLSelectElement>(v, 'select', t.queue.status), 'accepted');
    await choose(v, byLabel<HTMLSelectElement>(v, 'select', t.queue.status), '');
    assert.deepEqual(asked(v), ['status=open', 'status=accepted', '']);
    const c = card(v, '1')!;
    assert.ok(c.textContent!.includes(s.statuses.accepted) && testId(v, 'rsi-decided')!.textContent!.includes('<b>겹침</b>'));
    assert.ok([...c.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/admin/rsi?candidate=57'));
    assert.ok(c.querySelector('button') === null);
    assert.ok(testId(v, 'rsi-merge-draft') === null, '결정하면 합친 글은 지워진다');
  } finally { await v.cleanup(); }
});

test('강등하면 후보는 `expired` 로 닫힌다 — 어느 쪽을 강등했는지 확실하면 만료가 아니라 강등이라고 적는다', async () => {
  const ended = (id: string, status = 'expired') => member(id, { status });
  const cases: Array<[RsiSuggestion, string[]]> = [
    [conflict({ status: 'accepted', members: [ended('31', 'active'), ended('32')] }), [t.statuses.active, t.statuses.demoted]],
    // 남은 쪽도 나중에 닫혔으면 서버가 적어 둔 것으로만 가릴 수 있다
    [conflict({ status: 'accepted', members: [ended('31'), ended('32')], retired_candidate_id: '32' }), [t.statuses.expired, t.statuses.demoted]],
    [conflict({ status: 'accepted', members: [ended('31'), ended('32')], retired_candidate_id: null }), [t.statuses.expired, t.statuses.expired]],
    [retire('unused', { status: 'accepted', members: [ended('31')] }), [t.statuses.demoted]],
    [retire('unused', { status: 'dismissed', members: [ended('31')] }), [t.statuses.expired]],
    [merge({ status: 'accepted', draft: null, members: [ended('31'), ended('32', 'active')] }), [t.statuses.expired, t.statuses.active]],
  ];
  for (const [item, labels] of cases) {
    const v = await open(<SuggestionsView />, { [LIST]: () => ok({ suggestions: [item] }) });
    try {
      const rows = [...card(v, item.id)!.querySelectorAll('[data-member]')];
      assert.deepEqual(rows.map((r) => labels.find((l) => r.textContent!.includes(l))), labels, `${item.kind} ${item.status}`);
    } finally { await v.cleanup(); }
  }
});

test('정리 제안과 이슈 초안을 섞지 않는다 — 아직 모르는 종류는 보이되 물리기만 둔다', async () => {
  const mixed = { [LIST]: () => ok({ suggestions: [issue(), retire(), suggestion('9', 'split')] }) };
  const v = await open(<SuggestionsView />, mixed);
  try {
    assert.ok(card(v, '20') === null);
    assert.ok(card(v, '3'));
    assert.ok(card(v, '9')!.textContent!.includes('split'));
    assert.ok(accept(card(v, '9')) === null);
    assert.ok(dismiss(card(v, '9')));
  } finally { await v.cleanup(); }
  const issues = await open(<IssueDraftsView />, mixed);
  try {
    assert.deepEqual(asked(issues), ['status=open&kind=issue']);
    assert.ok(card(issues, '20') && !card(issues, '3'));
  } finally { await issues.cleanup(); }
});

test('이슈 초안: 글을 그리지 않고 그대로 보이며, 제목과 본문을 따로 복사한다 — 받아들이는 것은 옮겼다는 기록이다', async () => {
  const { toasts, release } = collect();
  const v = await open(<IssueDraftsView />, { [LIST]: () => ok({ suggestions: [issue()] }), [`POST ${BASE}/suggestions/20/accept`]: () => ok(outcome('20', 'issue')) });
  const writes: string[] = [];
  let denied = false;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x: string) => { if (denied) throw new Error('denied'); writes.push(x); } } });
  try {
    const c = card(v, '20')!;
    for (const part of ['변환 도구가 시간을 넘긴다', '## 무엇이 잘못되나\n<img src=x> [링크](https://example.com)', t.issues.readFirst, t.issues.reasons.widespread_error, `${t.detail.rubric} #8`, 'model-a']) assert.ok(c.textContent!.includes(part), part);
    assert.ok(c.querySelector('img, h2, a') === null, '모델이 쓴 글을 HTML·링크로 바꾸지 않는다');
    await v.click(v.byText('button', t.issues.copyTitle)!);
    await v.click(v.byText('button', t.issues.copyBody)!);
    assert.deepEqual(writes, [issue().issue!.title, issue().issue!.body]);
    denied = true;
    await v.click(v.byText('button', t.issues.copyBody)!);
    assert.deepEqual(toasts, [['success', t.issues.copied], ['success', t.issues.copied], ['error', t.issues.copyFailed]]);
    assert.equal(accept(c)!.textContent, t.issues.accept);
    await v.click(accept(c)!);
    assert.ok(dialog(v)!.textContent!.includes(t.issues.acceptConfirm));
    await confirmWith(v, '#123');
    await v.until(() => dialog(v) === null, '닫힘');
    assert.deepEqual(posts(v), [['/suggestions/20/accept', { reason: '#123' }]]);
    assert.deepEqual(v.intlErrors, []);
  } finally { release(); Reflect.deleteProperty(navigator, 'clipboard'); await v.cleanup(); }
});

test('이슈 초안을 물리면 글이 지워진다고 먼저 알리고, 지워진 초안은 그렇다고 적는다', async () => {
  let shown = issue();
  const v = await open(<IssueDraftsView />, {
    [LIST]: () => ok({ suggestions: [shown] }),
    [`POST ${BASE}/suggestions/20/dismiss`]: () => { shown = issue({ status: 'dismissed', issue: null, decided_by: '7', decided_at: AT, note: '이미 고침' }); return ok(outcome('20', 'issue', { status: 'dismissed' })); },
  });
  try {
    await v.click(dismiss(card(v, '20'))!);
    assert.ok(dialog(v)!.textContent!.includes(t.issues.dismissConfirm));
    await confirmWith(v, '이미 고침');
    await v.until(() => v.text().includes(t.issues.erased), '지워진 초안');
    assert.ok(card(v, '20')!.querySelector('button') === null);
    assert.ok(card(v, '20')!.textContent!.includes(t.issues.untitled));
  } finally { await v.cleanup(); }
});

test('경로가 없거나(404) 이슈를 모르는 서버(400)면 오류가 아니라 없는 기능이다 — 다른 오류는 오류로 보인다', async () => {
  for (const [ui, status, missing] of [[<SuggestionsView key="a" />, 404, true], [<IssueDraftsView key="b" />, 404, true], [<IssueDraftsView key="c" />, 400, true], [<SuggestionsView key="d" />, 400, false], [<IssueDraftsView key="e" />, 500, false]] as const) {
    const v = await open(ui, { [LIST]: () => fail(status, 'X', '읽지 못함') });
    try {
      await v.until(() => v.text().includes(missing ? t.state.unavailable : '읽지 못함'), String(status));
      assert.equal(v.window.document.querySelector('[role="alert"]') === null, missing);
    } finally { await v.cleanup(); }
  }
});

test('지표와 사이클에서 두 보기로 이어진다 — 만든 것이 없거나 수를 모르는 서버면 잇지 않는다', async () => {
  const hrefs = (v: View) => [...v.window.document.querySelectorAll('a')].map((a) => a.getAttribute('href')).filter((h) => /view=(suggestions|issues)/.test(h ?? ''));
  const BOTH = ['/admin/rsi?view=suggestions', '/admin/rsi?view=issues'];
  const base = metrics();
  for (const [load, expected] of [[{ ...base.load, open_suggestions: 4, open_issues: 0 }, BOTH], [base.load, []]] as const) {
    const v = await open(<MetricsView />, { [`GET ${BASE}/metrics`]: () => ok({ ...base, load }) });
    try {
      assert.deepEqual(hrefs(v), expected);
      assert.equal(v.text().includes(t.metrics.openSuggestions), expected.length > 0);
    } finally { await v.cleanup(); }
  }
  const stage = { saved: 0, rejected: {}, skipped_for_budget: 1 };
  const cycles = [
    cycle('8', { result: { rubrics: stage, proposals: stage, failed_rubrics: [], sleep: { suggested: { merge: 1, conflict: 0, retire: 2 }, rejected: { 'critic:duplicate': 1, merge_schema: 1 }, skipped_for_budget: 2 }, issues: { suggested: 1, rejected: { schema: 1, not_code: 3 }, skipped_for_budget: 3 } } }),
    cycle('7', { result: { failed_rubrics: [], sleep: { suggested: { merge: 0 }, rejected: {}, skipped_for_budget: 0 } } }),
  ];
  const v = await open(<CycleRuns config={undefined} />, { [`GET ${BASE}/cycles`]: () => ok({ cycles }) });
  try {
    await v.until(() => v.window.document.querySelector('[data-cycle="8"]') !== null, '사이클');
    assert.deepEqual(hrefs(v), BOTH);
    const text = v.window.document.querySelector('[data-cycle="8"]')!.textContent!;
    for (const part of [`3건 만듦${s.kinds.merge} 1 · ${s.kinds.retire} 2`, `${t.rejectionStages.critic}: ${t.reasons.duplicate} 1`, `${t.reasons.merge_schema} 1`, `${t.reasons.not_code} 3 · ${t.reasons.answer_schema} 1`, t.cycles.skipped.replace('{count}', '7')]) assert.ok(text.includes(part), `${part} — ${text}`);
    assert.ok(!text.includes(s.kinds.conflict), '없는 것은 적지 않는다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('영어 문구로도 그린다', async () => {
  const options = { locale: 'en', messages: en };
  const v = await open(<><SuggestionsView /><IssueDraftsView /></>, { [LIST]: () => ok({ suggestions: [merge(), conflict(), retire(), issue()] }) }, options);
  try {
    const e = en.adminRsi;
    for (const part of [e.suggestions.help, e.suggestions.merge, 'Demote #32', 'Not applied once in 30 days.', e.issues.accept, e.issues.readFirst]) assert.ok(v.text().includes(part), part);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
