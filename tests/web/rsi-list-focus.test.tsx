/**
 * RSI 목록의 키보드·낭독기 자리 — 상세에서 돌아오면 보고 온 줄로, 결정한 것이 목록에서 빠지면 목록으로 초점이 가고, 거른 결과의 수를 알린다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient } from '@tanstack/react-query';
import { mount, ok, type View } from './install-harness';
import { BASE, byLabel, candidate, choose, confirmWith, dialog, frame, queue, routes, rubric } from './rsi-fixtures';
import AdminRsiPage from '../../apps/web/app/(workspace)/admin/rsi/page';
import { CandidateQueue } from '../../apps/web/components/admin/rsi/candidate-queue';
import { RubricReview } from '../../apps/web/components/admin/rsi/rubric-review';
import { IssueDraftsView, SuggestionsView } from '../../apps/web/components/admin/rsi/suggestions-view';
import type { RsiCandidateFilter, RsiRubric } from '../../apps/web/lib/rsi-admin';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const LIST = `GET ${BASE}/candidates`;
/** 앞서 읽은 목록이 남는 client — 실제 화면처럼 돌아오자마자 옛 목록이 먼저 보인다 */
const keeping = () => new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
const focused = (v: View) => v.window.document.activeElement!;
const focus = (el: Element | null) => act(async () => { (el as HTMLElement).focus(); });
const region = (v: View, name: string) => v.window.document.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
const rowLink = (v: View, id: string) => v.window.document.querySelector<HTMLElement>(`[data-candidate="${id}"] a`);
const button = (v: View, decision: string) => v.window.document.querySelector<HTMLButtonElement>(`[data-decision="${decision}"]`);

test('상세에서 목록으로 돌아오면 보고 온 줄이 초점을 받고, 그 줄이 목록에서 빠졌으면 목록이 받는다', async () => {
  let rows = ['30', '12', '7'];
  const client = keeping();
  const at = (search: string) => frame(<AdminRsiPage />, { client, search });
  const v = await mount(at(''), routes({ [LIST]: () => ok(queue(rows.map((id) => candidate(id)))) }));
  const nav = (href: string) => v.window.document.querySelector(`nav[aria-label="${t.viewsLabel}"] a[href="${href}"]`);
  const openDetail = async () => {
    await focus(rowLink(v, '12'));
    await v.rerender(at('candidate=12'));
    await v.until(() => focused(v).tagName === 'H2', '상세의 제목');
  };
  try {
    await v.until(() => rowLink(v, '12') !== null, '목록');
    assert.ok(focused(v) === v.window.document.body, '처음 열 때는 옮기지 않는다');
    await openDetail();
    await v.rerender(at(''));
    await v.until(() => focused(v) === rowLink(v, '12'), '보고 온 줄');

    await openDetail();
    rows = ['30', '7'];
    await v.rerender(at(''));
    await v.until(() => rowLink(v, '12') === null && focused(v) === region(v, t.views.queue), '목록');

    rows = ['30', '12', '7'];
    await v.rerender(at('view=rubrics'));
    await v.rerender(at(''));
    await v.until(() => rowLink(v, '12') !== null, '다시 목록');
    await openDetail();
    await focus(nav('/admin/rsi'));
    await v.rerender(at(''));
    await v.until(() => rowLink(v, '12') !== null, '보기 단추로 돌아옴');
    assert.ok(focused(v) === nav('/admin/rsi'), '초점이 있으면 옮기지 않는다');
  } finally { await v.cleanup(); }
});

test('목록을 아직 읽지 않았으면 읽은 뒤에 그 줄로, 줄이 없으면 목록으로 옮긴다 — 상세를 주소로 바로 열었을 때', async () => {
  for (const id of ['12', '30']) {
    const client = keeping();
    const at = (search: string) => frame(<AdminRsiPage />, { client, search });
    const v = await mount(at('candidate=12'), routes({ [LIST]: () => ok(queue([candidate(id)])) }));
    try {
      await v.until(() => focused(v).tagName === 'H2', '상세');
      await v.rerender(at(''));
      await v.until(() => rowLink(v, id) !== null && client.isFetching() === 0, '목록');
      assert.ok(focused(v) === (id === '12' ? rowLink(v, '12') : region(v, t.views.queue)), id);
    } finally { await v.cleanup(); }
  }
});

test('다른 보기에 다녀오면 보고 온 줄을 잊는다', async () => {
  const client = keeping();
  const at = (search: string) => frame(<AdminRsiPage />, { client, search });
  const v = await mount(at('candidate=12'), routes());
  try {
    await v.until(() => focused(v).tagName === 'H2', '상세');
    await v.rerender(at('view=rubrics'));
    await v.until(() => region(v, t.views.rubrics) !== null, '루브릭');
    await v.rerender(at(''));
    await v.until(() => rowLink(v, '12') !== null && client.isFetching() === 0, '목록');
    assert.ok(focused(v) === v.window.document.body);
  } finally { await v.cleanup(); }
});

test('결정한 루브릭과 제안이 목록에서 빠지면 목록이 초점을 받고, 남아 있으면 누른 단추에 남는다', async () => {
  const member = { candidate_id: '31', kind: 'prompt', scope: { type: 'agent', id: 'coder' }, target: null, content: '지침', status: 'active' };
  const suggestion = (kind: string) => ({
    id: '3', kind, surface: 'chat', scope: null, reasons: ['unused'], status: 'open', members: kind === 'issue' ? [] : [member], draft: null, rubric_id: null,
    issue: kind === 'issue' ? { title: '제목', body: '글', generator_model: 'm' } : null, decided_by: null, decided_at: null, note: null, result_candidate_id: null, created_at: '2026-12-25T06:00:00.000Z',
  });
  const outcome = { id: '3', kind: 'retire', status: 'dismissed', result_candidate_id: null, retired_candidate_id: null };
  for (const [ui, name, decision, read, write, listed, answer] of [
    [<RubricReview />, t.views.rubrics, 'reject', '/rubrics', '/rubrics/4/review', { rubrics: [rubric('4')] }, { id: '4', status: 'rejected' }],
    [<SuggestionsView />, t.views.suggestions, 'dismiss', '/suggestions', '/suggestions/3/dismiss', { suggestions: [suggestion('retire')] }, outcome],
    [<IssueDraftsView />, t.views.issues, 'dismiss', '/suggestions', '/suggestions/3/dismiss', { suggestions: [suggestion('issue')] }, outcome],
  ] as const) {
    for (const stays of [true, false]) {
      let decided = false;
      const v = await mount(frame(ui), routes({
        [`GET ${BASE}${read}`]: () => ok(decided && !stays ? { rubrics: [], suggestions: [] } : listed),
        [`POST ${BASE}${write}`]: () => { decided = true; return ok(answer); },
      }));
      try {
        await v.until(() => button(v, decision) !== null, `${name} 단추`);
        await focus(button(v, decision));
        let taken = 0;
        region(v, name)!.addEventListener('focus', () => { taken += 1; });
        await v.click(button(v, decision)!);
        await confirmWith(v, '근거가 약함');
        await v.until(() => decided && dialog(v) === null && (button(v, decision) !== null) === stays, `${name} 결정 뒤`);
        await v.until(() => focused(v) === (stays ? button(v, decision) : region(v, name)), `${name} ${stays ? '단추' : '목록'}`);
        assert.equal(taken, stays ? 0 : 1, '창이 초점을 돌려줄 때까지 기다린다 — 낭독기가 목록의 이름을 읽다 말지 않는다');
      } finally { await v.cleanup(); }
    }
  }
});

function Queue() {
  const [filter, setFilter] = React.useState<RsiCandidateFilter>({});
  return <CandidateQueue filter={filter} onFilter={setFilter} />;
}

test('거르기를 바꾸면 남은 수를 한 번 알린다 — 수가 앞과 같아도 알리고, 처음 열 때와 뒤에서 다시 읽을 때는 알리지 않는다', async () => {
  const client = keeping();
  let gate: Promise<void> | undefined;
  const v = await mount(frame(<Queue />, { client }), routes({
    [LIST]: async ({ path }: { path: string }) => (await gate, ok(queue(path.includes('rejected') ? [] : [candidate('30'), candidate('12')]))),
  }));
  const status = () => v.window.document.querySelector('[role="status"].sr-only')!;
  try {
    await v.until(() => rowLink(v, '12') !== null, '목록');
    const said: string[] = [];
    new v.window.MutationObserver(() => { const now = status().textContent!; if (now !== said.at(-1)) said.push(now); })
      .observe(status(), { childList: true, characterData: true, subtree: true });
    const reread = () => act(async () => { await client.invalidateQueries(); });
    await reread();
    assert.equal(status().textContent, '', '처음 열 때');
    const filter = byLabel<HTMLSelectElement>(v, 'select', t.queue.status)!;
    for (const [value, text] of [['gated', '항목 2개'], ['draft', '항목 2개'], ['rejected', '일치하는 항목 없음'], ['gated', '항목 2개']]) {
      said.length = 0;
      await choose(v, filter, value);
      await v.until(() => status().textContent === text && client.isFetching() === 0, `${value} ${text}`);
      assert.equal(said.at(-1), text, `${value}: ${said.join('|')}`);
    }
    said.length = 0;
    let release!: () => void;
    gate = new Promise((r) => { release = r; });
    // 읽는 도중의 화면까지 그리게 끝을 기다리지 않는다
    await act(async () => { void client.invalidateQueries(); await new Promise((r) => { setTimeout(r, 10); }); });
    assert.equal(client.isFetching(), 1, '다시 읽는 중');
    release();
    await v.until(() => client.isFetching() === 0, '다시 읽음');
    assert.deepEqual(said, [], '뒤에서 다시 읽을 때');
  } finally { await v.cleanup(); }
});

test('루브릭과 제안의 목록도 거른 수를 알린다 — 영어로도', async () => {
  const rubrics: RsiRubric[] = [rubric('4', { status: 'accepted' })];
  for (const [ui, value, text] of [[<RubricReview />, 'accepted', '1 result'], [<SuggestionsView />, 'accepted', 'No matches'], [<IssueDraftsView />, 'accepted', 'No matches']] as const) {
    const v = await mount(frame(ui), routes({ [`GET ${BASE}/rubrics`]: () => ok({ rubrics }), [`GET ${BASE}/suggestions`]: () => ok({ suggestions: [] }) }), { locale: 'en', messages: en });
    try {
      await v.until(() => v.window.document.querySelector('section') !== null, '목록');
      await choose(v, byLabel<HTMLSelectElement>(v, 'select', en.adminRsi.queue.status)!, value);
      await v.until(() => v.window.document.querySelector('[role="status"].sr-only')!.textContent === text, text);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});
