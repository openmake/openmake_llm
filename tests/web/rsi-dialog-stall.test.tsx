/**
 * RSI 사유 창 — 결정의 답이 오지 않아도 갇히지 않는다. 답이 늦으면 닫을 수 있고, 다시 보내게 하지 않으며, 닫거나 다시 열 때 상태를 다시 읽는다.
 * 창을 쓰는 네 화면(후보 상세 · 전체 중단 스위치 · 루브릭 · 제안)을 함께 본다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { act, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { BASE, config, confirmWith, detail, dialog, frame, killSwitch, routes, rubric } from './rsi-fixtures';
import AdminRsiPage from '../../apps/web/app/(workspace)/admin/rsi/page';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import { useDecisionDeadlines } from '../../apps/web/components/admin/rsi/deciding';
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

/** RSI 화면 — 결정의 기한을 재는 곳 */
function Screen({ children }: { children: ReactNode }) { useDecisionDeadlines(); return <>{children}</>; }

/** 시험하는 동안만 기다리는 시간을 바꾼다 */
async function waiting(times: { RSI_DECISION_WAIT_MS?: number; RSI_CRITIQUE_WAIT_MS?: number; RSI_RECHECK_MS?: number; RSI_DECISION_GIVE_UP_MS?: number }, run: () => Promise<void>): Promise<void> {
  const timing = CLIENT_TIMING as Record<'RSI_DECISION_WAIT_MS' | 'RSI_CRITIQUE_WAIT_MS' | 'RSI_RECHECK_MS' | 'RSI_DECISION_GIVE_UP_MS', number>;
  const before = { RSI_DECISION_WAIT_MS: timing.RSI_DECISION_WAIT_MS, RSI_CRITIQUE_WAIT_MS: timing.RSI_CRITIQUE_WAIT_MS, RSI_RECHECK_MS: timing.RSI_RECHECK_MS, RSI_DECISION_GIVE_UP_MS: timing.RSI_DECISION_GIVE_UP_MS };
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

/** [화면, 결정을 보내는 길, 상태를 읽는 길, 그 답, 결정의 답, 첫 단추, 답을 기다리는 사이 새로 여는 다른 것의 단추] */
const SCREENS: Array<[string, React.ReactNode, string, string, object, object, string, string | null]> = [
  ['후보 상세', <CandidateDetail key="c" id="12" />, `POST ${DETAIL}/approve`, DETAIL, detail(), {}, '[data-action="approve"]', null],
  ['루브릭', <RubricReview key="r" />, `POST ${BASE}/rubrics/4/review`, `${BASE}/rubrics`, { rubrics: [rubric('4'), rubric('5')] }, { id: '4', status: 'accepted' },
    '[data-rubric="4"] [data-decision="accept"]', '[data-rubric="5"] [data-decision="accept"]'],
  ['제안', <SuggestionsView key="s" />, `POST ${BASE}/suggestions/1/accept`, `${BASE}/suggestions`, { suggestions: [retire('1'), retire('2')] },
    { id: '1', kind: 'retire', status: 'accepted', result_candidate_id: null, retired_candidate_id: '31' }, '[data-suggestion="1"] [data-decision="accept"]', '[data-suggestion="2"] [data-decision="accept"]'],
  ['전체 중단 스위치', <Kill key="k" />, `POST ${BASE}/kill-switch`, `${BASE}/kill-switch`, killSwitch(), killSwitch({ engaged: true }), '[data-testid="rsi-kill-switch"] button', null],
];

/**
 * 결정의 기한 타이머는 화면을 내려도 남는다. 알림 창구는 앱에 하나라, 앞 시험이 답을 받지 못한 채 남긴 타이머가 느린 러너에서 뒤 시험 중에
 * 울리면 그 시험이 남의 알림을 받는다 — 시험마다 끝나면 치운다(프로세스도 붙잡지 않는다).
 */
const deadlines = new Set<ReturnType<typeof setTimeout>>();
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = Object.assign((run: () => void, ms?: number, ...rest: []) => {
  const timer = realSetTimeout(run, ms, ...rest);
  if (ms === CLIENT_TIMING.RSI_DECISION_GIVE_UP_MS) deadlines.add(timer);
  return timer;
}, realSetTimeout) as typeof setTimeout;
test.afterEach(() => { deadlines.forEach((timer) => clearTimeout(timer)); deadlines.clear(); });

const pick = (v: View, selector: string) => v.window.document.querySelector<HTMLButtonElement>(selector)!;
const blocked = (v: View, selector: string) => pick(v, selector)?.getAttribute('aria-disabled') === 'true';
const submitOf = (v: View) => dialog(v)!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const lateText = (v: View) => dialog(v)?.querySelector('[role="alert"]')?.textContent;
const posts = (v: View) => v.calls.filter((c) => c.method === 'POST').length;
const reads = (v: View, path: string) => v.calls.filter((c) => c.method === 'GET' && c.path.split('?')[0] === path).length;

test('답이 늦으면 창을 닫을 수 있고 상태를 다시 읽는다. 늦게 온 답은 알리되 그사이 새로 연 창은 닫지 않는다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 400 }, async () => {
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
        // 같은 것은 끝날 때까지 다시 정하지 못한다 — 급할 때 쓰는 전체 중단 스위치만 막지 않는다
        const held = name !== '전체 중단 스위치';
        assert.equal(blocked(v, first), held, `${name}: 막힘`);
        assert.equal(v.text().includes(t.dialog.pending), held, `${name}: 까닭`);
        if (second) { await v.click(pick(v, second)); assert.ok(dialog(v) !== null); }
        await act(async () => { answer(ok(outcome)); });
        await v.until(() => toasts.includes('success'), `${name} 늦은 답`);
        assert.equal(dialog(v) !== null, second !== null, `${name}: 새로 연 창`);
        await v.until(() => !blocked(v, first), `${name} 풀림`);
      } finally { release(); await v.cleanup(); }
    }
  });
});

/** 화면을 오간다 — 같은 client 안에서 후보를 바꾸거나 떠났다가 돌아온다 */
function Pages() {
  const [id, go] = React.useState<string | null>('12');
  return <>{['12', '13'].map((x) => <button key={x} type="button" data-go={x} onClick={() => go(x)}>{x}</button>)}<button type="button" data-go="none" onClick={() => go(null)}>-</button>{id && <CandidateDetail key={id} id={id} />}</>;
}
const OTHER = `${BASE}/candidates/13`;
const other = () => detail({ candidate: { ...detail().candidate, id: '13' } });
/** 승인을 보내고 늦기를 기다려 닫는다 */
async function leaveLate(v: View) {
  await v.until(() => pick(v, '[data-action="approve"]') !== null, '단추');
  // 브라우저는 누른 단추에 초점을 준다 — 창이 닫히며 돌려줄 자리다
  await act(async () => { (pick(v, '[data-action="approve"]') as HTMLElement).focus(); });
  await v.click(pick(v, '[data-action="approve"]'));
  await confirmWith(v, '근거가 충분함');
  await v.until(() => lateText(v) === t.dialog.late, '늦음');
  await v.press(submitOf(v), 'Escape');
  assert.ok(dialog(v) === null);
}

test('답이 오지 않은 결정이 있는 후보는 끝날 때까지 다시 정할 수 없다 — 화면을 떠났다가 돌아와도 같고, 다른 후보는 막지 않는다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 20 }, async () => {
    let answer = (_: Response) => {};
    const v = await mount(frame(<Pages />), routes({ [`GET ${DETAIL}`]: () => ok(detail()), [`GET ${OTHER}`]: () => ok(other()), [`POST ${DETAIL}/approve`]: () => new Promise<Response>((resolve) => { answer = resolve; }) }));
    try {
      await leaveLate(v);
      assert.ok(v.window.document.activeElement === pick(v, '[data-action="approve"]'), '초점이 단추로 돌아온다');
      for (const action of ['approve', 'reject']) {
        assert.ok(blocked(v, `[data-action="${action}"]`), action);
        await v.click(pick(v, `[data-action="${action}"]`));
        assert.ok(dialog(v) === null, `${action}: 묻지 않는다`);
      }
      assert.ok(v.text().includes(t.dialog.pending));
      // 다른 후보는 정할 수 있고, 창을 열 때마다 상태를 다시 읽는다
      await v.click(pick(v, '[data-go="13"]'));
      await v.until(() => reads(v, OTHER) >= 1 && pick(v, '[data-action="reject"]') !== null, '다른 후보');
      assert.ok(!blocked(v, '[data-action="reject"]') && !v.text().includes(t.dialog.pending));
      for (const time of ['처음', '다시']) {
        const before = reads(v, OTHER);
        await v.click(pick(v, '[data-action="reject"]'));
        await v.until(() => reads(v, OTHER) > before, `${time} 열며 읽음`);
        await v.press(dialog(v)!.querySelector('textarea')!, 'Escape');
        assert.ok(dialog(v) === null);
      }
      // 떠났다가 돌아오면 옛 값을 보이지 않고 다시 읽는다. 여전히 막혀 있다
      await v.click(pick(v, '[data-go="none"]'));
      const before = reads(v, DETAIL);
      await v.click(pick(v, '[data-go="12"]'));
      await v.until(() => reads(v, DETAIL) > before && blocked(v, '[data-action="approve"]'), '돌아와 읽음');
      await act(async () => { answer(fail(500, 'INTERNAL', 'x')); });
      await v.until(() => pick(v, '[data-action="approve"]') !== null && !blocked(v, '[data-action="approve"]'), '풀림');
      assert.ok(!v.text().includes(t.dialog.pending));
    } finally { await v.cleanup(); }
  });
});

test('닫은 뒤에 서버가 결정을 끝내면 답이 오지 않아도 화면이 따라간다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 20, RSI_RECHECK_MS: 60 }, async () => {
    let done = false;
    const settled = { allowed: false, blocked_by: 'already_decided' };
    const after = detail({ candidate: { ...detail().candidate, status: 'approved' }, actions: Object.fromEntries(Object.keys(detail().actions!).map((a) => [a, settled])) as never });
    const v = await mount(frame(<CandidateDetail id="12" />), routes({ [`GET ${DETAIL}`]: () => ok(done ? after : detail()), [`POST ${DETAIL}/approve`]: never }));
    try {
      await leaveLate(v);
      await v.until(() => reads(v, DETAIL) >= 3, '되풀이해 읽음');
      assert.ok(pick(v, '[data-action="approve"]') !== null, '아직 옛 상태');
      done = true;
      await v.until(() => pick(v, '[data-action="approve"]') === null, '끝난 상태');
      assert.ok(!v.text().includes(t.dialog.pending), '정할 것이 없으면 기다린다고 하지 않는다');
    } finally { await v.cleanup(); }
  });
});

test('닫은 뒤에 온 실패는 무엇이 왜 안 됐는지 알림으로 준다. 창이 있으면 창에만 보인다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 20 }, async () => {
    for (const leave of [true, false]) {
      let answer = (_: Response) => {};
      const toasts: Array<{ tone?: string; message: string }> = [];
      const release = connectToastHost((x) => { toasts.push(x as never); });
      const v = await mount(frame(<CandidateDetail id="12" />), routes({ [`GET ${DETAIL}`]: () => ok(detail()), [`POST ${DETAIL}/approve`]: () => new Promise<Response>((resolve) => { answer = resolve; }) }));
      try {
        if (leave) await leaveLate(v);
        else {
          await v.until(() => pick(v, '[data-action="approve"]') !== null, '단추');
          await v.click(pick(v, '[data-action="approve"]'));
          await confirmWith(v, '근거가 충분함');
        }
        const before = reads(v, DETAIL);
        await act(async () => { answer(fail(500, 'INTERNAL', 'x')); });
        if (leave) {
          await v.until(() => toasts.length > 0, '알림');
          assert.equal(toasts[0]!.tone, 'error');
          assert.ok(toasts[0]!.message.startsWith(`${t.actions.approve}: `) && toasts[0]!.message.length > t.actions.approve.length + 2, toasts[0]!.message);
          await v.until(() => reads(v, DETAIL) > before, '다시 읽음');
        } else {
          await v.until(() => Boolean(lateText(v)), '창의 까닭');
          assert.equal(toasts.length, 0);
        }
      } finally { release(); await v.cleanup(); }
    }
  });
});

test('전체 중단 스위치는 앞선 요청이 멎어도 다시 보낼 수 있다 — 급할 때 쓰는 것이라 막지 않는다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 20 }, async () => {
    let stuck = true;
    const v = await mount(frame(<Kill />), routes({ [`GET ${BASE}/kill-switch`]: () => ok(killSwitch({ engaged: !stuck })), [`POST ${BASE}/kill-switch`]: () => (stuck ? never() : ok(killSwitch({ engaged: true }))) }));
    const button = '[data-testid="rsi-kill-switch"] button';
    try {
      await v.until(() => pick(v, button) !== null, '스위치');
      await v.click(pick(v, button));
      await confirmWith(v, '답이 나빠짐');
      await v.until(() => lateText(v) === t.dialog.late, '늦음');
      await v.press(submitOf(v), 'Escape');
      const before = reads(v, `${BASE}/kill-switch`);
      await v.click(pick(v, button));
      await v.until(() => dialog(v) !== null && reads(v, `${BASE}/kill-switch`) > before, '다시 열며 읽음');
      stuck = false;
      await confirmWith(v, '답이 나빠짐');
      await v.until(() => dialog(v) === null && v.text().includes(t.kill.release), '중단됨');
      assert.equal(posts(v), 2);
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

test('답이 끝내 오지 않으면 결과를 모른다고 알리고 단추를 풀며, 되읽기도 멎는다. 뒤늦게 온 답은 그래도 알린다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 20, RSI_RECHECK_MS: 30, RSI_DECISION_GIVE_UP_MS: 1000 }, async () => {
    let answer = (_: Response) => {};
    const toasts: Array<{ tone?: string; message: string }> = [];
    const release = connectToastHost((x) => { toasts.push(x as never); });
    const v = await mount(frame(<Screen><CandidateDetail id="12" /></Screen>), routes({ [`GET ${DETAIL}`]: () => ok(detail()), [`POST ${DETAIL}/approve`]: () => new Promise<Response>((resolve) => { answer = resolve; }) }));
    try {
      await leaveLate(v);
      assert.ok(blocked(v, '[data-action="reject"]'));
      await v.until(() => toasts.length > 0, '알림');
      assert.deepEqual([toasts[0]!.tone, toasts[0]!.message], ['error', `${t.actions.approve}: ${t.dialog.unknown}`]);
      await v.until(() => !blocked(v, '[data-action="reject"]') && !blocked(v, '[data-action="approve"]'), '풀림');
      assert.ok(!v.text().includes(t.dialog.pending));
      await v.settle(40);
      const read = reads(v, DETAIL);
      await v.settle(150);
      assert.equal(reads(v, DETAIL), read, '더 읽지 않는다');
      await act(async () => { answer(ok({})); });
      await v.until(() => toasts.some((x) => x.tone === 'success'), '뒤늦은 답');
    } finally { release(); await v.cleanup(); }
  });
});

test('창을 열어 둔 채 기한이 지나면 창에서 알리고, 적은 사유로 다시 보낼 수 있다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 20, RSI_DECISION_GIVE_UP_MS: 120 }, async () => {
    const toasts: unknown[] = [];
    const release = connectToastHost((x) => { toasts.push(x); });
    const v = await mount(frame(<Screen><CandidateDetail id="12" /></Screen>), routes({ [`GET ${DETAIL}`]: () => ok(detail()), [`POST ${DETAIL}/approve`]: never }));
    try {
      await v.until(() => pick(v, '[data-action="approve"]') !== null, '단추');
      await v.click(pick(v, '[data-action="approve"]'));
      await confirmWith(v, '근거가 충분함');
      const before = reads(v, DETAIL);
      await v.until(() => lateText(v) === t.dialog.unknown, '기한');
      await v.until(() => reads(v, DETAIL) > before, '다시 읽음');
      assert.equal(toasts.length, 0);
      assert.equal(dialog(v)!.querySelector('textarea')!.value, '근거가 충분함');
      await v.click(submitOf(v));
      assert.equal(posts(v), 2);
    } finally { release(); await v.cleanup(); }
  });
});

test('기한이 지난 루브릭의 결정을 같은 창에서 다시 보내면 창을 열 때 본 상태를 보낸다 — 그사이 목록이 바뀌었어도', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 20, RSI_DECISION_GIVE_UP_MS: 300 }, async () => {
    let status: 'draft' | 'accepted' = 'draft';
    const v = await mount(frame(<Screen><RubricReview /></Screen>), routes({ [`GET ${BASE}/rubrics`]: () => ok({ rubrics: [rubric('4', { status })] }), [`POST ${BASE}/rubrics/4/review`]: never }));
    try {
      await v.until(() => pick(v, '[data-rubric="4"] [data-decision="accept"]') !== null, '단추');
      await v.click(pick(v, '[data-rubric="4"] [data-decision="accept"]'));
      status = 'accepted';
      await confirmWith(v, '근거가 충분함');
      await v.until(() => lateText(v) === t.dialog.unknown, '기한');
      await v.until(() => pick(v, '[data-rubric="4"] [data-decision="accept"]') === null, '목록은 받아들인 상태');
      await v.click(submitOf(v));
      await v.until(() => posts(v) === 2, '다시 보냄');
      assert.deepEqual(v.calls.filter((c) => c.method === 'POST').map((c) => (c.body as { from: string }).from), ['draft', 'draft']);
    } finally { await v.cleanup(); }
  });
});

test('막힌 까닭은 막힌 것 곁에만 보인다 — 다른 카드에도, 다른 것을 정하는 화면에도 보이지 않는다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 20 }, async () => {
    const v = await mount(frame(<><CandidateDetail id="12" /><RubricReview /></>), routes({
      [`GET ${DETAIL}`]: () => ok(detail()), [`POST ${DETAIL}/approve`]: never,
      [`GET ${BASE}/rubrics`]: () => ok({ rubrics: [rubric('4'), rubric('5')] }), [`POST ${BASE}/rubrics/4/review`]: never,
    }));
    const notes = () => [...v.window.document.querySelectorAll('[role="status"]')].filter((e) => e.textContent === t.dialog.pending);
    try {
      await v.until(() => pick(v, '[data-rubric="5"]') !== null, '루브릭');
      await leaveLate(v);
      assert.equal(notes().length, 1, '후보의 것뿐');
      assert.ok(notes()[0]!.closest('[data-rubric]') === null);
      await v.click(pick(v, '[data-rubric="4"] [data-decision="accept"]'));
      await confirmWith(v, '근거가 충분함');
      await v.until(() => lateText(v) === t.dialog.late, '늦음');
      await v.press(submitOf(v), 'Escape');
      assert.deepEqual(notes().map((e) => e.closest('[data-rubric]')?.getAttribute('data-rubric') ?? '후보'), ['후보', '4']);
    } finally { await v.cleanup(); }
  });
});

test('다시 그려지기 전에 Enter 를 두 번 눌러도 한 번만 보낸다', async () => {
  await waiting({}, async () => {
    for (const [name, ui, send, read, state, , first] of SCREENS) {
      const v = await mount(frame(ui), routes({ [`GET ${read}`]: () => ok(state), [send]: never }));
      try {
        await v.until(() => pick(v, first) !== null, `${name} 단추`);
        await v.click(pick(v, first));
        await v.type(dialog(v)!.querySelector('textarea')!, '근거가 충분함');
        const form = dialog(v)!.querySelector('form')!;
        await act(async () => { for (let i = 0; i < 2; i++) form.dispatchEvent(new v.window.Event('submit', { bubbles: true, cancelable: true })); });
        await v.until(() => posts(v) >= 1, `${name} 보냄`);
        await v.settle(20);
        assert.equal(posts(v), 1, name);
      } finally { await v.cleanup(); }
    }
  });
});

test('기한의 타이머는 RSI 화면을 떠나면 치운다 — 떠난 동안은 알리지 않고, 돌아오면 남은 만큼만 더 기다린다', async () => {
  // 걸린 시간을 재지 않고 건 타이머의 길이를 본다 — 느린 러너에서도 같다. 기한을 열흘로 두면 그 언저리의 타이머는 결정의 기한뿐이다
  const DAYS = 864_000_000;
  for (const { giveUp, away, passed } of [{ giveUp: DAYS, away: 100, passed: false }, { giveUp: 1000, away: 1100, passed: true }]) {
    await waiting({ RSI_DECISION_WAIT_MS: 20, RSI_DECISION_GIVE_UP_MS: giveUp }, async () => {
      const toasts: Array<{ message: string }> = [];
      const release = connectToastHost((x) => { toasts.push(x as never); });
      let go = (_: boolean) => {};
      const App = () => { const [here, set] = useState(true); go = set; return here ? <Screen><CandidateDetail id="12" /></Screen> : <p>다른 화면</p>; };
      const v = await mount(frame(<App />), routes({ [`GET ${DETAIL}`]: () => ok(detail()), [`POST ${DETAIL}/approve`]: never }));
      const asked: number[] = [];
      const set = globalThis.setTimeout;
      try {
        await leaveLate(v);
        await act(async () => { go(false); });
        await v.settle(away);
        assert.equal(toasts.length, 0, '떠난 동안');
        globalThis.setTimeout = Object.assign((run: () => void, ms?: number) => { asked.push(ms ?? 0); return set(run, ms); }, set) as typeof setTimeout;
        await act(async () => { go(true); });
        await v.until(() => pick(v, '[data-action="reject"]') !== null, '돌아옴');
        if (passed) {
          await v.until(() => toasts.length === 1 && !blocked(v, '[data-action="reject"]'), '알림과 풀림');
          assert.equal(toasts[0]!.message, `${t.actions.approve}: ${t.dialog.unknown}`);
        } else {
          assert.ok(blocked(v, '[data-action="reject"]'), '아직 기다린다');
          const rest = asked.filter((ms) => ms > giveUp - 600_000);
          assert.ok(rest.length > 0 && rest.every((ms) => ms <= giveUp - away), `처음부터 다시 재지 않는다: ${rest}`);
        }
      } finally { globalThis.setTimeout = set; release(); await v.cleanup(); }
    });
  }
});

test('RSI 화면은 어느 보기에서든 기한을 잰다 — 전체 중단의 답이 없어도 다시 보낼 수 있게 된다', async () => {
  await waiting({ RSI_DECISION_WAIT_MS: 20, RSI_DECISION_GIVE_UP_MS: 150 }, async () => {
    const v = await mount(frame(<AdminRsiPage />), routes({ [`GET ${BASE}/config`]: () => ok(config()), [`GET ${BASE}/kill-switch`]: () => ok(killSwitch()), [`POST ${BASE}/kill-switch`]: never }));
    try {
      const open = () => pick(v, '[data-testid="rsi-kill-switch"] button');
      await v.until(() => open() !== null, '스위치');
      await v.click(open());
      await confirmWith(v, '품질이 떨어짐');
      await v.until(() => lateText(v) === t.dialog.unknown, '기한');
      await v.click(submitOf(v));
      assert.equal(posts(v), 2);
    } finally { await v.cleanup(); }
  });
});
