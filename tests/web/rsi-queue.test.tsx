/**
 * RSI 후보 큐와 kill-switch 카드 — 로딩·빈·오류·없는 서버, 거르기, 글자 그대로 그리기, 사유 없이는 전환하지 못함.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fail, mount, ok, type Routes } from './install-harness';
import { BASE, byLabel, candidate, choose, config, confirmWith, dialog, frame, killSwitch, queue, routes, testId } from './rsi-fixtures';
import { CandidateQueue } from '../../apps/web/components/admin/rsi/candidate-queue';
import { KillSwitchCard } from '../../apps/web/components/admin/rsi/kill-switch-card';
import { RsiAdminApi, rsiKeys, type RsiCandidateFilter } from '../../apps/web/lib/rsi-admin';
import { UntrustedText } from '../../apps/web/components/admin/rsi/rsi-ui';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;

function Queue() {
  const [filter, setFilter] = useState<RsiCandidateFilter>({});
  return <CandidateQueue filter={filter} onFilter={setFilter} />;
}
const mountQueue = (over: Routes = {}, options = {}) => mount(frame(<Queue />), routes(over), options);

function Kill() {
  const query = useQuery({ queryKey: rsiKeys.killSwitch, queryFn: RsiAdminApi.killSwitch });
  return <KillSwitchCard query={query} config={config({ injection_enabled: false })} />;
}
const mountKill = (over: Routes = {}, options = {}) => mount(frame(<Kill />), routes(over), options);

test('후보 큐: 서버가 준 순서대로 그리고 승인 대기 후보를 상세로 잇는다', async () => {
  const rows = [candidate('30', { verdict: 'review' }), candidate('31', { status: 'draft', verdict: null }), candidate('29', { status: 'canary', step: 'canary:opt_in' })];
  const v = await mountQueue({ [`GET ${BASE}/candidates`]: () => ok(queue(rows)) });
  try {
    const drawn = [...v.window.document.querySelectorAll('[data-candidate]')];
    assert.deepEqual(drawn.map((r) => r.getAttribute('data-candidate')), ['30', '31', '29']);
    assert.equal(drawn[0].querySelector('a')!.getAttribute('href'), '/admin/rsi?candidate=30');
    assert.match(drawn[0].textContent!, new RegExp(`${t.statuses.gated}.*${t.verdicts.review}`));
    assert.match(drawn[1].textContent!, new RegExp(t.queue.notJudged));
    assert.match(drawn[2].textContent!, new RegExp(t.steps.canary_opt_in));
    assert.match(drawn[0].textContent!, /sandbox:interactive/);
    // 승인 대기 줄은 바탕을 물들이지 않는다 — 그 위 상태 배지의 대비가 어두운 테마에서 4.5 아래로 떨어진다
    assert.deepEqual(drawn.map((r) => /shadow-\[inset/.test(r.className)), [true, false, false]);
    assert.ok(!/(^| )bg-/.test(drawn[0].className), drawn[0].className);
    // 상태 목록 — 승인 대기가 맨 앞이고 건수가 붙는다
    const options = [...byLabel<HTMLSelectElement>(v, 'select', t.queue.status).options].map((o) => o.textContent);
    assert.deepEqual(options.slice(0, 2), [t.queue.allStatuses, `${t.statuses.gated} (1)`]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('후보 큐: 상태·표면·범위로 거르면 그 조건으로 다시 묻고, 없으면 조건에 맞는 것이 없다고 한다', async () => {
  const v = await mountQueue({ [`GET ${BASE}/candidates`]: (call) => ok(queue(call.path.includes('?') ? [] : [candidate('12')])) });
  try {
    await choose(v, byLabel(v, 'select', t.queue.status), 'gated');
    await v.until(() => v.text().includes(t.queue.emptyFiltered), '거른 빈 상태');
    // 이름표가 있는 것은 모두 고를 수 있다
    for (const [name, labels] of [[t.queue.status, t.statuses], [t.queue.surface, t.surfaces], [t.queue.scope, t.scopeTypes]] as const) {
      const values = [...byLabel<HTMLSelectElement>(v, 'select', name).options].map((o) => o.value).filter(Boolean);
      assert.deepEqual(values.sort(), Object.keys(labels).sort(), name);
    }
    await choose(v, byLabel(v, 'select', t.queue.surface), 'code_agent');
    await choose(v, byLabel(v, 'select', t.queue.scope), 'task_type');
    await v.type(byLabel<HTMLInputElement>(v, 'input', t.queue.scopeId), 'sandbox:interactive');
    byLabel<HTMLInputElement>(v, 'input', t.queue.scopeId).form!.requestSubmit();
    await v.until(() => new URL(v.calls.at(-1)!.path, 'http://localhost').searchParams.get('scope') === 'task_type:sandbox:interactive', '범위 id 까지 보냄');
    const last = new URL(v.calls.at(-1)!.path, 'http://localhost').searchParams;
    assert.deepEqual([last.get('status'), last.get('surface')], ['gated', 'code_agent']);
  } finally { await v.cleanup(); }
});

test('후보 큐: 로딩 → 빈 상태', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const v = await mountQueue({ [`GET ${BASE}/candidates`]: async () => { await gate; return ok(queue([])); } });
  try {
    assert.match(v.window.document.querySelector('section [role="status"]')!.textContent!, new RegExp(t.state.loading));
    release();
    await v.until(() => v.text().includes(t.queue.empty), '빈 상태');
    assert.ok(v.window.document.querySelector('[role="alert"]') === null);
  } finally { await v.cleanup(); }
});

test('후보 큐: 오류는 이유와 다시 시도를 보이고, 경로가 없는 서버(404)는 오류가 아니라 빈 상태다', async () => {
  let broken = true;
  const v = await mountQueue({ [`GET ${BASE}/candidates`]: () => (broken ? fail(500, 'INTERNAL', '디비에 닿지 못함') : ok(queue([candidate('12')]))) });
  try {
    await v.until(() => v.window.document.querySelector('[role="alert"]') !== null, '오류');
    assert.match(v.window.document.querySelector('[role="alert"]')!.textContent!, /디비에 닿지 못함/);
    broken = false;
    await v.click(v.button(t.state.retry));
    await v.until(() => v.window.document.querySelector('[data-candidate="12"]') !== null, '다시 읽음');
    assert.ok(v.window.document.querySelector('[role="alert"]') === null);
  } finally { await v.cleanup(); }

  const old = await mountQueue({ [`GET ${BASE}/candidates`]: () => fail(404, 'NOT_FOUND', 'x') });
  try {
    await old.until(() => old.text().includes(t.state.unavailable), '없는 서버');
    assert.ok(old.window.document.querySelector('[role="alert"]') === null);
  } finally { await old.cleanup(); }
});

test('신뢰할 수 없는 글: HTML·마크다운·주소를 글자로만 그리고 보이지 않는 글자를 드러낸다', async () => {
  const evil = '<img src=x onerror=alert(1)> [링크](https://evil.example) https://evil.example \u202Egnp.exe\u200B끝';
  const v = await mountQueue({ [`GET ${BASE}/candidates`]: () => ok(queue([candidate('12', { hypothesis: evil, scope: { type: 'agent', id: '<b>x</b>' } })])) });
  try {
    const row = v.window.document.querySelector('[data-candidate="12"]')!;
    assert.equal(row.querySelectorAll('img, b, script').length, 0);
    assert.deepEqual([...row.querySelectorAll('a')].map((a) => a.getAttribute('href')), ['/admin/rsi?candidate=12'], '글 안의 주소는 링크가 아니다');
    assert.ok(row.textContent!.includes('<img src=x onerror=alert(1)>') && row.textContent!.includes('<b>x</b>'));
    assert.deepEqual([...row.querySelectorAll('[data-hidden-char]')].map((m) => m.textContent), ['U+202E', 'U+200B']);
  } finally { await v.cleanup(); }
});

test('숨은 글자: 이형 선택자·채움 글자·특수 공백·줄 구분자는 드러내고, 보통 공백·줄바꿈·탭과 보이는 글자는 그대로 둔다', async () => {
  const hidden = ['\u00A0', '\u00AD', '\u034F', '\u115F', '\u2000', '\u2003', '\u200A', '\u200D', '\u2028', '\u2029', '\u202F', '\u205F', '\u2060', '\u2066', '\u2800', '\u3000', '\u3164', '\uFE00', '\uFE0F', '\uFEFF', '\u{E0041}', '\u{E0101}'];
  const plain = '보통 글 a b\n둘째 줄\t탭 é か 中 🙂 — “따옴표”';
  const v = await mount(frame(<><p id="hidden"><UntrustedText text={hidden.join('가')} /></p><p id="plain"><UntrustedText text={plain} /></p></>), {});
  try {
    const marks = (id: string) => [...v.window.document.querySelectorAll(`#${id} [data-hidden-char]`)].map((m) => m.textContent);
    assert.deepEqual(marks('hidden'), hidden.map((ch) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`));
    assert.deepEqual(marks('plain'), []);
    assert.equal(v.window.document.querySelector('#plain')!.textContent, plain);
  } finally { await v.cleanup(); }
});

test('숨은 글자: 보통 이모지에 딸린 U+FE0F 는 드러내지 않고, 다른 자리의 것은 드러낸다', async () => {
  // ❤️ ⚠️ ✅ 1️⃣ #️⃣ — 글자판이 붙이는 그대로
  const emoji = '\u2764\uFE0F \u26A0\uFE0F 주의 \u2705 1\uFE0F\u20E3 #\uFE0F\u20E3';
  // 글자 뒤 · 맨 앞 · 거듭 붙은 둘째 · 글쇠 이모지가 아닌 숫자 뒤 · 이모지 뒤의 다른 선택자
  const odd = '\uFE0F가\uFE0F \u2764\uFE0F\uFE0F 1\uFE0F2 \u2764\uFE0E';
  const v = await mount(frame(<><p id="emoji"><UntrustedText text={emoji} /></p><p id="odd"><UntrustedText text={odd} /></p></>), {});
  try {
    const marks = (id: string) => [...v.window.document.querySelectorAll(`#${id} [data-hidden-char]`)].map((m) => m.textContent);
    assert.deepEqual(marks('emoji'), []);
    assert.equal(v.window.document.querySelector('#emoji')!.textContent, emoji);
    assert.deepEqual(marks('odd'), ['U+FE0F', 'U+FE0F', 'U+FE0F', 'U+FE0F', 'U+FE0E']);
  } finally { await v.cleanup(); }
});

test('kill-switch: 사유가 없으면 막히고, 사유를 적으면 보내고 상태를 다시 읽는다', async () => {
  let engaged = false;
  const v = await mountKill({
    [`GET ${BASE}/kill-switch`]: () => ok(killSwitch({ engaged })),
    [`POST ${BASE}/kill-switch`]: (call) => { engaged = call.body!.engaged as boolean; return ok(killSwitch({ engaged })); },
  });
  const posts = () => v.calls.filter((c) => c.method === 'POST').map((c) => c.body);
  try {
    assert.match(testId(v, 'rsi-kill-switch')!.textContent!, new RegExp(t.kill.stateReleased));
    await v.click(v.button(t.kill.engage));
    const submit = dialog(v)!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    assert.match(dialog(v)!.textContent!, new RegExp(t.kill.engageTitle.replace('?', '\\?')));
    assert.equal(submit.disabled, true, '사유 없음');
    await v.type(dialog(v)!.querySelector('textarea')!, '   ');
    assert.equal(submit.disabled, true, '빈칸뿐인 사유');
    dialog(v)!.querySelector('form')!.requestSubmit();
    await v.settle();
    assert.deepEqual(posts(), []);

    await confirmWith(v, ' 답변이 이상해짐 ');
    await v.until(() => testId(v, 'rsi-kill-switch')!.textContent!.includes(t.kill.stateEngaged), '중단됨');
    assert.ok(dialog(v) === null);
    await v.click(v.button(t.kill.release));
    await confirmWith(v, '고침');
    await v.until(() => testId(v, 'rsi-kill-switch')!.textContent!.includes(t.kill.stateReleased), '풀림');
    assert.deepEqual(posts(), [{ engaged: true, reason: '답변이 이상해짐' }, { engaged: false, reason: '고침' }]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('kill-switch: 실패하면 적은 사유를 남긴 채 이유를 보이고, 환경변수로 막은 것은 풀 수 없다', async () => {
  const v = await mountKill({ [`POST ${BASE}/kill-switch`]: () => fail(500, 'INTERNAL', '저장하지 못함') });
  try {
    await v.click(v.button(t.kill.engage));
    await confirmWith(v, '멈춤');
    await v.until(() => dialog(v)?.querySelector('[role="alert"]') != null, '실패 이유');
    assert.match(dialog(v)!.querySelector('[role="alert"]')!.textContent!, /저장하지 못함/);
    assert.equal(dialog(v)!.querySelector('textarea')!.value, '멈춤');
    await v.click(v.button(t.dialog.cancel));
    assert.ok(dialog(v) === null);
  } finally { await v.cleanup(); }

  const env = await mountKill({ [`GET ${BASE}/kill-switch`]: () => ok(killSwitch({ engaged: true, source: 'env', updatedAt: null })) });
  try {
    assert.equal(env.button(t.kill.release).disabled, true);
    assert.ok(env.text().includes(t.kill.forcedByEnv));
  } finally { await env.cleanup(); }
});

test('영어 문구로도 빠짐없이 그린다', async () => {
  const v = await mount(frame(<><Kill /><Queue /></>), routes(), { locale: 'en', messages: en });
  try {
    for (const text of [en.adminRsi.kill.title, en.adminRsi.kill.engage, en.adminRsi.statuses.gated, en.adminRsi.scopeTypes.task_type]) assert.ok(v.text().includes(text), text);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
