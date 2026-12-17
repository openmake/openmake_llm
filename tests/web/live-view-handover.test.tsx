/**
 * 실시간 작업 화면 — 공유 브라우저를 사용자가 넘겨받는 중·조작 중이면(live 응답 browserControl handing_over·user)
 * 남아 있던 화면을 치우고 "넘겨받는 동안 화면을 숨긴다"고 안내한다(규격 7절). 필드가 없으면(이전 서버) 예전 그대로.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveView } from '../../apps/web/components/agent-tasks/live-view';
import { LIVE_VIEW_POLL_MS } from '../../apps/web/lib/constants/ui-limits';
import { advance, lv, settle, setup, useFakeClock } from './browser-takeover-test-helpers';

const LIVE = '/api/agent-tasks/t1/live';

test('browserControl 이 user·handing_over 면 남은 화면을 치우고 넘겨받기 안내, 필드가 없으면 예전 그대로', async () => {
  const restore = useFakeClock();
  const frame = { image: 'aGk=', url: 'https://example.com/a', title: 'Example', at: 100 };
  let reply: Record<string, unknown> = { eligible: true, status: 'running', browser: frame, terminal: null, browserControl: 'agent' };
  const env = setup((c) => (c.pathname === LIVE ? reply : {}), { visible: true });
  const lives = () => env.calls.filter((c) => c.pathname === LIVE);
  const img = () => document.querySelector('section img');
  try {
    await env.render(<LiveView taskId="t1" status="running" />);
    await settle();
    assert.ok(img(), 'agent 면 화면을 보인다');

    // 화면 정보가 함께 와도(unchanged — 갖고 있던 이미지를 쓰라는 뜻) 넘겨받은 동안엔 보이지 않는다
    reply = { eligible: true, status: 'running', browser: { ...frame, image: null, unchanged: true }, terminal: null, browserControl: 'user' };
    await advance(LIVE_VIEW_POLL_MS);
    // 요소를 assert 값으로 넘기지 않는다 — 실패하면 JSDOM 요소를 통째로 inspect 하느라 수십 초 멈춘다
    assert.ok(!img(), '남아 있던 화면을 치운다');
    assert.match(document.body.textContent!, new RegExp(lv.handedOver));
    assert.doesNotMatch(document.body.textContent!, new RegExp(lv.noFrame), '"아직 브라우저를 쓰지 않았어요"가 아니다');

    reply = { ...reply, browser: null, browserControl: 'handing_over' };
    await advance(LIVE_VIEW_POLL_MS);
    assert.match(document.body.textContent!, new RegExp(lv.handedOver), '인계 대기 중에도 같은 안내');

    reply = { eligible: true, status: 'running', browser: frame, terminal: null, browserControl: 'agent' };
    await advance(LIVE_VIEW_POLL_MS);
    assert.equal(lives().at(-1)?.search, '', '돌려받은 뒤 첫 조회는 frameAt 없이 새 화면을 받는다');
    assert.ok(img(), '돌려받으면 다시 보인다');

    reply = { eligible: true, status: 'running', browser: null, terminal: null };
    await advance(LIVE_VIEW_POLL_MS);
    assert.match(document.body.textContent!, new RegExp(lv.noFrame), 'browserControl 이 없으면(이전 서버) 예전 안내');
    assert.doesNotMatch(document.body.textContent!, new RegExp(lv.handedOver));
  } finally {
    await env.cleanup();
    restore();
  }
});

test('넘겨받은 동안엔 터미널 출력이 더 최근이어도 화면 탭에 안내를 둔다', async () => {
  const restore = useFakeClock();
  const terminal = { command: 'ls', output: 'a.txt', truncatedHead: false, startedAt: 200, endedAt: 210, exitCode: 0 };
  const env = setup((c) => (c.pathname === LIVE
    ? { eligible: true, status: 'running', browser: null, terminal, browserControl: 'user' }
    : {}), { visible: true });
  try {
    await env.render(<LiveView taskId="t1" status="running" />);
    await settle();
    const selected = document.querySelector('[role="tab"][aria-selected="true"]');
    assert.equal(selected?.textContent, lv.tabScreen);
    assert.match(document.body.textContent!, new RegExp(lv.handedOver));
  } finally {
    await env.cleanup();
    restore();
  }
});
