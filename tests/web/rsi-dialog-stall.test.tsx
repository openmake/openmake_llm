/**
 * RSI 사유 창 — 결정의 답이 오지 않아도 갇히지 않는다. 답이 늦으면 닫을 수 있고, 다시 보내게 하지 않으며, 닫거나 다시 열 때 상태를 다시 읽는다.
 * 창을 쓰는 네 화면(후보 상세 · 전체 중단 스위치 · 루브릭 · 제안)을 함께 본다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { act } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { BASE, config, confirmWith, detail, dialog, frame, killSwitch, routes, rubric } from './rsi-fixtures';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import { KillSwitchCard } from '../../apps/web/components/admin/rsi/kill-switch-card';
import { RubricReview } from '../../apps/web/components/admin/rsi/rubric-review';
import { SuggestionsView } from '../../apps/web/components/admin/rsi/suggestions-view';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { RsiAdminApi, rsiKeys } from '../../apps/web/lib/rsi-admin';
import { connectToastHost } from '../../apps/web/lib/toast';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';

const t = ko.adminRsi;
const DETAIL = `${BASE}/candidates/12`;
const never = () => new Promise<Response>(() => {});

/** 시험하는 동안만 기다리는 시간을 바꾼다 */
async function waiting(times: { RSI_DECISION_WAIT_MS?: number; RSI_CRITIQUE_WAIT_MS?: number }, run: () => Promise<void>): Promise<void> {
  const timing = CLIENT_TIMING as Record<'RSI_DECISION_WAIT_MS' | 'RSI_CRITIQUE_WAIT_MS', number>;
  const before = { RSI_DECISION_WAIT_MS: timing.RSI_DECISION_WAIT_MS, RSI_CRITIQUE_WAIT_MS: timing.RSI_CRITIQUE_WAIT_MS };
  Object.assign(timing, times);
  try { await run(); } finally { Object.assign(timing, before); }
}

function Kill() {
  const query = useQuery({ queryKey: rsiKeys.killSwitch, queryFn: RsiAdminApi.killSwitch });
  return <KillSwitchCard query={query} config={config()} />;
}
const retire = (id: string) => ({
  id, kind: 'retire', surface: 'chat', scope: { type: 'agent', id: 'coder' }, reasons: ['unused'], status: 'open',
  members: [{ candidate_id: `3${id}`, kind: 'prompt', scope: { type: 'agent', id: 'coder' }, target: null, content: '지침', status: 'active' }],
  draft: null, rubric_id: null, issue: null, decided_by: null, decided_at: null, note: null, result_candidate_id: null, created_at: '2026-12-25T06:00:00.000Z',
});

/** [화면, 결정을 보내는 길, 상태를 읽는 길, 그 답, 결정의 답, 첫 단추, 답을 기다리는 사이 새로 여는 단추] */
const SCREENS: Array<[string, React.ReactNode, string, string, object, object, string, string | null]> = [
  ['후보 상세', <CandidateDetail key="c" id="12" />, `POST ${DETAIL}/approve`, DETAIL, detail(), {}, '[data-action="approve"]', '[data-action="reject"]'],
  ['루브릭', <RubricReview key="r" />, `POST ${BASE}/rubrics/4/review`, `${BASE}/rubrics`, { rubrics: [rubric('4'), rubric('5')] }, { id: '4', status: 'accepted' },
    '[data-rubric="4"] [data-decision="accept"]', '[data-rubric="5"] [data-decision="accept"]'],
  ['제안', <SuggestionsView key="s" />, `POST ${BASE}/suggestions/1/accept`, `${BASE}/suggestions`, { suggestions: [retire('1'), retire('2')] },
    { id: '1', kind: 'retire', status: 'accepted', result_candidate_id: null, retired_candidate_id: '31' }, '[data-suggestion="1"] [data-decision="accept"]', '[data-suggestion="2"] [data-decision="accept"]'],
  ['전체 중단 스위치', <Kill key="k" />, `POST ${BASE}/kill-switch`, `${BASE}/kill-switch`, killSwitch(), killSwitch({ engaged: true }), '[data-testid="rsi-kill-switch"] button', null],
];
const pick = (v: View, selector: string) => v.window.document.querySelector<HTMLButtonElement>(selector)!;
const submitOf = (v: View) => dialog(v)!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const lateText = (v: View) => dialog(v)?.querySelector('[role="alert"]')?.textContent;
const posts = (v: View) => v.calls.filter((c) => c.method === 'POST').length;
const reads = (v: View, path: string) => v.calls.filter((c) => c.method === 'GET' && c.path.split('?')[0] === path).length;

test('답이 늦으면 창을 닫을 수 있고 상태를 다시 읽는다. 늦게 온 답은 알리되 그사이 새로 연 창은 닫지 않는다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 150 }, async () => {
    for (const [name, ui, send, read, state, outcome, first, second] of SCREENS) {
      let answer = (_: Response) => {};
      const toasts: string[] = [];
      const release = connectToastHost((x) => { toasts.push(x.tone ?? ''); });
      const v = await mount(frame(ui), routes({ [`GET ${read}`]: () => ok(state), [send]: () => new Promise<Response>((resolve) => { answer = resolve; }) }));
      try {
        await v.until(() => pick(v, first) !== null, `${name} 단추`);
        const opened = reads(v, read);
        await v.click(pick(v, first));
        assert.equal(reads(v, read), opened, `${name}: 여느 때는 여는 것만으로 다시 읽지 않는다`);
        await confirmWith(v, '근거가 충분함');
        submitOf(v).focus();
        await v.press(submitOf(v), 'Escape');
        assert.ok(dialog(v) !== null && lateText(v) === undefined, `${name}: 아직은 닫히지 않는다`);
        await v.until(() => lateText(v) === t.dialog.late, `${name} 늦음`);
        // 이미 처리됐을 수 있다 — 다시 보내게 하지 않고, "취소" 라고 하지 않는다
        assert.equal(submitOf(v).getAttribute('aria-disabled'), 'true');
        await v.click(submitOf(v));
        assert.equal(posts(v), 1, name);
        assert.ok(v.window.document.activeElement === submitOf(v), `${name}: 초점이 창 안에 남는다`);
        const leave = [...dialog(v)!.querySelectorAll('button')].find((b) => b.textContent === t.dialog.close)!;
        assert.ok(!leave.hasAttribute('aria-disabled'));
        const before = reads(v, read);
        if (second) await v.click(leave); else await v.press(submitOf(v), 'Escape');
        assert.ok(dialog(v) === null, `${name}: 닫힘`);
        await v.until(() => reads(v, read) > before, `${name} 다시 읽음`);
        if (second) { await v.click(pick(v, second)); assert.ok(dialog(v) !== null); }
        await act(async () => { answer(ok(outcome)); });
        await v.until(() => toasts.includes('success'), `${name} 늦은 답`);
        assert.equal(dialog(v) !== null, second !== null, `${name}: 새로 연 창`);
      } finally { release(); await v.cleanup(); }
    }
  });
});

test('닫은 뒤의 다시 읽기마저 멎었으면 다시 열 때 한 번 더 읽는다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 20 }, async () => {
    let stuck = false;
    const v = await mount(frame(<CandidateDetail id="12" />), routes({ [`GET ${DETAIL}`]: () => (stuck ? never() : ok(detail())), [`POST ${DETAIL}/approve`]: never }));
    try {
      await v.until(() => pick(v, '[data-action="approve"]') !== null, '단추');
      await v.click(pick(v, '[data-action="approve"]'));
      await confirmWith(v, '근거가 충분함');
      await v.until(() => lateText(v) === t.dialog.late, '늦음');
      stuck = true;
      await v.press(submitOf(v), 'Escape');
      await v.until(() => reads(v, DETAIL) === 2, '닫으며 읽음');
      await v.click(pick(v, '[data-action="approve"]'));
      await v.until(() => reads(v, DETAIL) === 3, '열며 읽음');
    } finally { await v.cleanup(); }
  });
});

test('늦은 뒤에 거절이 오면 까닭을 보이고 다시 보낼 수 있다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 20 }, async () => {
    let answer = (_: Response) => {};
    const v = await mount(frame(<CandidateDetail id="12" />), routes({ [`GET ${DETAIL}`]: () => ok(detail()), [`POST ${DETAIL}/approve`]: () => new Promise<Response>((resolve) => { answer = resolve; }) } as Routes));
    try {
      await v.until(() => pick(v, '[data-action="approve"]') !== null, '단추');
      await v.click(pick(v, '[data-action="approve"]'));
      await confirmWith(v, '근거가 충분함');
      await v.until(() => lateText(v) === t.dialog.late, '늦음');
      await act(async () => { answer(fail(500, 'INTERNAL', '서버 오류')); });
      await v.until(() => lateText(v) !== undefined && lateText(v) !== t.dialog.late, '까닭');
      assert.ok(!submitOf(v).hasAttribute('aria-disabled') && dialog(v)!.textContent!.includes(t.dialog.cancel));
    } finally { await v.cleanup(); }
  });
});

test('비평 모델을 부르는 결정은 서버가 비평을 기다리는 시간보다 오래 기다린다', async () => {
  const source = readFileSync(join(process.cwd(), 'apps/api/src/config/rsi.ts'), 'utf8');
  const critic = Number(/CRITIC: \{ \.\.\.RSI_CRITIC, TIMEOUT_MS: ([\d_]+)/.exec(source)?.[1]?.replaceAll('_', ''));
  assert.ok(critic > 0 && CLIENT_TIMING.RSI_CRITIQUE_WAIT_MS > critic, `${CLIENT_TIMING.RSI_CRITIQUE_WAIT_MS} > ${critic}`);
  const open = { allowed: true, blocked_by: null };
  const shown = detail({ actions: { ...detail().actions!, judge: open, critique: open } });
  await waiting({ RSI_DECISION_WAIT_MS: 20, RSI_CRITIQUE_WAIT_MS: 60_000 }, async () => {
    for (const [action, late] of [['judge', false], ['critique', false], ['reject', true]] as const) {
      const v = await mount(frame(<CandidateDetail id="12" />), routes({ [`GET ${DETAIL}`]: () => ok(shown), [`POST ${DETAIL}/${action}`]: never }));
      try {
        await v.until(() => pick(v, `[data-action="${action}"]`) !== null, '결정');
        await v.click(pick(v, `[data-action="${action}"]`));
        await confirmWith(v, '근거가 충분함');
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
        assert.equal(lateText(v) === t.dialog.late, late, action);
      } finally { await v.cleanup(); }
    }
  });
});

test('늦을 때의 글과 닫기는 다섯 언어에 모두 있고 취소와 다른 말이다', () => {
  for (const { adminRsi: { dialog: d } } of [ko, en, ja, zh, de]) assert.ok(d.late && d.close && d.close !== d.cancel, d.late);
});
