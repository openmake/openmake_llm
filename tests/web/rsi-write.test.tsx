/**
 * 후보 직접 쓰기 — 서버가 준 표면·종류·범위만 고르고, 올리면 상세로 간다. 검사에 걸리면 까닭과 겹친 후보를 보이고 적은 글은 남는다.
 * 사람이 쓴 것은 큐·상세·지표·루브릭에서 증거로 만든 것과 구별된다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { BASE, blocked, candidate, choose, config, confirmWith, detail, dialog, frame, GATED_ACTIONS, metrics, promoted, queue, routes, rubric, testId, WRITE_OPTIONS } from './rsi-fixtures';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import { CandidateQueue } from '../../apps/web/components/admin/rsi/candidate-queue';
import { MetricsView } from '../../apps/web/components/admin/rsi/metrics-view';
import { RubricReview } from '../../apps/web/components/admin/rsi/rubric-review';
import { SettingsView } from '../../apps/web/components/admin/rsi/settings-view';
import { RsiAdminApi, rsiKeys, type RsiCandidateDetail, type RsiConfig } from '../../apps/web/lib/rsi-admin';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';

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
  const v = await opened({ critic_model: 'judge-model' }, { [POST]: ({ body }) => { bodies.push(body); return ok({ id: '41', status: 'draft', critique: 'passed' }); } }, visited);
  try {
    assert.deepEqual([options(v, 'surface'), options(v, 'kind'), options(v, 'scopeType'), options(v, 'scopeId')],
      [['agent_task', 'code_agent'], ['prompt', 'tool_guide'], ['task_type', 'model'], ['sandbox:interactive', 'local:interactive']]);
    assert.ok(submit(v).disabled, '빈 글은 올릴 수 없다');
    await fill(v);
    await choose(v, field<HTMLSelectElement>(v, 'scopeId'), 'local:interactive');
    assert.equal(testId(v, 'rsi-write-critique')!.textContent, `${t.write.critiqueWillRun} ${t.write.criticModel.replace('{model}', 'judge-model')}`);
    await v.click(submit(v));
    await v.until(() => visited.length > 0, '상세로 이동');
    assert.deepEqual(visited, ['/admin/rsi?candidate=41']);
    assert.deepEqual(bodies, [{ surface: 'agent_task', kind: 'prompt', scope: { type: 'task_type', id: 'local:interactive' }, text: TEXT, boundary: BOUNDARY, rationale: RATIONALE }]);
  } finally { await v.cleanup(); }
});

test('표면을 바꾸면 종류와 범위가 그 표면의 것으로 바뀌고, 도구 안내에만 도구 이름을 묻는다', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const v = await opened({}, { [POST]: ({ body }) => { bodies.push(body as Record<string, unknown>); return ok({ id: '42', critique: 'passed' }); } });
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

test('범위 칸은 표면과 종류마다 무엇을 적을지 알린다', async () => {
  const hint = (v: View) => v.window.document.getElementById(field(v, 'scopeId').getAttribute('aria-describedby') ?? '')?.textContent;
  const surfaces = [...WRITE_OPTIONS.surfaces, { ...WRITE_OPTIONS.surfaces[1]!, surface: 'chat' as const, max_bytes: null }];
  const v = await opened({ manual_candidate: { ...WRITE_OPTIONS, surfaces } });
  try {
    assert.equal(hint(v), undefined, '작업 유형은 고르는 것이라 안내가 없다');
    for (const [surface, type, expected] of [
      ['agent_task', 'model', t.write.scopeHint.model], ['chat', 'agent', t.write.scopeHint.agent], ['chat', 'model', t.write.scopeHint.chatModel],
      ['code_agent', 'agent', t.write.scopeHint.codeAgent], ['code_agent', 'model', t.write.scopeHint.codeAgentModel],
    ] as const) {
      await choose(v, field<HTMLSelectElement>(v, 'surface'), surface);
      await choose(v, field<HTMLSelectElement>(v, 'scopeType'), type);
      assert.equal(hint(v), expected, `${surface} · ${type}`);
    }
  } finally { await v.cleanup(); }
});

test('범위 안내는 다섯 언어 모두 같은 이름과 보기를 적는다', () => {
  for (const { adminRsi } of [ko, en, ja, zh, de]) {
    const { agent, model, chatModel, codeAgent, codeAgentModel } = adminRsi.write.scopeHint;
    for (const hint of [model, chatModel, codeAgentModel]) for (const part of ['qwen3', 'qwen3.6-35b', 'latest']) assert.ok(hint.includes(part), hint);
    for (const part of ['/api/v1/models', 'local-llm:', '0.10.0']) assert.ok(codeAgentModel.includes(part), codeAgentModel);
    // 에이전트 작업에서도 openrouter/auto 처럼 이름에 그 말이 든 모델에는 맞는다
    assert.ok(model.includes('openrouter/auto'), model);
    assert.match(codeAgent, /\bbuild\b.*\bplan\b/);
    assert.ok(!/\b(build|plan)/.test(agent), agent);
  }
  for (const [{ adminRsi }, caseless] of [[ko, '대소문자는 가리지 않습니다'], [en, "Case doesn't matter"], [ja, '大文字と小文字は区別しません'], [zh, '不区分大小写'], [de, 'Groß- und Kleinschreibung spielt keine Rolle']] as const) {
    const { model, chatModel, codeAgentModel } = adminRsi.write.scopeHint;
    for (const hint of [model, chatModel, codeAgentModel]) assert.ok(hint.includes(caseless), hint);
  }
  // 코드 에이전트가 쓰는 서버 모델의 id 에는 제공자가 없다 — 외부 제공자의 이름만 맞는다고 적는다
  for (const [{ adminRsi }, external] of [[ko, '외부 제공자의 이름'], [en, 'name of an external provider'], [ja, '外部プロバイダーの名前'], [zh, '外部提供商的名称'], [de, 'Name eines externen Anbieters']] as const) {
    assert.ok(adminRsi.write.scopeHint.codeAgentModel.includes(external), external);
  }
});

test('올리는 동안과 거절된 뒤에도 초점이 단추에 남고, 그사이 칸은 바뀌지 않으며 다시 보내지 않는다. 꺼진 단추에는 까닭이 묶인다', async () => {
  let answer = (_: Response) => {};
  const v = await opened({}, { [POST]: () => new Promise<Response>((resolve) => { answer = resolve; }) });
  try {
    const why = submit(v).getAttribute('aria-describedby');
    assert.equal(submit(v).disabled, true);
    assert.equal(v.window.document.getElementById(why!)?.textContent, t.write.minimum.replace('{min}', String(WRITE_OPTIONS.min_chars)));
    await fill(v);
    assert.equal(submit(v).getAttribute('aria-describedby'), null);
    submit(v).focus();
    await v.click(submit(v));
    // 끈 단추는 브라우저가 초점을 문서 맨 앞으로 떨어뜨린다
    assert.ok(!v.window.document.activeElement!.matches(':disabled'));
    assert.ok(v.window.document.activeElement === submit(v) && submit(v).getAttribute('aria-disabled') === 'true');
    // 못 고치는 것을 칸마다 알린다 — 적은 글이 말없이 사라지지 않게
    for (const name of ['text', 'boundary', 'rationale']) assert.equal(field(v, name).readOnly, true, name);
    // 고르는 칸은 읽기 전용이 없다 — 켜 두면 고른 값을 받았다가 말없이 되돌린다
    for (const name of ['surface', 'kind', 'scopeType', 'scopeId']) assert.equal(field(v, name).disabled, true, name);
    await v.type(field<HTMLTextAreaElement>(v, 'text'), '보내는 사이에 바꾼 글');
    await v.click(submit(v));
    assert.deepEqual([field(v, 'text').value, v.calls.filter((c) => c.method === 'POST').length], [TEXT, 1]);
    submit(v).focus();
    await act(async () => { answer(fail(409, 'RSI_DUPLICATE', '서버의 문장', { reasons: ['duplicate'], matched: [] })); });
    await v.until(() => Boolean(alertOf(v)), '거절');
    assert.ok(v.window.document.activeElement === submit(v) && submit(v).getAttribute('aria-disabled') === null);
    assert.ok(!field(v, 'text').readOnly && !field(v, 'surface').disabled);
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

test('비평하지 못한 것·감사 기록을 남기지 못한 것·그사이 켜진 중단은 화면의 말로 알린다', async () => {
  for (const [status, code, text] of [[503, 'RSI_CRITIC_UNAVAILABLE', t.refused.critic_unavailable], [429, 'RSI_CRITIQUE_BUDGET', t.refused.critique_budget], [503, 'RSI_AUDIT_UNAVAILABLE', t.refused.audit_unavailable], [409, 'RSI_KILL_SWITCH_ENGAGED', t.actions.stoppedMeanwhile]] as const) {
    const v = await opened({}, { [POST]: () => fail(status, code, '서버의 문장') });
    try {
      await fill(v);
      await v.click(submit(v));
      await v.until(() => Boolean(alertOf(v)), code);
      assert.equal(alertOf(v)!.textContent, text);
    } finally { await v.cleanup(); }
  }
});

test('RSI 가 꺼져 있어도 쓸 수 있고, 비평할 모델이 없으면 비평 없이 올라간다고 알린다. 중단이 걸려 있으면 막고, 이 길이 없는 서버면 단추가 없다', async () => {
  const off = await opened({ enabled: false, manual_candidate: { ...WRITE_OPTIONS, critic_assigned: false }, critic_model: null });
  try {
    await fill(off);
    assert.ok(!submit(off).disabled);
    assert.equal(testId(off, 'rsi-write-critique')!.textContent, t.write.critiqueWillSkip);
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

  const written = detail({ manual: { by: 'admin-1', at: '2026-12-25T03:00:00.000Z', critique: 'passed', critique_reasons: [] } }, { origin: 'manual' });
  await show(<CandidateDetail id="12" />, { [`GET ${BASE}/candidates/12`]: () => ok(written) }, (v) => {
    const source = testId(v, 'rsi-manual-source')!.textContent!;
    for (const text of [e.write.noEvidence, 'admin-1', e.write.critiquePassed]) assert.ok(source.includes(text), text);
    assert.ok(testId(v, 'rsi-evidence') === null);
    assert.equal(count(v), 1);
  });
  await show(<CandidateDetail id="12" />, { [`GET ${BASE}/candidates/12`]: () => ok(detail()) }, (v) => assert.ok(testId(v, 'rsi-manual-source') === null && testId(v, 'rsi-evidence') !== null));

  const counted = metrics();
  await show(<MetricsView />, { [`GET ${BASE}/metrics`]: () => ok({ ...counted, candidates: { ...counted.candidates, manual: 2, self_approved: 1 } }) }, (v) => {
    for (const text of ['(2 written by admins)', '(1 approved by their author)']) assert.ok(v.window.document.body.textContent!.includes(text), text);
  });
  await show(<MetricsView />, { [`GET ${BASE}/metrics`]: () => ok(counted) }, (v) => assert.ok(!v.window.document.body.textContent!.includes('approved by their author')));
  await show(<RubricReview />, { [`GET ${BASE}/rubrics`]: () => ok({ rubrics: [rubric('4', { origin: 'manual' }), rubric('5')] }) }, (v) => {
    assert.equal(count(v), 1);
    assert.equal(v.window.document.body.textContent!.split(e.write.noEvidence).length - 1, 1);
  });
});

const action = (v: View, name: string) => v.window.document.querySelector<HTMLButtonElement>(`button[data-action="${name}"]`);
const MANUAL = { by: 'admin-1', at: '2026-12-25T03:00:00.000Z' };
const Settings = () => <SettingsView query={useQuery({ queryKey: rsiKeys.config, queryFn: RsiAdminApi.config })} />;
const openDetail = (data: () => RsiCandidateDetail, extra: Routes = {}) => mount(frame(<CandidateDetail id="12" />), routes({ [`GET ${BASE}/candidates/12`]: () => ok(data()), ...extra }));

test('비평하지 않은 후보는 승인할 수 없다고 알리고 비평을 돌리게 한다. 돌리면 결과가 증거 칸에 남고 단추가 없어진다', async () => {
  const waiting = detail({ manual: { ...MANUAL, critique: null, critique_reasons: [] }, gate: null, actions: { ...GATED_ACTIONS, critique: { allowed: true, blocked_by: null }, judge: { allowed: true, blocked_by: null }, approve: blocked('not_critiqued') } }, { origin: 'manual', status: 'draft', verdict: null });
  const refused = detail({ ...waiting, manual: { ...MANUAL, critique: 'rejected', critique_reasons: ['widens_scope'] }, actions: { ...waiting.actions, critique: blocked('already_critiqued'), approve: blocked('critique_rejected') } }, { origin: 'manual' });
  let now = waiting;
  let answer = () => fail(429, 'RSI_CRITIQUE_BUDGET', '서버의 문장');
  const bodies: unknown[] = [];
  const v = await openDetail(() => now, { [`POST ${BASE}/candidates/12/critique`]: ({ body }) => { bodies.push(body); return answer(); } });
  try {
    assert.ok(testId(v, 'rsi-manual-source')!.textContent!.includes(t.write.critiquePending));
    assert.ok(action(v, 'approve')!.disabled);
    const why = v.window.document.getElementById('rsi-blocked-approve')!;
    assert.deepEqual([why.textContent, why.classList.contains('text-warn')], [t.blocked.not_critiqued, true]);
    await v.click(action(v, 'critique')!);
    await confirmWith(v, '비평을 받는다');
    // 예산이 다했으면 창을 둔 채 까닭을 화면의 말로 보인다
    await v.until(() => v.window.document.body.textContent!.includes(t.refused.critique_budget), '예산');
    answer = () => { now = refused; return ok({ id: '12', status: 'draft', step: null, critique: 'rejected', critique_reasons: ['widens_scope'] }); };
    await v.click(dialog(v)!.querySelector('button[type="submit"]')!);
    await v.until(() => action(v, 'critique') === null, '다시 읽음');
    assert.deepEqual(bodies, [{ reason: '비평을 받는다' }, { reason: '비평을 받는다' }]);
    const source = testId(v, 'rsi-manual-source')!.textContent!;
    for (const text of [t.write.critiqueRejected, t.reasons.widens_scope]) assert.ok(source.includes(text), text);
    assert.equal(v.window.document.getElementById('rsi-blocked-approve')!.textContent, t.blocked.critique_rejected);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('비평할 모델이 없으면 단추를 끈 채 까닭을 적고, 비평을 마쳤거나 사이클이 낸 후보에는 단추가 없다', async () => {
  const without = await openDetail(() => detail({ manual: { ...MANUAL, critique: null, critique_reasons: [] }, actions: { ...GATED_ACTIONS, critique: blocked('no_critic_model'), approve: blocked('not_critiqued') } }, { origin: 'manual' }));
  try {
    assert.deepEqual([action(without, 'critique')!.disabled, without.window.document.getElementById('rsi-blocked-critique')!.textContent], [true, t.blocked.no_critic_model]);
  } finally { await without.cleanup(); }
  const cycle = await openDetail(() => detail());
  try { assert.ok(action(cycle, 'critique') === null); } finally { await cycle.cleanup(); }
});

test('쓴 관리자에게는 다른 관리자가 승인해야 한다고 알리고, 혼자 승인한 지침은 적용 기록에 드러난다', async () => {
  const own = await openDetail(() => detail({ manual: { ...MANUAL, critique: 'passed', critique_reasons: [] }, actions: { ...GATED_ACTIONS, approve: blocked('own_candidate') } }, { origin: 'manual' }));
  try {
    assert.ok(action(own, 'approve')!.disabled);
    assert.equal(own.window.document.getElementById('rsi-blocked-approve')!.textContent, t.blocked.own_candidate);
  } finally { await own.cleanup(); }
  // 쓴 관리자의 계정이 지워졌으면 아무도 승인할 수 없다 — 할 일(거부하고 다시 쓰기)이 있어 눈에 띄게 적는다
  const gone = await openDetail(() => detail({ manual: { ...MANUAL, by: null, critique: 'passed', critique_reasons: [] }, actions: { ...GATED_ACTIONS, approve: blocked('writer_deleted') } }, { origin: 'manual' }));
  try {
    assert.ok(action(gone, 'approve')!.disabled);
    const why = gone.window.document.getElementById('rsi-blocked-approve')!;
    assert.deepEqual([why.textContent, why.classList.contains('text-warn')], [t.blocked.writer_deleted, true]);
  } finally { await gone.cleanup(); }
  for (const [over, text] of [[{ self_approved: true }, t.detail.selfApproved], [{ self_approved: false }, null]] as const) {
    const v = await openDetail(() => promoted({ promotion: { ...promoted().promotion!, ...over } }));
    try { assert.equal(testId(v, 'rsi-one-admin')?.textContent ?? null, text); } finally { await v.cleanup(); }
  }
});

test('직접 쓴 것끼리 합친 글은 모델이 썼다고 적는다. 설정은 두 번째 승인자와 비평의 하루 예산을 보인다', async () => {
  const v = await openDetail(() => detail({ manual: { by: null, at: MANUAL.at, merged: true, critique: 'passed', critique_reasons: [] } }, { origin: 'merged_manual' }));
  try {
    const source = testId(v, 'rsi-manual-source')!.textContent!;
    for (const text of [t.write.mergedNoEvidence, t.write.mergedBy]) assert.ok(source.includes(text), text);
    assert.ok(!source.includes(t.write.deletedAccount));
    assert.ok(v.window.document.body.textContent!.includes(t.write.badgeMerged));
  } finally { await v.cleanup(); }
  const settings = await mount(frame(<Settings />), routes({ [`GET ${BASE}/config`]: () => ok(config({ manual_second_approver: false })) }));
  await settings.until(() => settings.window.document.querySelector('tr') !== null, '설정 표');
  try {
    const row = (key: string) => [...settings.window.document.querySelectorAll('tr')].find((r) => r.textContent!.includes(key))!.textContent!;
    assert.ok(row('RSI_MANUAL_SECOND_APPROVER').includes(t.off));
    assert.match(row('RSI_MANUAL_CRITIQUE_DAILY_TOKENS'), /60,000/);
  } finally { await settings.cleanup(); }
});
