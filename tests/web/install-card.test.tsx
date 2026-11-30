/**
 * 답변 속 설치 카드(components/install/install-card) — 실제 Markdown 컴포넌트로 그린다.
 * `/install/<계획 id>` 링크만 카드가 되고, 그 자리에서 확인하고 설치한다. 읽을 수 없으면 평범한 문구로 남는다.
 */
import { PLAN_ID, PLAN_ID_2, appliedPlan, connection, fail, fastPolling, mcp, mount, ok, readyPlan, skill, type View } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import ko from '../../apps/web/messages/ko.json';
import { Markdown } from '../../apps/web/components/chat/markdown';

const m = ko.install;
const PLANS = '/api/install/plans';
const LINK = `[설치 내용 확인](/install/${PLAN_ID})`;
const card = (v: View) => v.window.document.querySelector<HTMLElement>('[data-testid="install-card"]');
const dialog = (v: View) => v.window.document.querySelector<HTMLElement>('[role="dialog"]');

test('계획 링크는 카드 — 무엇이 몇 개인지 보이고, 대화상자에서 설치하면 카드가 결과로 바뀐다', async () => {
  const v = await mount(<Markdown content={`준비했습니다. ${LINK}`} />, {
    [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan({ components: [skill('a'), skill('b')] }) }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => ok({ plan: appliedPlan([connection()]) }),
  });
  try {
    assert.equal(card(v)!.dataset.status, 'ready');
    for (const s of ['acme-tools', '1.2.0', `${m.kinds.skill} 2`, m.mode.install]) assert.ok(card(v)!.textContent!.includes(s), s);
    assert.equal(dialog(v), null, '저절로 열리지 않는다');

    await v.click(v.button(m.card.review.install));
    assert.ok(dialog(v)!.textContent!.includes('a 설명'), '확인 화면');
    assert.equal(v.calls.filter((c) => c.method === 'GET').length, 1, '읽은 계획을 다시 읽지 않는다');
    await v.click(v.button(m.apply.install));
    assert.ok(dialog(v)!.textContent!.includes(m.done.install.replace('{name}', 'acme-tools')), '결과가 그 자리에 남는다');
    assert.equal(card(v)!.dataset.status, 'applied');
    assert.ok(card(v)!.textContent!.includes(m.connection.state.connected));

    await v.click(v.button(m.close));
    assert.equal(dialog(v), null);
    await v.click(v.button(m.card.showResult));
    assert.ok(dialog(v)!.textContent!.includes(m.done.install.replace('{name}', 'acme-tools')));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('카드는 고른 것만 세고, 버튼은 계획이 하는 일을 말한다', async () => {
  const components = [skill('a'), skill('b', { selected: false }), skill('c', { blocked: { code: 'X', message: 'x' } }), mcp('search', { selected: false })];
  for (const mode of ['install', 'update', 'current'] as const) {
    const v = await mount(<Markdown content={LINK} />, { [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan({ mode, components }) }) });
    try {
      assert.ok(v.button(m.card.review[mode]), mode);
      assert.ok(card(v)!.textContent!.includes(`${m.mode[mode]} · ${m.kinds.skill} 1`), card(v)!.textContent!);
      assert.ok(!card(v)!.textContent!.includes(m.kinds.mcp), '고르지 않은 종류는 적지 않는다');
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('같은 판이어도 설치된 내용이 원본과 다르면 카드가 그렇게 말하고, 다른 것만 센다', async () => {
  const components = [skill('a', { change: 'same' }), skill('b', { change: 'changed' }), skill('c', { change: 'changed', selected: false })];
  const v = await mount(<Markdown content={LINK} />, { [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan({ mode: 'current', components }) }) });
  try {
    assert.ok(card(v)!.textContent!.includes(`${m.mode.differs} · ${m.kinds.skill} 1`), card(v)!.textContent!);
    await v.click(v.button(m.card.review.differs));
    for (const s of [m.mode.differs, m.currentChangedNote]) assert.ok(dialog(v)!.textContent!.includes(s), s);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('취소해도 채팅이 만든 계획은 남아 다시 열 수 있다', async () => {
  const v = await mount(<Markdown content={LINK} />, { [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan() }) });
  try {
    await v.click(v.button(m.card.review.install));
    await v.click(v.button(m.cancel));
    assert.equal(dialog(v), null);
    assert.ok(!v.calls.some((c) => c.method === 'DELETE'));
    await v.click(v.button(m.card.review.install));
    assert.ok(dialog(v));
  } finally { await v.cleanup(); }
});

test('이미 설치된 카드는 연결될 때까지 상태를 따라간다', async () => {
  const restore = fastPolling(50);
  let reads = 0;
  const v = await mount(<Markdown content={LINK} />, {
    [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: appliedPlan([connection({ state: ++reads < 3 ? 'connecting' : 'connected' })]) }),
  });
  try {
    await v.until(() => card(v)!.textContent!.includes(m.connection.state.connected), '연결됨');
    await v.settle(40);
    assert.equal(reads, 3);
  } finally { await v.cleanup(); restore(); }
});

test('답변이 흘러나오는 동안에도 카드는 한 번만 읽고 열린 대화상자를 지킨다', async () => {
  const routes = { [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan() }) };
  const v = await mount(<Markdown content={`[설치](/install/${PLAN_ID.slice(0, 20)}`} />, routes);
  try {
    assert.equal(v.calls.length, 0, '덜 온 링크는 카드가 아니다');
    await v.rerender(<Markdown content={LINK} />);
    await v.click(v.button(m.card.review.install));
    const key = v.window.document.querySelector<HTMLInputElement>('input[type="password"]')!;
    await v.type(key, 'typed');
    await v.rerender(<Markdown content={`${LINK} 이어서`} />);
    await v.rerender(<Markdown content={`${LINK} 이어서 더 많은 글자`} />);
    assert.equal(v.window.document.querySelector<HTMLInputElement>('input[type="password"]')!.value, 'typed');
    assert.equal(v.calls.length, 1);
  } finally { await v.cleanup(); }
});

test('같은 자리의 답변이 다른 계획으로 바뀌면 앞 계획을 남기지 않는다', async () => {
  const second = readyPlan({ id: PLAN_ID_2, extension: { name: 'other-kit', version: '0.0.0', description: '' }, components: [skill('b')] });
  let release = () => {};
  const v = await mount(<Markdown content={LINK} />, {
    [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan() }),
    [`GET ${PLANS}/${PLAN_ID_2}`]: () => new Promise<Response>((r) => { release = () => r(ok({ plan: second })); }),
  });
  try {
    await v.click(v.button(m.card.review.install));
    assert.ok(dialog(v));
    await v.rerender(<Markdown content={LINK.replace(PLAN_ID, PLAN_ID_2)} />);
    assert.deepEqual([card(v), dialog(v)], [null, null], '다음 계획을 읽는 동안 앞 계획을 설치할 수 없다');
    release();
    await v.settle();
    assert.ok(card(v)!.textContent!.includes('other-kit'));
    assert.ok(!card(v)!.textContent!.includes('0.0.0'), '버전을 적지 않은 원본');
  } finally { await v.cleanup(); }
});

for (const [status, code] of [[404, 'INSTALL_PLAN_NOT_FOUND'], [403, 'FORBIDDEN'], [401, 'UNAUTHORIZED']] as const) {
  test(`${status}: 남의 계획·지워진 계획·로그인 전이면 평범한 문구다(로그인 화면으로 보내지 않는다)`, async () => {
    const v = await mount(<Markdown content={LINK} />, { [`GET ${PLANS}/${PLAN_ID}`]: () => fail(status, code, 'x') }, { url: 'http://localhost/chat' });
    try {
      assert.equal(v.text(), '설치 내용 확인');
      assert.equal(card(v), null);
      assert.equal(v.window.document.querySelector('a'), null);
      assert.equal(v.navigations(), 0);
    } finally { await v.cleanup(); }
  });
}

test('만료된 계획은 만료라고 알리고, 일시 오류면 링크로 남긴다', async () => {
  const v = await mount(<Markdown content={LINK} />, { [`GET ${PLANS}/${PLAN_ID}`]: () => fail(410, 'INSTALL_PLAN_EXPIRED', 'x') });
  try { assert.ok(v.text().includes(m.card.expired)); } finally { await v.cleanup(); }
  const w = await mount(<Markdown content={LINK} />, { [`GET ${PLANS}/${PLAN_ID}`]: () => fail(500, 'X', 'x') });
  try { assert.equal(w.window.document.querySelector('a')!.getAttribute('href'), `/install/${PLAN_ID}`); } finally { await w.cleanup(); }
});

test('다른 사이트의 같은 모양 주소와 다른 경로는 카드가 아니라 보통 링크다', async () => {
  const other = [`https://evil.test/install/${PLAN_ID}`, '/install', '/install/latest', `/agent-tasks/${PLAN_ID}`];
  const v = await mount(<Markdown content={other.map((u) => `[x](${u})`).join('\n\n')} />);
  try {
    assert.equal(v.calls.length, 0);
    assert.deepEqual([...v.window.document.querySelectorAll('a')].map((a) => a.getAttribute('href')), other);
  } finally { await v.cleanup(); }
  // 같은 출처의 절대 주소는 카드
  const w = await mount(<Markdown content={`[x](http://localhost/install/${PLAN_ID})`} />, { [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan() }) });
  try { assert.ok(card(w)); } finally { await w.cleanup(); }
});
