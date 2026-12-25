/**
 * 후보 직접 쓰기 — 서버가 준 표면·종류·범위만 고르고, 올리면 상세로 간다. 검사에 걸리면 까닭과 겹친 후보를 보이고 적은 글은 남는다.
 * 사람이 쓴 것은 큐·상세·지표·루브릭에서 증거로 만든 것과 구별된다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { BASE, candidate, choose, config, detail, frame, metrics, queue, routes, rubric, testId, WRITE_OPTIONS } from './rsi-fixtures';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import { CandidateQueue } from '../../apps/web/components/admin/rsi/candidate-queue';
import { MetricsView } from '../../apps/web/components/admin/rsi/metrics-view';
import { RubricReview } from '../../apps/web/components/admin/rsi/rubric-review';
import type { RsiConfig } from '../../apps/web/lib/rsi-admin';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const TEXT = '파일을 고치기 전에 그 파일을 먼저 읽는다';
const BOUNDARY = '새 파일을 만들 때';
const RATIONALE = '읽지 않고 고치다가 실패하는 일이 잦다';
const POST = `POST ${BASE}/candidates`;

const field = <T extends HTMLElement = HTMLInputElement>(v: View, name: string) => v.window.document.querySelector<T>(`[data-testid="rsi-write"] [name="${name}"]`)!;
const options = (v: View, name: string) => [...field<HTMLSelectElement>(v, name).options].map((o) => o.value);
const submit = (v: View) => testId(v, 'rsi-write')!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const alertOf = (v: View) => testId(v, 'rsi-write')!.querySelector('[role="alert"]');

/** 폼을 편 큐 */
async function opened(over: Partial<RsiConfig> = {}, extra: Routes = {}, visited: string[] = []) {
  const v = await mount(
    frame(<CandidateQueue filter={{}} onFilter={() => {}} />, { push: (href) => visited.push(href) }),
    routes({ [`GET ${BASE}/config`]: () => ok(config(over)), [`GET ${BASE}/candidates`]: () => ok(queue([])), ...extra }),
  );
  await v.until(() => Boolean(v.byText('button', t.write.open)), '직접 쓰기 단추');
  await v.click(v.byText('button', t.write.open)!);
  return v;
}
async function fill(v: View) {
  await v.type(field<HTMLTextAreaElement>(v, 'text'), TEXT);
  await v.type(field(v, 'boundary'), BOUNDARY);
  await v.type(field<HTMLTextAreaElement>(v, 'rationale'), RATIONALE);
}

test('적은 글을 고른 표면·종류·범위와 함께 올리고 상세로 간다', async () => {
  const visited: string[] = [];
  const bodies: unknown[] = [];
  const v = await opened({}, { [POST]: ({ body }) => { bodies.push(body); return ok({ id: '41', status: 'draft', critique_skipped: null }); } }, visited);
  try {
    assert.deepEqual([options(v, 'surface'), options(v, 'kind'), options(v, 'scopeType'), options(v, 'scopeId')],
      [['agent_task', 'code_agent'], ['prompt', 'tool_guide'], ['task_type', 'model'], ['sandbox:interactive', 'local:interactive']]);
    assert.ok(submit(v).disabled, '빈 글은 올릴 수 없다');
    await fill(v);
    await choose(v, field<HTMLSelectElement>(v, 'scopeId'), 'local:interactive');
    assert.equal(testId(v, 'rsi-write-critique')!.textContent, t.write.critiqueWillRun);
    await v.click(submit(v));
    await v.until(() => visited.length > 0, '상세로 이동');
    assert.deepEqual(visited, ['/admin/rsi?candidate=41']);
    assert.deepEqual(bodies, [{ surface: 'agent_task', kind: 'prompt', scope: { type: 'task_type', id: 'local:interactive' }, text: TEXT, boundary: BOUNDARY, rationale: RATIONALE }]);
  } finally { await v.cleanup(); }
});

test('표면을 바꾸면 종류와 범위가 그 표면의 것으로 바뀌고, 도구 안내에만 도구 이름을 묻는다', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const v = await opened({}, { [POST]: ({ body }) => { bodies.push(body as Record<string, unknown>); return ok({ id: '42', critique_skipped: null }); } });
  try {
    await fill(v);
    await choose(v, field<HTMLSelectElement>(v, 'kind'), 'tool_guide');
    assert.ok(submit(v).disabled, '도구 이름이 없다');
    await v.type(field(v, 'target'), 'edit_file');
    assert.ok(!submit(v).disabled);

    await choose(v, field<HTMLSelectElement>(v, 'surface'), 'code_agent');
    assert.deepEqual([options(v, 'kind'), options(v, 'scopeType'), field(v, 'target') === null], [['prompt'], ['agent', 'model'], true]);
    assert.match(testId(v, 'rsi-write')!.textContent!, /1,500바이트/);
    assert.ok(submit(v).disabled, '범위 id 가 없다');
    await v.type(field(v, 'scopeId'), ' build ');
    await v.click(submit(v));
    await v.until(() => bodies.length > 0, '올림');
    assert.deepEqual([bodies[0].scope, 'target' in bodies[0], bodies[0].kind], [{ type: 'agent', id: 'build' }, false, 'prompt']);
  } finally { await v.cleanup(); }
});

test('검사에 걸리면 까닭과 겹친 후보를 보이고 적은 글은 남는다. 접었다 펴도 남는다', async () => {
  const v = await opened({}, { [POST]: () => fail(409, 'RSI_DUPLICATE', '서버의 문장', { reasons: ['duplicate', 'widens_scope'], matched: ['candidate:12', 'f2:x'] }) });
  try {
    await fill(v);
    await v.click(submit(v));
    await v.until(() => Boolean(alertOf(v)), '거절');
    const shown = alertOf(v)!;
    for (const text of [t.write.refused, t.reasons.duplicate, t.reasons.widens_scope]) assert.ok(shown.textContent!.includes(text), text);
    assert.deepEqual([...shown.querySelectorAll('a')].map((a) => a.getAttribute('href')), ['/admin/rsi?candidate=12']);
    assert.ok(!submit(v).disabled, '고쳐서 다시 올릴 수 있다');
    await v.click(v.byText('button', t.write.close)!);
    assert.ok(testId(v, 'rsi-write') === null);
    await v.click(v.byText('button', t.write.open)!);
    assert.equal(field(v, 'text').value, TEXT);
  } finally { await v.cleanup(); }
});

test('비평 모델이 답하지 못한 것과 그사이 켜진 중단은 화면의 말로 알린다', async () => {
  for (const [status, code, text] of [[503, 'RSI_CRITIC_UNAVAILABLE', t.refused.critic_unavailable], [409, 'RSI_KILL_SWITCH_ENGAGED', t.actions.stoppedMeanwhile]] as const) {
    const v = await opened({}, { [POST]: () => fail(status, code, '서버의 문장') });
    try {
      await fill(v);
      await v.click(submit(v));
      await v.until(() => Boolean(alertOf(v)), code);
      assert.equal(alertOf(v)!.textContent, text);
    } finally { await v.cleanup(); }
  }
});

test('RSI 가 꺼져 있어도 쓸 수 있고 비평이 없다고 알린다. 중단이 걸려 있으면 막고, 이 길이 없는 서버면 단추가 없다', async () => {
  const off = await opened({ enabled: false, manual_candidate: { ...WRITE_OPTIONS, critique_skipped: 'disabled' } });
  try {
    await fill(off);
    assert.ok(!submit(off).disabled);
    assert.ok(testId(off, 'rsi-write-critique')!.textContent!.includes(t.write.skipReasons.disabled));
  } finally { await off.cleanup(); }

  const stopped = await opened({ kill_switch: true });
  try {
    assert.ok(stopped.window.document.querySelector<HTMLFieldSetElement>('[data-testid="rsi-write"] fieldset')!.disabled);
    assert.ok(testId(stopped, 'rsi-write')!.textContent!.includes(t.blocked.kill_switch));
  } finally { await stopped.cleanup(); }

  const old = await mount(frame(<CandidateQueue filter={{}} onFilter={() => {}} />), routes({ [`GET ${BASE}/config`]: () => ok(config({ manual_candidate: undefined })), [`GET ${BASE}/candidates`]: () => ok(queue([candidate('30')])) }));
  try {
    await old.until(() => Boolean(old.window.document.querySelector('[data-candidate]')), '큐');
    assert.ok(old.byText('button', t.write.open) == null);
  } finally { await old.cleanup(); }
});

test('사람이 쓴 것은 큐·상세·지표·루브릭에서 구별되고, 상세는 증거 대신 누가 썼고 비평을 거쳤는지를 보인다', async () => {
  const e = en.adminRsi;
  const count = (v: View) => v.window.document.body.textContent!.split(e.write.badge).length - 1;
  const show = async (ui: React.ReactNode, over: Routes, check: (v: View) => void) => {
    const v = await mount(frame(ui), routes(over), { locale: 'en', messages: en });
    try { await v.settle(); check(v); } finally { await v.cleanup(); }
  };
  await show(<CandidateQueue filter={{}} onFilter={() => {}} />, { [`GET ${BASE}/candidates`]: () => ok(queue([candidate('30', { origin: 'manual' }), candidate('31', { origin: 'evidence' }), candidate('32')])) }, (v) => assert.equal(count(v), 1));

  const written = detail({ manual: { by: 'admin-1', at: '2026-12-25T03:00:00.000Z', critique_skipped: 'switched_off' } }, { origin: 'manual' });
  await show(<CandidateDetail id="12" />, { [`GET ${BASE}/candidates/12`]: () => ok(written) }, (v) => {
    const source = testId(v, 'rsi-manual-source')!.textContent!;
    for (const text of [e.write.noEvidence, 'admin-1', e.write.skipReasons.switched_off]) assert.ok(source.includes(text), text);
    assert.ok(testId(v, 'rsi-evidence') === null);
    assert.equal(count(v), 1);
  });
  await show(<CandidateDetail id="12" />, { [`GET ${BASE}/candidates/12`]: () => ok(detail()) }, (v) => assert.ok(testId(v, 'rsi-manual-source') === null && testId(v, 'rsi-evidence') !== null));

  const counted = metrics();
  await show(<MetricsView />, { [`GET ${BASE}/metrics`]: () => ok({ ...counted, candidates: { ...counted.candidates, manual: 2 } }) }, (v) => assert.ok(v.window.document.body.textContent!.includes('(2 written by admins)')));
  await show(<RubricReview />, { [`GET ${BASE}/rubrics`]: () => ok({ rubrics: [rubric('4', { origin: 'manual' }), rubric('5')] }) }, (v) => {
    assert.equal(count(v), 1);
    assert.equal(v.window.document.body.textContent!.split(e.write.noEvidence).length - 1, 1);
  });
});
