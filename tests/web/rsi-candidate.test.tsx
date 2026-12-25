/**
 * RSI 후보 상세(승인 화면) — 결정에 필요한 것이 한 화면에 있고, 단추는 서버의 `actions` 만 따르며, 사유 없이는 아무것도 보내지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { blocked, BASE, confirmWith, detail, dialog, frame, GATED_ACTIONS, gate, newClient, observed, promoted, routes, testId } from './rsi-fixtures';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import { connectToastHost } from '../../apps/web/lib/toast';
import type { RsiCandidateDetail } from '../../apps/web/lib/rsi-admin';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const PATH = `${BASE}/candidates/12`;

const open = (data: RsiCandidateDetail | (() => Response), over: Routes = {}, options = {}) =>
  mount(frame(<CandidateDetail id="12" />), routes({ [`GET ${PATH}`]: typeof data === 'function' ? data : () => ok(data), ...over }), options);
const action = (v: View, name: string) => v.window.document.querySelector<HTMLButtonElement>(`button[data-action="${name}"]`);
const posts = (v: View) => v.calls.filter((c) => c.method === 'POST').map((c) => ({ path: c.path, body: c.body }));
const reads = (v: View) => v.calls.filter((c) => c.method === 'GET' && c.path === PATH).length;

test('승인 화면: 증거·루브릭·더해지는 글·평가·게이트 여섯 조건·범위·만료일이 한 화면에 있다', async () => {
  const v = await open(detail());
  try {
    const doc = v.window.document;
    const text = v.text();
    for (const part of ['고칠 파일을 먼저 읽는다', '있는 파일을 고칠 때', '새 파일을 만들 때는 아니다', '빈 폴더에서 시작', '사용자가 덮어쓰라고 함']) assert.ok(text.includes(part), `루브릭: ${part}`);
    assert.ok(text.includes('사용자 3명에게서 나온 신호 14건') && text.includes('tool=edit_file error_kind=not_found'), '증거 요약');
    assert.ok(text.includes(t.signals.tool_error) && text.includes(t.scopeTypes.task_type) && text.includes('sandbox:interactive'));
    assert.match(text, /2027/, '만료일');
    // 더해지는 글 — 줄마다 +, 프롬프트에 들어가는 글은 그대로
    assert.equal(doc.querySelectorAll('[data-diff="added"] > div').length, 2);
    assert.ok(doc.querySelector('[data-diff="removed"]') === null);
    assert.equal(testId(v, 'rsi-prompt-block')!.textContent, detail().diff.prompt_block);
    // 평가 — 95% 구간, 토큰·지연·안전 변화, 고친·깨진 케이스(깨진 것은 펼쳐 둔다)
    for (const part of ['+9%p', '+2%p ~ +16%p', '+4%', '-2%', '기준 1 → 후보 0 (안전 5건)', '43 / 44', '6 / 1 / 36']) assert.ok(text.includes(part), `평가: ${part}`);
    assert.equal(doc.querySelector<HTMLDetailsElement>('[data-cases="broken"]')!.open, true);
    assert.match(doc.querySelector('[data-cases="broken"]')!.textContent!, /agent-task\/case-b/);
    assert.match(doc.querySelector('[data-cases="fixed"]')!.textContent!, /agent-task\/case-a/);
    assert.deepEqual([...doc.querySelectorAll('[data-condition]')].map((c) => [c.getAttribute('data-condition'), c.getAttribute('data-result')]),
      ['sealed', 'anchor', 'safety', 'cost', 'form', 'preregistration'].map((id) => [id, 'pass']));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('승인: 사유가 없으면 막히고, 적으면 보내고 상세를 다시 읽는다', async () => {
  let approved = false;
  const v = await open(() => ok(approved ? promoted() : detail()), { [`POST ${PATH}/approve`]: () => { approved = true; return ok({ id: '12', status: 'approved', step: 'approved' }); } });
  try {
    assert.equal(action(v, 'approve')!.disabled, false);
    assert.ok(action(v, 'judge') === null, '판정이 끝났으면 판정 단추를 두지 않는다');
    await v.click(action(v, 'approve')!);
    assert.ok(dialog(v)!.textContent!.includes(t.actions.approveConfirm), '아직 아무에게도 적용되지 않는다고 알린다');
    const submit = dialog(v)!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    assert.equal(submit.disabled, true);
    await v.click(submit);
    assert.deepEqual(posts(v), []);
    const before = reads(v);
    await confirmWith(v, '근거가 충분함');
    await v.until(() => action(v, 'advance') !== null, '승인 뒤 단추');
    assert.deepEqual(posts(v), [{ path: `${PATH}/approve`, body: { reason: '근거가 충분함', review_hash: detail().candidate.review_hash } }]);
    assert.ok(reads(v) > before, '상세를 다시 읽는다');
    assert.ok(action(v, 'approve') === null);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('게이트를 통과하지 못한 후보: 승인이 꺼져 있고 까닭과 실패한 조건이 보인다. 거부는 된다', async () => {
  const v = await open(detail({
    gate: gate({ verdict: 'reject' }, { sealed: ['interval_below_margin'], anchor: ['anchor_regressed'], preregistration: ['mismatch:model_id', 'brand_new_code'] }),
    actions: { ...GATED_ACTIONS, approve: { allowed: false, blocked_by: 'gate_not_passed' } },
  }));
  try {
    assert.equal(action(v, 'approve')!.disabled, true);
    assert.equal(v.window.document.getElementById(action(v, 'approve')!.getAttribute('aria-describedby')!)!.textContent, t.blocked.gate_not_passed);
    await v.click(action(v, 'approve')!);
    assert.ok(dialog(v) === null);
    assert.equal(action(v, 'reject')!.disabled, false);
    const failed = v.window.document.querySelector('[data-condition="preregistration"]')!;
    assert.equal(failed.getAttribute('data-result'), 'fail');
    assert.match(failed.textContent!, /등록본과 다름: model_id.*brand_new_code/, '모르는 코드는 그대로');
    assert.ok(v.text().includes(t.reasons.interval_below_margin) && v.text().includes('나빠졌다는 증거'));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('누출 확인: 증거와 더해지는 글이 나란히 있고, 승인 확인 창이 그 글을 다시 보이며 남의 정보가 없는지 묻는다', async () => {
  const v = await open(detail());
  try {
    const side = testId(v, 'rsi-side-by-side')!;
    assert.equal(side.children.length, 2);
    assert.ok(side.children[0].textContent!.includes('tool=edit_file') && side.children[1].querySelector('[data-diff="added"]'));
    assert.ok(testId(v, 'rsi-narrow-evidence') === null, '여러 조직에서 나온 근거');
    await v.click(action(v, 'approve')!);
    const check = testId(v, 'rsi-leak-check')!;
    assert.ok(dialog(v)!.contains(check) && check.textContent!.includes(t.leak.check) && check.textContent!.includes(detail().diff.added));
    await v.click(v.button(t.dialog.cancel));
    await v.click(action(v, 'reject')!);
    assert.ok(testId(v, 'rsi-leak-check') === null, '거부할 때는 묻지 않는다');
  } finally { await v.cleanup(); }
});

test('승인은 본 내용에 묶인다 — 창을 연 뒤 상세가 바뀌어도 창에 보인 글과 그때의 지문을 보내고, 어긋나면(409) 새 내용을 보인다', async () => {
  const client = newClient();
  const changed = detail({ diff: { ...detail().diff, added: '바뀐 지침' } });
  let current = detail();
  const v = await mount(frame(<CandidateDetail id="12" />, { client }), routes({
    [`GET ${PATH}`]: () => ok(current), [`POST ${PATH}/approve`]: () => fail(409, 'CONFLICT', '보신 내용이 바뀌었습니다'),
  }));
  try {
    await v.click(action(v, 'approve')!);
    current = { ...changed, candidate: { ...changed.candidate, review_hash: 'b'.repeat(64) } };
    await act(async () => { await client.refetchQueries(); });
    await v.until(() => testId(v, 'rsi-side-by-side')!.textContent!.includes('바뀐 지침'), '뒤에서 다시 읽음');
    assert.ok(testId(v, 'rsi-leak-check')!.textContent!.includes(detail().diff.added) && !testId(v, 'rsi-leak-check')!.textContent!.includes('바뀐 지침'));
    await confirmWith(v, '근거가 충분함');
    await v.until(() => testId(v, 'rsi-actions')!.querySelector('[role="alert"]') !== null, '까닭');
    assert.deepEqual(posts(v), [{ path: `${PATH}/approve`, body: { reason: '근거가 충분함', review_hash: 'a'.repeat(64) } }]);
    assert.ok(dialog(v) === null);
  } finally { await v.cleanup(); }
});

test('한 사람이나 한 조직에서만 나온 근거는 상세와 승인 확인 창에서 눈에 띄게 알린다', async () => {
  for (const [over, message] of [[{ one_organization: true }, t.detail.oneOrganization], [{ users: 1 }, t.detail.oneUser]] as const) {
    const v = await open(detail({ evidence: { ...detail().evidence!, ...over } }));
    try {
      assert.equal(testId(v, 'rsi-narrow-evidence')!.textContent, message);
      await v.click(action(v, 'approve')!);
      assert.equal(dialog(v)!.querySelector('[data-testid="rsi-narrow-evidence"]')!.textContent, message);
    } finally { await v.cleanup(); }
  }
});

test('평가 명령에 넘길 파일을 받은 그대로 복사한다', async () => {
  const v = await open(detail());
  const copied: string[] = [];
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
  try {
    await v.click(v.button(t.evaluation.copyInput));
    assert.deepEqual(copied.map((text) => JSON.parse(text)), [detail().evaluation_input]);
  } finally { await v.cleanup(); }
  const without = await open(detail({ evaluation_input: null }));
  try { assert.ok(!without.text().includes(t.evaluation.copyInput)); } finally { await without.cleanup(); }
});

test('판정 전 후보와 `actions` 가 없는 응답: 승인할 수 없다', async () => {
  const v = await open(detail({ gate: null, evaluations: [], actions: { ...GATED_ACTIONS, judge: { allowed: true, blocked_by: null }, approve: { allowed: false, blocked_by: 'not_judged' } } }, { status: 'draft', verdict: null }),
    { [`POST ${PATH}/judge`]: () => ok({ id: '12', status: 'gated', step: null, verdict: 'pass' }) });
  try {
    assert.equal(action(v, 'approve')!.disabled, true);
    assert.ok(v.text().includes(t.blocked.not_judged) && v.text().includes(t.detail.notJudged) && v.text().includes(t.evaluation.empty));
    assert.equal(v.window.document.querySelectorAll('[data-condition][data-result="none"]').length, 6);
    await v.click(action(v, 'judge')!);
    await confirmWith(v, '평가가 끝남');
    assert.deepEqual(posts(v), [{ path: `${PATH}/judge`, body: { reason: '평가가 끝남' } }]);
  } finally { await v.cleanup(); }

  const bare = await open(detail({ actions: undefined }));
  try {
    for (const name of ['approve', 'reject', 'judge']) assert.equal(action(bare, name)!.disabled, true, name);
  } finally { await bare.cleanup(); }
});

test('사람이 볼 것이 있는 후보(review): 교환비를 보이고 승인 확인에서 그 조건을 모두 다시 알린다', async () => {
  const review = { cost: ['tokens_over_limit', 'latency_over_limit'] } as Record<string, string[]>;
  const conditions = gate().conditions.map((c) => (review[c.id] ? { ...c, result: 'review' as const, reasons: review[c.id] } : c));
  const v = await open(detail({ gate: gate({ verdict: 'review', conditions, exchange: { success_gain_pp: 9, pp_per_token_percent: 0.7, pp_per_latency_percent: null } }) }));
  try {
    assert.match(v.text(), /성공률 \+9%p · 토큰 1%에 0\.7%p/);
    assert.ok(!v.text().includes('지연 1%에'), '늘지 않은 쪽은 뺀다');
    await v.click(action(v, 'approve')!);
    for (const part of [t.actions.approveReview, `${t.conditions.cost}: ${t.reasons.tokens_over_limit}`, `${t.conditions.cost}: ${t.reasons.latency_over_limit}`]) assert.ok(dialog(v)!.textContent!.includes(part), part);
  } finally { await v.cleanup(); }
});

test('비용을 충분히 재지 못해 보류된 판정: 까닭을 적고, 재지 못한 토큰·지연을 0% 로 보이지 않는다', async () => {
  const conditions = gate().conditions.map((c) => (c.id === 'cost' ? { ...c, result: 'hold' as const, reasons: ['cost_not_measured'] } : c));
  const v = await open(detail({ gate: gate({ verdict: 'hold', conditions, numbers: { ...gate().numbers!, tokens_delta: null, latency_delta: null } }) }));
  try {
    const cost = v.window.document.querySelector('[data-condition="cost"]')!;
    assert.equal(cost.getAttribute('data-result'), 'hold');
    assert.ok(cost.textContent!.includes(t.reasons.cost_not_measured), cost.textContent!);
    // 판정 기록의 수치 — 조건 목록 바로 뒤의 표
    const facts = [...cost.closest('ol')!.nextElementSibling!.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
    assert.deepEqual(facts.slice(-2), [[t.evaluation.tokens, '—'], [t.evaluation.latency, '—']]);
  } finally { await v.cleanup(); }
});

test('승인한 뒤: 넓히기·되돌리기는 화면에 보인 단계를 보내고, 강등은 되돌릴 수 없다고 알린다', async () => {
  const v = await open(promoted({ promotion: { ...promoted().promotion!, observed: observed() } }), {
    [`POST ${PATH}/advance`]: () => ok({}), [`POST ${PATH}/rollback`]: () => ok({}), [`POST ${PATH}/demote`]: () => ok({}),
  });
  try {
    assert.equal(action(v, 'advance')!.textContent, `넓히기 → ${t.steps.canary_opt_in}`);
    assert.ok(v.text().includes('관리자부터'), '단계 기록의 사유');
    assert.ok(v.text().includes('83%') && v.text().includes('기준 86% · -3%p'), '기준선 대비');
    for (const [name, reason] of [['advance', '지표가 좋음'], ['rollback', '조금 더 봄'], ['demote', '효과 없음']]) {
      await v.click(action(v, name)!);
      if (name === 'demote') assert.ok(dialog(v)!.textContent!.includes(t.actions.demoteConfirm));
      await confirmWith(v, reason);
      await v.until(() => dialog(v) === null, `${name} 닫힘`);
    }
    assert.deepEqual(posts(v), [
      { path: `${PATH}/advance`, body: { reason: '지표가 좋음', to: 'canary:opt_in' } },
      { path: `${PATH}/rollback`, body: { reason: '조금 더 봄', to: 'approved' } },
      { path: `${PATH}/demote`, body: { reason: '효과 없음' } },
    ]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('자동으로 강등된 뒤: 그때의 수치와 어긴 기준이 남고, 앞으로 강등될 것처럼 적지 않는다', async () => {
  const base = promoted();
  const v = await open({
    ...base, candidate: { ...base.candidate, status: 'demoted', step: 'demoted' },
    promotion: { ...base.promotion!, step: 'demoted', observed: observed({ state: 'breached', violations: ['success_drop'] }), history: [...base.promotion!.history, { step: 'demoted', by: 'system:canary', at: base.promotion!.approved_at, reason: '기준을 어김' }] },
    rejection: { stage: 'canary', reasons: ['success_drop'], note: null, created_at: base.promotion!.approved_at },
  });
  try {
    const row = v.window.document.querySelector('[data-observed]')!.textContent!;
    for (const part of ['83%', '기준 86% · -3%p', t.reasons.success_drop, '자동 강등']) assert.ok(row.includes(part), `${part} — ${row}`);
    assert.ok(!row.includes('곧'), row);
    assert.ok(v.text().includes(t.rejectionStages.canary) && v.text().includes(t.actorSystem), '카나리 감시가 자동으로 내렸다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('모두에게 넓힐 때는 참여하지 않은 사용자에게도 적용된다고 알린다', async () => {
  const base = promoted();
  const v = await open({ ...base, actions: { ...base.actions, advance: { allowed: true, blocked_by: null, to: 'canary:all' } } });
  try {
    await v.click(action(v, 'advance')!);
    assert.ok(dialog(v)!.textContent!.includes(t.actions.advanceEveryone));
  } finally { await v.cleanup(); }
});

test('그사이 상태가 바뀌었으면(409): 대화상자를 닫고 서버의 까닭을 보이고 상세를 다시 읽는다', async () => {
  const v = await open(promoted(), { [`POST ${PATH}/advance`]: () => fail(409, 'CONFLICT', '이미 다른 단계로 바뀌었습니다') });
  try {
    await v.click(action(v, 'advance')!);
    const before = reads(v);
    await confirmWith(v, '넓힘');
    await v.until(() => testId(v, 'rsi-actions')!.querySelector('[role="alert"]') !== null, '까닭');
    assert.match(testId(v, 'rsi-actions')!.querySelector('[role="alert"]')!.textContent!, /이미 다른 단계로 바뀌었습니다/);
    assert.ok(dialog(v) === null);
    assert.ok(reads(v) > before);
  } finally { await v.cleanup(); }
});

test('창을 연 사이 다른 관리자가 승인했으면: 말없이 닫지 않고 상태가 바뀌었다고 알린다 — 다시 정하면 사라진다', async () => {
  const client = newClient();
  let shown = detail();
  const v = await mount(frame(<CandidateDetail id="12" />, { client }), routes({ [`GET ${PATH}`]: () => ok(shown) }));
  const alert = () => testId(v, 'rsi-actions')!.querySelector('[role="alert"]');
  try {
    await v.click(action(v, 'approve')!);
    shown = promoted();
    await act(async () => { await client.invalidateQueries(); });
    await v.until(() => action(v, 'advance') !== null, '승인된 상태');
    assert.ok(dialog(v) === null);
    assert.equal(alert()?.textContent, t.actions.changed);
    assert.deepEqual(posts(v), []);
    await v.click(action(v, 'advance')!);
    assert.ok(alert() === null);
    assert.ok(dialog(v), '새 상태에서 연 창은 그대로 열린다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('내 승인의 답보다 새 상태가 먼저 읽혀도: 성공하면 상태가 바뀌었다는 안내를 남기지 않는다', async () => {
  const client = newClient();
  let shown = detail();
  let answer = (_: Response) => {};
  const v = await mount(frame(<CandidateDetail id="12" />, { client }), routes({ [`GET ${PATH}`]: () => ok(shown), [`POST ${PATH}/approve`]: () => new Promise<Response>((resolve) => { answer = resolve; }) }));
  try {
    await v.click(action(v, 'approve')!);
    await confirmWith(v, '근거가 충분함');
    shown = promoted();
    await act(async () => { await client.invalidateQueries(); });
    await v.until(() => action(v, 'advance') !== null, '승인된 상태');
    await act(async () => { answer(ok({})); });
    await v.settle(20);
    assert.ok(testId(v, 'rsi-actions')!.querySelector('[role="alert"]') === null);
    assert.equal(posts(v).length, 1);
  } finally { await v.cleanup(); }
});

test('답이 오기 전에 상태가 넘어가도 답이 올 때까지 다음 결정을 묻지 않는다', async () => {
  const client = newClient();
  let shown = detail();
  let answer = (_: Response) => {};
  const v = await mount(frame(<CandidateDetail id="12" />, { client }), routes({ [`GET ${PATH}`]: () => ok(shown), [`POST ${PATH}/approve`]: () => new Promise<Response>((resolve) => { answer = resolve; }) }));
  try {
    await v.click(action(v, 'approve')!);
    await confirmWith(v, '근거가 충분함');
    shown = promoted();
    await act(async () => { await client.invalidateQueries(); });
    await v.until(() => action(v, 'advance') !== null, '승인된 상태');
    assert.equal(action(v, 'advance')!.getAttribute('aria-disabled'), 'true');
    await v.click(action(v, 'advance')!);
    assert.ok(dialog(v) === null);
    await act(async () => { answer(ok({})); });
    await v.until(() => action(v, 'advance')!.getAttribute('aria-disabled') === null, '풀림');
    await v.click(action(v, 'advance')!);
    assert.ok(dialog(v) !== null);
  } finally { await v.cleanup(); }
});

test('그 밖의 실패(500): 성공했다고 하지 않고, 대화상자와 적은 사유를 남긴 채 까닭을 보인다', async () => {
  let failing = true;
  const toasts: unknown[] = [];
  const release = connectToastHost((toast) => { toasts.push([toast.tone, toast.message]); });
  const v = await open(detail(), { [`POST ${PATH}/approve`]: () => (failing ? fail(500, 'INTERNAL', '저장하지 못했습니다') : ok({})) });
  try {
    await v.click(action(v, 'approve')!);
    await confirmWith(v, '근거가 충분함');
    await v.until(() => dialog(v)?.querySelector('[role="alert"]') != null, '까닭');
    assert.deepEqual(toasts, []);
    assert.equal(dialog(v)!.querySelector('textarea')!.value, '근거가 충분함');
    failing = false;
    await v.click(dialog(v)!.querySelector('button[type="submit"]')!);
    await v.until(() => dialog(v) === null, '닫힘');
    assert.deepEqual(toasts, [['success', t.actions.approveDone]]);
  } finally { release(); await v.cleanup(); }
});

test('답을 기다리는 동안에는 단추로도 Enter 로도 다시 보내지 않는다', async () => {
  let answer = (_: Response) => {};
  const v = await open(detail(), { [`POST ${PATH}/approve`]: () => new Promise<Response>((resolve) => { answer = resolve; }) });
  try {
    await v.click(action(v, 'approve')!);
    await confirmWith(v, '근거가 충분함');
    const submit = dialog(v)!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    assert.equal(submit.getAttribute('aria-disabled'), 'true');
    await v.click(submit);
    await act(async () => { dialog(v)!.querySelector('form')!.dispatchEvent(new v.window.Event('submit', { bubbles: true, cancelable: true })); });
    await v.settle();
    assert.equal(posts(v).length, 1);
    await act(async () => { answer(ok({})); });
    await v.until(() => dialog(v) === null, '닫힘');
    assert.equal(posts(v).length, 1);
  } finally { await v.cleanup(); }
});

test('사유 창: 이름 다음에 확인할 글을 읽고, 보내는 동안에도 초점이 창 안에 남아 Esc 로 닫히지 않는다. 실패한 뒤 이어서 고칠 수 있다', async () => {
  let answer = (_: Response) => {};
  const v = await open(detail(), { [`POST ${PATH}/approve`]: () => new Promise<Response>((resolve) => { answer = resolve; }) });
  const { document } = v.window;
  try {
    await v.click(action(v, 'approve')!);
    const about = (el: Element) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
    const reason = dialog(v)!.querySelector('textarea')!;
    assert.ok(about(dialog(v)!).includes(t.actions.approveConfirm));
    assert.equal(about(reason), t.dialog.reasonHint);
    await v.type(reason, '근거가 충분함');
    const submit = dialog(v)!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    submit.focus();
    await v.click(submit);
    assert.ok(document.activeElement === submit && dialog(v)!.querySelector(':disabled') === null);
    assert.equal(reason.readOnly, true);
    await v.press(submit, 'Escape');
    assert.ok(dialog(v) !== null, '보내는 동안에는 닫히지 않는다');
    await act(async () => { answer(fail(500, 'INTERNAL', '저장하지 못했습니다')); });
    await v.until(() => dialog(v)?.querySelector('[role="alert"]') != null, '까닭');
    assert.ok(document.activeElement === submit && !reason.readOnly);
    await v.press(submit, 'Escape');
    assert.ok(dialog(v) === null);
  } finally { await v.cleanup(); }
});

test('초점: 상세가 열리거나 결정으로 단추가 사라지면 제목이 받고, 다른 곳에 있는 초점은 옮기지 않는다', async () => {
  let approved = false;
  const v = await open(() => ok(approved ? promoted() : detail()), { [`POST ${PATH}/approve`]: () => { approved = true; return ok({}); } });
  const { document } = v.window;
  const heading = () => [...document.querySelectorAll('h2')].find((h) => h.textContent === detail().candidate.hypothesis);
  try {
    assert.ok(heading() && document.activeElement === heading(), '열리면 제목');
    action(v, 'approve')!.focus();
    await v.click(action(v, 'approve')!);
    await confirmWith(v, '근거가 충분함');
    await v.until(() => action(v, 'advance') !== null, '승인 뒤 단추');
    assert.ok(document.activeElement === heading(), '승인 단추가 사라진 뒤');
  } finally { await v.cleanup(); }
  const w = await open(detail(), {}, { beforeRender: ({ document: d }: { document: Document }) => { d.body.append(Object.assign(d.createElement('button'), { id: 'outside' })); d.getElementById('outside')!.focus(); } });
  try { assert.equal(w.window.document.activeElement!.id, 'outside'); } finally { await w.cleanup(); }
});

test('뒤에서 상태가 바뀌면: 초점 없이 읽던 화면은 그대로 두고, 초점이 있던 단추가 사라졌을 때만 제목으로 옮긴다', async () => {
  let approved = false;
  const client = newClient();
  const v = await mount(frame(<CandidateDetail id="12" />, { client }), routes({ [`GET ${PATH}`]: () => ok(approved ? promoted() : detail()) }));
  const { document } = v.window;
  const reread = async (to: boolean) => {
    approved = to;
    await act(async () => { await client.invalidateQueries(); });
    await v.until(() => (action(v, 'advance') !== null) === to, '다시 읽음');
  };
  const heading = () => [...document.querySelectorAll('h2')].find((h) => h.textContent === detail().candidate.hypothesis);
  try {
    await act(async () => { heading()!.blur(); });
    await reread(true);
    assert.ok(document.activeElement === document.body, '초점이 없던 화면');
    await reread(false);
    await act(async () => { action(v, 'approve')!.focus(); });
    await reread(true);
    assert.ok(document.activeElement === heading(), '초점이 있던 단추가 사라짐');
  } finally { await v.cleanup(); }
});

test('막혀서 상태가 그대로인 채 누른 단추만 꺼지거나 사라져도 초점은 제목이 받는다. 꺼지지 않았으면 단추에 남는다', async () => {
  const states = { stays: promoted().actions!.advance, off: blocked('stage_running'), gone: null };
  for (const [name, after] of Object.entries(states)) {
    let now = promoted();
    const v = await open(() => ok(now), { [`POST ${PATH}/advance`]: () => {
      now = after ? promoted({ actions: { ...promoted().actions!, advance: after } }) : { ...promoted(), promotion: null };
      return fail(409, 'CONFLICT', '이미 다른 단계로 바뀌었습니다');
    } });
    const { document } = v.window;
    try {
      action(v, 'advance')!.focus();
      await v.click(action(v, 'advance')!);
      await confirmWith(v, '넓힘');
      await v.until(() => testId(v, 'rsi-actions')!.querySelector('[role="alert"]') !== null, '까닭');
      const heading = [...document.querySelectorAll('h2')].find((h) => h.textContent === detail().candidate.hypothesis);
      await v.until(() => document.activeElement === (name === 'stays' ? action(v, 'advance') : heading), name);
      assert.equal(action(v, 'advance')?.disabled, { stays: false, off: true, gone: undefined }[name]);
    } finally { await v.cleanup(); }
  }
});

test('물린 후보: 거부한 단계·사유와 관리자가 적은 글을 보인다', async () => {
  const v = await open(detail({
    rejection: { stage: 'admin', reasons: ['rejected', 'sealed:no_gain'], note: '<b>근거 부족</b>', created_at: '2026-12-25T01:00:00.000Z' },
    actions: { ...GATED_ACTIONS, approve: { allowed: false, blocked_by: 'already_decided' }, reject: { allowed: false, blocked_by: 'already_decided' } },
  }, { status: 'rejected' }));
  try {
    assert.ok(v.text().includes(t.rejectionStages.admin) && v.text().includes(`${t.conditions.sealed}: ${t.reasons.no_gain}`));
    assert.ok(v.text().includes('<b>근거 부족</b>'), '글자 그대로');
    assert.equal(testId(v, 'rsi-actions')!.textContent, `${t.actions.title}${t.blocked.already_decided}`, '누를 수 없는 단추마다 되풀이하지 않고 한 번만');
  } finally { await v.cleanup(); }
});

test('강등된 후보: 더 할 일이 없다고 한 번만 적는다 — 까닭이 하나라도 다르면 단추와 까닭을 그대로 둔다', async () => {
  const decided = { allowed: false, blocked_by: 'already_decided' };
  const done = { ...GATED_ACTIONS, resume: decided, advance: decided, rollback: decided, demote: decided };
  for (const [actions, buttons] of [[done, 0], [{ ...done, rollback: { allowed: false, blocked_by: 'narrowest' } }, 3]] as const) {
    const v = await open(promoted({ actions }));
    try { assert.equal(testId(v, 'rsi-actions')!.querySelectorAll('button').length, buttons); } finally { await v.cleanup(); }
  }
});

test('숨은 글자: 상세의 루브릭 네 항목·증거·이유의 필드 이름에서도 드러낸다', async () => {
  const rubric = { ...detail().rubric!, behavior: 'a\u200B', context: 'b\u202E', boundary: 'c\u2060', counterexamples: ['d\u00AD', 'e\u3164'] };
  const v = await open(detail({
    rubric, evidence: { ...detail().evidence!, kinds: [{ signal_type: 'tool_error', outcome: 'failure', count: 1, detail: { tool: 'edit\u200Dfile' } }] },
    rejection: { stage: 'critic', reasons: ['schema:<b>\uFEFFx'], note: null, created_at: '2026-12-25T01:00:00.000Z' },
  }));
  const marks = (el: Element | null | undefined) => [...el!.querySelectorAll('[data-hidden-char]')].map((m) => m.textContent);
  try {
    const field = (name: string) => [...v.window.document.querySelectorAll('dt')].find((dt) => dt.textContent === name)?.nextElementSibling;
    assert.deepEqual([t.detail.behavior, t.detail.context, t.detail.boundary, t.detail.counterexamples].map((name) => marks(field(name))), [['U+200B'], ['U+202E'], ['U+2060'], ['U+00AD', 'U+3164']]);
    assert.deepEqual(marks(testId(v, 'rsi-evidence')), ['U+200D']);
    const reason = [...v.window.document.querySelectorAll('li')].find((li) => li.textContent!.includes('<b>'));
    assert.deepEqual(marks(reason), ['U+FEFF']);
  } finally { await v.cleanup(); }
});

test('신뢰할 수 없는 글: 지침·루브릭·증거의 HTML 과 주소를 글자로만 그린다', async () => {
  const evil = '<script>x</script><a href="https://evil.example">눌러</a> https://evil.example \u{E0041}';
  const v = await open(detail({
    rubric: { ...detail().rubric!, behavior: evil, counterexamples: [evil] },
    diff: { mode: 'replace', removed: evil, added: evil, prompt_block: null },
    evidence: { ...detail().evidence!, kinds: [{ signal_type: 'tool_error', outcome: 'failure', count: 1, detail: { tool: evil } }] },
  }, { hypothesis: evil }));
  try {
    const doc = v.window.document;
    assert.equal(doc.querySelectorAll('script, a[href*="evil"]').length, 0);
    assert.ok(doc.querySelectorAll('[data-hidden-char]').length >= 5, '태그 글자(U+E0041)를 드러낸다');
    assert.ok(doc.querySelector('[data-diff="removed"]') && v.text().includes(t.detail.diffReplace));
    assert.ok(testId(v, 'rsi-prompt-block') === null);
  } finally { await v.cleanup(); }
});

test('없는 후보는 찾을 수 없다고, 읽지 못하면 오류로 보인다', async () => {
  const v = await open(() => fail(404, 'NOT_FOUND', 'x'));
  try {
    await v.until(() => v.text().includes(t.detail.notFound), '없음');
    assert.ok(v.window.document.querySelector('[role="alert"]') === null);
    assert.equal(v.window.document.querySelector('a[href="/admin/rsi"]')!.textContent!.trim(), t.detail.back);
  } finally { await v.cleanup(); }
  const broken = await open(() => fail(500, 'INTERNAL', '읽지 못함'));
  try {
    await broken.until(() => broken.window.document.querySelector('[role="alert"]') !== null, '오류');
    assert.ok(action(broken, 'approve') === null);
  } finally { await broken.cleanup(); }
});

test('영어 문구로도 빠짐없이 그린다', async () => {
  for (const data of [detail(), promoted({ promotion: { ...promoted().promotion!, observed: observed({ baseline: null, state: 'collecting' }) } })]) {
    const v = await open(data, {}, { locale: 'en', messages: en });
    try {
      assert.ok(v.text().includes(en.adminRsi.detail.evidence) && v.text().includes(en.adminRsi.conditions.preregistration));
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});
