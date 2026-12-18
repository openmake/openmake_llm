/**
 * 공유 샌드박스 브라우저 1단계 웹 보완 — 넘겨받은 브라우저의 입력 줄(순서)과 돌려주기 전 남은 입력.
 * - 입력은 한 줄로: 앞 요청이 끝난 뒤 다음을 보내고, 기다리는 동안 친 글자는 합친다.
 *   실패·409 면 남은 입력을 버리고, 세대가 바뀌거나 창이 닫혀도 버린다.
 * - 돌려주기는 남은 입력이 끝난 뒤에 보낸다. 실패로 버려진 입력이 있으면 돌려주지 않고 알린다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { BrowserTakeover } from '../../apps/web/components/agent-tasks/browser-takeover';
import { BROWSER_TAKEOVER_POLL_MS, BROWSER_TAKEOVER_SCROLL_FLUSH_MS } from '../../apps/web/lib/constants/ui-limits';
import {
  SESSION, advance, byText, click, conflict, deferred, dialog, posts, pressKey, screenshot, settle, setup, status, tk,
  useFakeClock, type Call,
} from './browser-takeover-test-helpers';

const INPUT = `${SESSION}/input`;
const RELEASE = `${SESSION}/release`;
type InputReply = { ok: boolean; error?: string } | Response;

/**
 * 넘겨받은(user) 세션 하나 — 입력 응답은 미뤄 두고 시험이 하나씩 푼다(늦게 끝나는 요청).
 * getStatus 로 GET 응답(세대 바꾸기)을, shotEpoch 로 스크린샷의 세대를 바꿀 수 있다.
 */
function userSession(epoch: number) {
  const pending: Array<(reply: InputReply) => void> = [];
  const state = { status: status('user', epoch), shotEpoch: epoch, noImage: false };
  const env = setup((c: Call) => {
    if (c.pathname === SESSION && c.method === 'GET') return state.status;
    if (c.pathname === SESSION && c.method === 'POST') return Response.json({ success: true, data: state.status }, { status: 201 });
    if (c.pathname === `${SESSION}/screenshot`) return state.noImage ? { ...screenshot(state.shotEpoch), image: null } : screenshot(state.shotEpoch);
    if (c.pathname === INPUT) {
      const d = deferred<InputReply>();
      pending.push(d.resolve);
      return d.promise;
    }
    if (c.pathname === RELEASE) { state.status = status('agent', epoch); return { released: true, answer: 'none', resumed: false }; }
    return {};
  });
  /** 가장 먼저 걸린 입력 요청 하나를 푼다 */
  const reply = async (r: InputReply = { ok: true }) => {
    const next = pending.shift();
    assert.ok(next, '기다리는 입력 요청이 있다');
    next(r);
    await settle();
  };
  const open = async () => {
    await env.render(<BrowserTakeover taskId="t1" status="running" />);
    await settle();
    await click(byText(tk.reopen) ?? byText(tk.start));
    assert.equal(dialog()?.dataset.takeoverPhase, 'user');
  };
  const inputs = () => posts(env.calls, INPUT).map((c) => c.body);
  return { env, state, pending, reply, open, inputs };
}

test('빠르게 친 입력은 한 줄로 — 앞 요청이 끝난 뒤 다음을 보내고, 기다리는 동안 친 글자는 합친다', async () => {
  const restore = useFakeClock();
  const s = userSession(3);
  try {
    await s.open();
    await pressKey('a');
    await settle();
    await pressKey('b');
    await pressKey('c');
    await pressKey('Enter');
    await pressKey('d');
    await settle();
    assert.equal(s.inputs().length, 1, '첫 요청이 끝나기 전에는 다음 입력을 보내지 않는다');
    assert.deepEqual(s.inputs()[0], { op: 'type', text: 'a', epoch: 3 });

    await s.reply();
    assert.deepEqual(s.inputs()[1], { op: 'type', text: 'bc', epoch: 3 }, '기다리는 동안 이어 친 글자는 하나로');
    assert.equal(s.inputs().length, 2);
    await s.reply();
    assert.deepEqual(s.inputs()[2], { op: 'key', key: 'Enter', epoch: 3 }, '키는 순서 그대로 따로');
    await s.reply();
    assert.deepEqual(s.inputs()[3], { op: 'type', text: 'd', epoch: 3 }, 'Enter 뒤 글자는 Enter 와 합치지 않는다');
    await s.reply();
    assert.deepEqual(s.inputs().map((b) => b?.op === 'type' ? b.text : b?.key), ['a', 'bc', 'Enter', 'd'], '서버에 닿는 순서 = 친 순서');
  } finally {
    await s.env.cleanup();
    restore();
  }
});

test('입력이 실패하면 줄에 남은 입력을 버리고 무엇을 버렸는지 알린다 — 그 뒤 새 입력은 다시 보낸다', async () => {
  const restore = useFakeClock();
  const s = userSession(3);
  try {
    await s.open();
    await pressKey('a');
    await settle();
    await pressKey('b');
    await pressKey('Enter');
    await settle();
    await s.reply({ ok: false, error: 'boom' });
    assert.equal(s.inputs().length, 1, '실패한 뒤 남은 입력(b·Enter)은 보내지 않는다');
    const alert = dialog()!.querySelector('[role="alert"]')!;
    assert.match(alert.textContent!, /boom/);
    assert.match(alert.textContent!, new RegExp(tk.inputDropped.replace('{count}', '2')));

    await pressKey('z');
    await settle();
    assert.deepEqual(s.inputs()[1], { op: 'type', text: 'z', epoch: 3 }, '실패 뒤에 친 입력은 다시 보낸다');
    await s.reply();
  } finally {
    await s.env.cleanup();
    restore();
  }
});

test('입력이 409 면 남은 입력을 버리고 상태를 다시 묻는다 — 다음 입력은 새 세대로', async () => {
  const restore = useFakeClock();
  const s = userSession(3);
  try {
    await s.open();
    await pressKey('a');
    await settle();
    await pressKey('b');
    await settle();
    s.state.status = status('user', 4);
    s.state.shotEpoch = 4;
    const gets = () => s.env.calls.filter((c) => c.method === 'GET' && c.pathname === SESSION).length;
    const before = gets();
    await s.reply(conflict());
    assert.equal(s.inputs().length, 1, '409 뒤 남은 입력(b)은 보내지 않는다');
    assert.equal(gets(), before + 1, '상태를 다시 묻는다');
    assert.equal(dialog()?.dataset.takeoverPhase, 'user');

    await pressKey('c');
    await settle();
    assert.deepEqual(s.inputs()[1], { op: 'type', text: 'c', epoch: 4 });
    await s.reply();
  } finally {
    await s.env.cleanup();
    restore();
  }
});

test('세대가 바뀌면 줄에 남은 입력을 버리고, 보내던 요청의 결과도 무시한다', async () => {
  const restore = useFakeClock();
  const s = userSession(3);
  try {
    await s.open();
    await pressKey('a');
    await settle();
    await pressKey('b');
    await settle();
    // 다른 창에서 다시 열어 세대가 4 가 됐다 — 스크린샷이 어긋나 창이 상태를 다시 묻는다
    s.state.status = status('user', 4);
    s.state.shotEpoch = 4;
    await advance(BROWSER_TAKEOVER_POLL_MS);
    await s.reply();
    assert.equal(s.inputs().length, 1, '세대 3 에 친 b 는 세대 4 로 보내지 않는다');
    await pressKey('c');
    await settle();
    assert.deepEqual(s.inputs()[1], { op: 'type', text: 'c', epoch: 4 });
    await s.reply();
  } finally {
    await s.env.cleanup();
    restore();
  }
});

/** 조작 화면에 휠을 굴린다 */
async function wheel(deltaY: number) {
  const screen = document.querySelector<HTMLElement>('[role="application"]');
  assert.ok(screen, '조작 화면이 있다');
  await act(async () => { screen.dispatchEvent(new window.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true })); });
}

test('굴린 휠은 뒤에 친 입력보다 먼저 보낸다 — 모으는 시간 안에 클릭·키를 눌러도 순서가 뒤집히지 않는다', async () => {
  const restore = useFakeClock();
  const s = userSession(3);
  try {
    await s.open();
    await wheel(120);
    await pressKey('a');
    await settle();
    assert.deepEqual(s.inputs()[0], { op: 'scroll', dy: 120, epoch: 3 }, '스크롤이 먼저');
    await s.reply();
    assert.deepEqual(s.inputs()[1], { op: 'type', text: 'a', epoch: 3 });
    await s.reply();
    await advance(BROWSER_TAKEOVER_SCROLL_FLUSH_MS);
    assert.equal(s.inputs().length, 2, '이미 보낸 스크롤을 타이머가 다시 보내지 않는다');
  } finally {
    await s.env.cleanup();
    restore();
  }
});

test('세대가 바뀌면 모아 두던 휠도 버리고, 새 세대의 화면을 받기 전에는 화면 입력을 받지 않는다', async () => {
  const restore = useFakeClock();
  const s = userSession(3);
  try {
    await s.open();
    // 다음 폴링 바로 앞에서 휠을 굴린다 — 모으는 시간(150ms) 안에 세대가 바뀐다
    await advance(BROWSER_TAKEOVER_POLL_MS - 50);
    await wheel(200);
    // 다른 창에서 다시 열어 세대가 4 — 새 세대의 화면은 아직 오지 않는다(이미지 없는 캡처)
    s.state.status = status('user', 4);
    s.state.shotEpoch = 4;
    s.state.noImage = true;
    await advance(50);
    await advance(BROWSER_TAKEOVER_SCROLL_FLUSH_MS);
    assert.equal(s.inputs().length, 0, '세대 3 에 굴린 휠을 세대 4 로 보내지 않는다');
    assert.equal(document.querySelector('[role="application"] img'), null, '이전 세대 화면을 지웠다');
    await pressKey('x');
    await wheel(50);
    await settle();
    assert.equal(s.inputs().length, 0, '새 화면이 오기 전 키·휠은 받지 않는다');

    s.state.noImage = false;
    await advance(BROWSER_TAKEOVER_POLL_MS);
    assert.ok(document.querySelector('[role="application"] img'), '새 세대의 화면');
    await pressKey('y');
    await settle();
    assert.deepEqual(s.inputs(), [{ op: 'type', text: 'y', epoch: 4 }]);
    await s.reply();
  } finally {
    await s.env.cleanup();
    restore();
  }
});

test('창을 닫으면(숨기기) 줄에 남은 입력을 버린다', async () => {
  const restore = useFakeClock();
  const s = userSession(3);
  try {
    await s.open();
    await pressKey('a');
    await settle();
    await pressKey('b');
    await settle();
    await click(byText(tk.hide));
    assert.ok(!dialog());
    await s.reply();
    assert.equal(s.inputs().length, 1, '닫힌 창의 남은 입력은 보내지 않는다');
  } finally {
    await s.env.cleanup();
    restore();
  }
});

test('돌려주기는 줄에 남은 입력이 끝난 뒤에 보낸다 — 마지막에 친 글자가 빠지지 않는다', async () => {
  const restore = useFakeClock();
  const s = userSession(3);
  try {
    await s.open();
    await pressKey('a');
    await settle();
    await pressKey('b');
    await settle();
    await click(byText(tk.release));
    assert.equal(posts(s.env.calls, RELEASE).length, 0, '입력이 끝나기 전에는 돌려주지 않는다');
    await pressKey('x');
    await settle();

    await s.reply();
    assert.equal(posts(s.env.calls, RELEASE).length, 0, '줄에 b 가 남아 있다');
    await s.reply();
    assert.deepEqual(s.inputs().map((b) => b?.text), ['a', 'b'], '돌려주기를 누른 뒤 친 x 는 받지 않는다');
    assert.deepEqual(posts(s.env.calls, RELEASE).at(-1)?.body, { epoch: 3 });
    const order = s.env.calls.filter((c) => c.method === 'POST' && (c.pathname === INPUT || c.pathname === RELEASE)).map((c) => c.pathname);
    assert.deepEqual(order, [INPUT, INPUT, RELEASE], '입력 → 돌려주기 순서');
    assert.ok(!dialog());
  } finally {
    await s.env.cleanup();
    restore();
  }
});

test('돌려주기 전 남은 입력이 실패하면 돌려주지 않고 알린다 — 다시 누르면 돌려준다', async () => {
  const restore = useFakeClock();
  const s = userSession(3);
  try {
    await s.open();
    await pressKey('a');
    await settle();
    await pressKey('b');
    await settle();
    await click(byText(tk.release));
    await s.reply({ ok: false, error: 'boom' });
    assert.equal(posts(s.env.calls, RELEASE).length, 0, '실패로 b 가 버려졌으니 돌려주지 않는다');
    assert.equal(s.inputs().length, 1);
    assert.equal(dialog()?.dataset.takeoverPhase, 'user', '창은 그대로');
    assert.match(dialog()!.textContent!, new RegExp(tk.releaseHeld));

    await click(byText(tk.release));
    assert.deepEqual(posts(s.env.calls, RELEASE).at(-1)?.body, { epoch: 3 }, '확인한 뒤 다시 누르면 돌려준다');
    assert.ok(!dialog());
  } finally {
    await s.env.cleanup();
    restore();
  }
});
