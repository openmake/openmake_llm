/** 모델 배정 — 임베딩 항목의 최근 상태. 막혀도 작업은 이어져 사용자가 모르고 지나므로 배정 화면에서 알린다. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider, environmentManager, focusManager } from '@tanstack/react-query';

import messages from '../../apps/web/messages/ko.json';
import { ModelAssignmentsSection } from '../../apps/web/components/settings/model-assignments-section';
import { EMBED_FILL_REFRESH_MS } from '../../apps/web/components/settings/model-assignments-constants';
import { ProviderKeysSection } from '../../apps/web/components/settings/provider-keys-section';
import { useAppStore } from '../../apps/web/lib/store';

useAppStore.setState({ authResolved: true }); // 로그인 확인이 끝난 뒤에 읽는다(lib/use-viewer-known)

const k = messages.modelAssignments.embedStatus;
const slots = [
  { id: 'code', group: 'quality', kind: 'text', roles: [], capabilities: ['text.code'], paramKeys: [], available: true },
  { id: 'text.embed', group: 'multimodal', kind: 'modality', roles: [], capabilities: ['text.embed'], paramKeys: [], available: true },
];
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
// window 를 띄우기 전에 불러온 react-query 는 서버로 알고 주기 읽기를 하지 않는다
environmentManager.setIsServer(() => false);
const status = (over: Record<string, unknown>) => ({ state: 'ok', reason: null, since: null, until: null, fill: null, budget: null, ...over });

type Shown = { line: () => HTMLElement | null; text: () => string; reads: () => number; lists: () => number; wait: (ms: number) => Promise<void>; settle: () => Promise<void>; leave: () => void };

/** embed 는 임베딩 항목에 더할 칸 — 배열이면 읽을 때마다 다음 것을 준다. null 이면 그 읽기는 실패한다 */
async function show(embed: Record<string, unknown> | (Record<string, unknown> | null)[], run: (p: Shown) => Promise<void> | void, node = <ModelAssignmentsSection scope="user" />) {
  const answers = Array.isArray(embed) ? embed : [embed];
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/settings?tab=model' });
  Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  let reads = 0;
  let lists = 0;
  globalThis.fetch = async (input) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname === '/api/models') lists++;
    if (pathname === '/api/models') return Response.json({ success: true, data: { defaultModel: '', models: [] } });
    if (pathname !== '/api/users/me/model-assignments') return Response.json({ success: true, data: {} });
    const answer = answers[Math.min(reads++, answers.length - 1)];
    if (!answer) return Response.json({ success: false, error: { message: 'fixture' } }, { status: 500 });
    // 다른 항목에 같은 칸이 와도 임베딩 항목에만 보인다
    const effective = [
      { slot: 'code', fullId: 'local-llm:fixture-chat', source: 'default', status: status({}) },
      { slot: 'text.embed', fullId: 'fixture-cloud:embed', source: 'user', ...answer },
    ];
    return Response.json({ success: true, data: { slots, assignments: [], effective } });
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.getElementById('root')!);
  const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  /** 받은 응답을 화면에 다 그릴 때까지 — 시간이 아니라 차례를 센다 */
  const settle = async () => { for (let i = 0; i < 20; i++) await wait(0); };
  try {
    await act(async () => root.render(
      <QueryClientProvider client={queryClient}><NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider></QueryClientProvider>
    ));
    await settle();
    const lines = document.querySelectorAll<HTMLElement>('[data-embed-state]');
    assert.ok(lines.length <= 1, '상태는 임베딩 항목에만 보인다');
    const line = () => document.querySelector<HTMLElement>('[data-embed-state]');
    await run({ line, text: () => line()?.textContent ?? '', reads: () => reads, lists: () => lists, wait, settle, leave: () => act(() => root.render(null)) });
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    globalThis.fetch = originalFetch;
    dom.window.close();
  }
}

test('칸을 주지 않는 서버, 모르는 상태, 모델을 정하지 못한 항목에는 아무것도 그리지 않는다', async () => {
  for (const embed of [{}, { status: null }, { status: 'ok' }, { status: status({ state: 'later' }) }, { status: status({}), fullId: null, source: 'none', error: '배정이 없습니다' }]) {
    await show(embed, ({ line, reads }) => {
      assert.ok(line() === null, JSON.stringify(embed));
      assert.equal(reads(), 1);
    });
  }
});

test('상태마다 글과 아이콘이 다르고, 무엇의 상태인지 함께 적는다', async () => {
  const icons = new Set<string>();
  const { failed, ...states } = k.state;
  for (const [state, label] of Object.entries(states)) {
    await show({ status: status({ state, until: state === 'resting' ? inHours(1) : null }) }, ({ line, text }) => {
      assert.ok(text().startsWith(k.scope + label), `${state}: ${text()}`);
      icons.add(line()!.querySelector('svg')!.innerHTML);
      assert.equal(line()!.querySelector('svg')!.getAttribute('aria-hidden'), 'true');
    });
  }
  assert.equal(icons.size, 7);
  // 부른 적이 없는 것과 쉬지 않는 실패를 다른 말로 적는다
  await show({ status: status({ state: 'unknown' }) }, ({ text }) => assert.doesNotMatch(text(), new RegExp(k.state.ok)));
  await show({ status: status({ state: 'resting', reason: 'upstream_error', since: inHours(-1) }) }, ({ text }) => {
    assert.ok(text().startsWith(k.scope + failed + k.why.upstream_error));
    assert.ok(text().endsWith(k.retry));
  });
});

test('키 문제로 막히면 키를 확인하라고 하고 외부 키 카드로 잇는다', async () => {
  let href = '';
  for (const reason of ['key_rejected', 'forbidden'] as const) {
    await show({ status: status({ state: 'blocked', reason, since: inHours(-1), until: inHours(1) }) }, ({ line, text }) => {
      assert.ok(text().includes(k.why[reason]));
      assert.match(text(), /\d{2}:\d{2}부터 실패하고 있어요\. .*\d{2}:\d{2}까지 부르지 않아요/);
      const link = line()!.querySelector('a')!;
      assert.equal(link.textContent, k.openKeys);
      href = link.getAttribute('href')!;
    });
  }
  const target = new URL(href, 'http://localhost');
  assert.equal(target.pathname + target.search, '/settings?tab=model');
  await show({}, () => assert.ok(document.getElementById(target.hash.slice(1)), '링크가 가리키는 카드가 있어야 한다'), <ProviderKeysSection />);
});

test('키로 풀리지 않는 것에는 키를 확인하라고 하지 않는다', async () => {
  await show({ status: status({ state: 'blocked', reason: 'not_found' }) }, ({ line, text }) => {
    assert.ok(text().includes(k.why.not_found));
    assert.ok(line()!.querySelector('a') === null);
  });
  // 서버의 모델은 사용자가 고칠 수 없다 — 키도 모델도 권하지 않고 관리자에게 알리게 한다
  for (const reason of ['forbidden', 'not_found']) {
    await show({ status: status({ state: 'blocked', reason }), fullId: 'local-llm:fixture-embed' }, ({ line, text }) => {
      assert.ok(text().includes(k.why.server_model));
      assert.ok(!text().includes(k.why[reason]));
      assert.ok(line()!.querySelector('a') === null);
    });
  }
  await show({ status: status({ state: 'resting', reason: 'timeout' }), fullId: 'local-llm:fixture-embed' }, ({ text }) => assert.ok(text().includes(k.why.timeout)));
  await show({ status: status({ state: 'resting', reason: 'new_reason', until: inHours(1) }) }, ({ text }) => assert.ok(text().includes(k.why.other)));
});

test('쉼이 끝나도 막힌 것으로 보이고, 다음에 쓸 때 다시 부른다고 적는다', async () => {
  await show({ status: status({ state: 'blocked', reason: 'forbidden', since: inHours(-1) }) }, ({ text }) => {
    assert.ok(text().startsWith(k.scope + k.state.blocked));
    assert.ok(text().includes(k.retry));
    assert.doesNotMatch(text(), /까지 부르지 않아요/);
  });
});

test('채우기의 진행과 하루 한도를 보인다', async () => {
  const fill = { done: 640, total: 1206 };
  const progress = '도구 1,206개 가운데 640개를 채웠어요.';
  await show({ status: status({ state: 'filling', fill, budget: { used: 10, limit: 40 } }) }, ({ text }) => {
    assert.equal(text(), k.scope + k.state.filling + progress);
  });
  await show({ status: status({ state: 'budget_exhausted', until: inHours(1), fill, budget: { used: 38, limit: 40 } }) }, ({ text }) => {
    assert.match(text(), /하루 40번 가운데 38번을 불렀어요\. .*부터 다시 채울 수 있어요\. 도구 1,206개 가운데 640개를 채웠어요\.$/);
  });
  // 정상이어도 채우다 멈췄으면 알리고, 다 채웠으면 적지 않는다
  await show({ status: status({ state: 'ok', fill }) }, ({ text }) => assert.ok(text().endsWith(progress)));
  await show({ status: status({ state: 'ok', fill: { done: 1206, total: 1206 } }) }, ({ text }) => assert.ok(text().endsWith(k.detail.ok)));
  // 말이 되지 않는 진행은 적지 않는다
  for (const bad of [{ done: 1, total: 'many' }, { done: -1, total: 3 }, { done: 1.5, total: 3 }, { done: 5, total: 3 }, { done: 0, total: 0 }]) {
    await show({ status: status({ state: 'filling', fill: bad }) }, ({ text }) => assert.equal(text(), k.scope + k.state.filling));
  }
  await show({ status: status({ state: 'filling', fill: { done: 0, total: 3 } }) }, ({ text }) => assert.ok(text().endsWith('도구 3개 가운데 0개를 채웠어요.')));
});

const filling = (done: number) => ({ status: status({ state: 'filling', fill: { done, total: 1206 } }) });
type Tick = (p: Shown) => Promise<void>;
/** 다시 읽는 간격은 시계 대신 시험이 넘긴다(`tick`). 짧게 줄여 시계로 돌리면 느린 장비에서는 화면을 다 그리기 전에 다음 것을 읽는다 */
async function polling(run: (tick: Tick) => Promise<void>) {
  const { setInterval: set, clearInterval: clear } = globalThis;
  const due = new Map<unknown, () => void>();
  globalThis.setInterval = ((f: () => void, ms?: number) => {
    if (ms !== EMBED_FILL_REFRESH_MS) return set(f, ms);
    const id = {};
    due.set(id, f);
    return id;
  }) as typeof setInterval;
  globalThis.clearInterval = ((id: Parameters<typeof clear>[0]) => { if (!due.delete(id)) clear(id); }) as typeof clearInterval;
  try {
    await run(async (p) => {
      for (const f of [...due.values()]) f();
      await p.settle();
    });
  } finally {
    Object.assign(globalThis, { setInterval: set, clearInterval: clear });
  }
}

test('채우는 동안만 진행을 다시 읽고, 모델 목록은 함께 읽지 않는다', () => polling(async (tick) => {
  await show([filling(64), filling(128), { status: status({}) }], async (p) => {
    assert.equal(p.reads(), 1);
    await tick(p);
    assert.equal(p.reads(), 2);
    assert.ok(p.text().includes('128개를 채웠어요'), p.text());
    await tick(p);
    await tick(p);
    assert.equal(p.reads(), 3, '채우기가 끝나면 그만 읽는다');
    assert.ok(p.text().startsWith(k.scope + k.state.ok));
    assert.equal(p.lists(), 2, '모델 목록 둘은 처음 한 번만 읽는다');
  });
}));

test('다시 읽기가 실패하면 옛 값이 채우는 중이어도 멈춘다', () => polling(async (tick) => {
  await show([filling(64), null, filling(128)], async (p) => {
    await tick(p);
    await tick(p);
    assert.equal(p.reads(), 2);
    assert.ok(p.text().includes('64개를 채웠어요'), '직전에 읽은 것은 남는다');
  });
}));

test('화면을 떠나거나 탭이 숨으면 다시 읽지 않는다', () => polling(async (tick) => {
  await show([filling(64)], async (p) => {
    act(() => focusManager.setFocused(false));
    await tick(p);
    assert.equal(p.reads(), 1, '숨은 탭');
    act(() => focusManager.setFocused(true));
    await p.settle();
    const back = p.reads();
    await tick(p);
    assert.equal(p.reads(), back + 1, '다시 보이면 이어 읽는다');
    p.leave();
    await tick(p);
    assert.equal(p.reads(), back + 1, '떠난 화면');
  }).finally(() => focusManager.setFocused(undefined));
}));

test('지난 시각까지 부르지 않는다고 적지 않는다', async () => {
  const past = inHours(-0.1);
  await show({ status: status({ state: 'blocked', reason: 'forbidden', until: past }) }, ({ text }) => assert.ok(text().includes(k.retry)));
  await show({ status: status({ state: 'budget_exhausted', until: past }) }, ({ text }) => assert.doesNotMatch(text(), /부터 다시 채울/));
  // 화면을 열어 둔 채 그 시각이 지나도 바뀐다
  await show({ status: status({ state: 'resting', reason: 'rate_limited', until: new Date(Date.now() + 400).toISOString() }) }, async ({ text, reads, wait }) => {
    assert.ok(text().startsWith(k.scope + k.state.resting), text());
    assert.match(text(), /까지 부르지 않아요/);
    await wait(500);
    assert.ok(text().startsWith(k.scope + k.state.failed), text());
    assert.doesNotMatch(text(), /까지 부르지 않아요/);
    assert.equal(reads(), 1);
  });
});

test('화면 낭독기에는 상태가 바뀔 때만 알린다', () => polling(async (tick) => {
  await show([filling(64), filling(128), { status: status({}) }], async (p) => {
    const region = p.line()!.querySelector('[role="status"]')!;
    assert.equal(region.textContent, k.scope + k.state.filling, '진행 숫자는 알림 밖에 있다');
    await tick(p);
    assert.equal(region.textContent, k.scope + k.state.filling, '숫자만 바뀌면 알리지 않는다');
    await tick(p);
    assert.ok(p.line()!.querySelector('[role="status"]') === region, '같은 자리에서 글만 바뀌어야 읽힌다');
    assert.equal(region.textContent, k.scope + k.state.ok);
  });
}));

test('모델 이름이 길어도 선택 칸은 카드의 반을 넘지 않고, 좁은 카드에서는 위아래로 쌓인다', async () => {
  await show({ status: status({}) }, () => {
    const card = document.querySelector('[data-embed-state]')!.closest('.rounded-lg')!;
    assert.ok(card.querySelector('select')!.parentElement!.classList.contains('@xl:max-w-1/2'));
    // 옆으로 놓는 기준은 창이 아니라 카드의 폭이다
    assert.ok(card.classList.contains('flex-col') && card.classList.contains('@xl:flex-row'));
    assert.ok(card.parentElement!.classList.contains('@container'));
  });
});
