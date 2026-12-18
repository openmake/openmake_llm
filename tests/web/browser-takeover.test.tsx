/**
 * 공유 샌드박스 브라우저 1단계 웹 — 넘겨받기 창(대기·조작·돌려주기)과 질문 카드의 "브라우저 열기".
 * 규격: openmake_llm-docs proposals/2026-12-17-shared-sandbox-browser-contract.md 2·3·4·9절.
 * 분기는 control 로 한다 · 모든 요청에 세대(epoch) · 409 면 상태 다시 조회 · 답변만 실패하면 다시 보내기.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { BrowserTakeover } from '../../apps/web/components/agent-tasks/browser-takeover';
import { StepApprovals } from '../../apps/web/components/agent-tasks/step-approvals';
import { TaskApprovals } from '../../apps/web/components/approvals/task-approvals';
import { BROWSER_HANDOVER_FORCE_AFTER_MS, BROWSER_HANDOVER_POLL_MS } from '../../apps/web/lib/constants/ui-limits';
import messages from '../../apps/web/messages/ko.json';
import { confirmButtonOf, confirmDialogOf, readConfirm } from './confirm-test-helpers';
import {
  SESSION, advance, byText, click, dialog, posts, screenshot, settle, setup, status, tk, typeInto, useFakeClock, type Call,
} from './browser-takeover-test-helpers';

test('넘겨받기: 202 handing_over 대기("현재 동작을 마치는 중") → user 조작 → 돌려주기, 입력과 반환에 세대를 싣는다', async () => {
  const restore = useFakeClock();
  let server = status('agent', 1);
  const env = setup((c) => {
    if (c.pathname === SESSION && c.method === 'GET') return server;
    if (c.pathname === SESSION && c.method === 'POST') {
      server = status('handing_over', 2);
      return Response.json({ success: true, data: server }, { status: 202 });
    }
    if (c.pathname === `${SESSION}/screenshot`) return screenshot(2);
    if (c.pathname === `${SESSION}/input`) return { ok: true };
    if (c.pathname === `${SESSION}/release`) { server = status('agent', 2); return { released: true, answer: 'none', resumed: false }; }
    return {};
  });
  try {
    await env.render(<BrowserTakeover taskId="t1" status="running" />);
    await settle();
    await click(byText(tk.start));
    assert.equal(dialog()?.dataset.takeoverPhase, 'handing_over', '202 뒤 active:false 는 끝난 것이 아니다 — 대기 창');
    assert.match(dialog()!.textContent!, new RegExp(tk.handingOverTitle));
    assert.ok(byText(tk.cancel), '대기 중 취소');
    assert.ok(!byText(tk.forceReopen), '20초 전에는 "중단하고 다시 열기"가 없다');

    server = status('user', 2);
    await advance(BROWSER_HANDOVER_POLL_MS);
    assert.equal(dialog()?.dataset.takeoverPhase, 'user', '1초 폴링으로 user 를 보고 조작 화면으로');
    assert.match(dialog()!.textContent!, new RegExp(tk.recordNotice), '돌려주기 옆 기록 고지');
    assert.ok(!byText(tk.complete), '질문에서 열지 않았으면 "돌려주기"만');

    const screen = document.querySelector<HTMLElement>('[role="application"]')!;
    await act(async () => { screen.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })); });
    await settle();
    assert.deepEqual(posts(env.calls, `${SESSION}/input`).at(-1)?.body, { op: 'type', text: 'a', epoch: 2 });

    await click(byText(tk.release));
    assert.deepEqual(posts(env.calls, `${SESSION}/release`).at(-1)?.body, { epoch: 2 });
    assert.ok(!dialog(), '돌려주면 창을 닫는다');
    assert.match(document.body.textContent!, new RegExp(tk.released));
  } finally {
    await env.cleanup();
    restore();
  }
});

test('카드는 control 로 분기한다 — active:false 여도 handing_over 면 "넘겨받는 중", user 면 "넘겨받은 브라우저 열기"', async () => {
  let server = status('handing_over', 4);
  const env = setup((c) => (c.pathname === SESSION ? server : {}));
  try {
    await env.render(<BrowserTakeover taskId="t1" status="running" />);
    await settle();
    assert.ok(byText(tk.reopenHandingOver));
    assert.ok(!byText(tk.start));
    server = status('user', 4);
    await env.render(<BrowserTakeover taskId="t1" status="paused" />);
    await settle();
    assert.ok(byText(tk.reopen));
  } finally {
    await env.cleanup();
  }
});

test('대기 중 취소는 세대만 실은 돌려주기 — 답하지 않고 "취소했어요"', async () => {
  let server = status('handing_over', 5);
  const env = setup((c) => {
    if (c.pathname === `${SESSION}/release`) { server = status('agent', 5); return { released: true, answer: 'none', resumed: false }; }
    if (c.pathname === SESSION) return server;
    return {};
  });
  try {
    await env.render(<BrowserTakeover taskId="t1" status="running" />);
    await settle();
    await click(byText(tk.reopenHandingOver));
    await click(byText(tk.cancel));
    assert.deepEqual(posts(env.calls, `${SESSION}/release`).at(-1)?.body, { epoch: 5 });
    assert.ok(!dialog());
    assert.match(document.body.textContent!, new RegExp(tk.cancelled));
  } finally {
    await env.cleanup();
  }
});

test('20초가 지나면 "중단하고 다시 열기" — 확인창 뒤 force+epoch, 다시 열렸으면 복원 안내', async () => {
  const restore = useFakeClock();
  let server = status('handing_over', 6);
  const env = setup((c) => {
    if (c.pathname === SESSION && c.method === 'POST') { server = status('user', 6, { restored: true }); return server; }
    if (c.pathname === SESSION) return server;
    if (c.pathname === `${SESSION}/screenshot`) return screenshot(6);
    return {};
  });
  try {
    await env.render(<BrowserTakeover taskId="t1" status="running" />);
    await settle();
    await click(byText(tk.reopenHandingOver));
    await advance(BROWSER_HANDOVER_FORCE_AFTER_MS - BROWSER_HANDOVER_POLL_MS);
    assert.ok(!byText(tk.forceReopen), '상한 전에는 없다');
    await advance(BROWSER_HANDOVER_POLL_MS);
    await click(byText(tk.forceReopen));
    const confirm = confirmDialogOf(window);
    assert.ok(confirm, '확인창을 먼저 묻는다');
    const shown = readConfirm(confirm);
    assert.equal(shown.message, tk.forceConfirmBody, '작성 중인 내용이 사라지고 진행 중이던 동작의 결과를 알 수 없음');
    assert.equal(shown.tone, 'danger');
    assert.equal(posts(env.calls, SESSION).length, 0, '확인 전에는 보내지 않는다');
    await click(confirmButtonOf(confirm, 'confirm'));
    assert.deepEqual(posts(env.calls, SESSION).at(-1)?.body, { force: true, epoch: 6 });
    assert.equal(dialog()?.dataset.takeoverPhase, 'user');
    assert.match(dialog()!.textContent!, new RegExp(tk.restored), 'restored 안내');
  } finally {
    await env.cleanup();
    restore();
  }
});

test('조작 중 입력이 409 면 상태를 다시 묻고 새 세대로 이어 간다', async () => {
  let server = status('user', 7);
  let conflictOnce = true;
  const env = setup((c) => {
    if (c.pathname === `${SESSION}/input`) {
      if (conflictOnce) { conflictOnce = false; server = status('user', 8); return Response.json({ success: false, error: { code: 'CONFLICT', message: 'epoch' } }, { status: 409 }); }
      return { ok: true };
    }
    if (c.pathname === `${SESSION}/screenshot`) return screenshot(server.epoch);
    if (c.pathname === SESSION) return server;
    return {};
  });
  try {
    await env.render(<BrowserTakeover taskId="t1" status="running" />);
    await settle();
    await click(byText(tk.reopen));
    const gets = () => env.calls.filter((c) => c.method === 'GET' && c.pathname === SESSION).length;
    const before = gets();
    await click(document.querySelector(`button[aria-label="${tk.back}"]`));
    assert.deepEqual(posts(env.calls, `${SESSION}/input`).at(-1)?.body, { op: 'back', epoch: 7 });
    assert.equal(gets(), before + 1, '409 → GET 으로 다시 조회');
    assert.match(dialog()!.textContent!, new RegExp(tk.stateChanged));
    await click(document.querySelector(`button[aria-label="${tk.back}"]`));
    assert.deepEqual(posts(env.calls, `${SESSION}/input`).at(-1)?.body, { op: 'back', epoch: 8 }, '다시 조회한 세대를 싣는다');
  } finally {
    await env.cleanup();
  }
});

/** 질문 카드 — ask_human 에 handoff:'browser' */
const handoffItem = { approvalId: 'ap-9', taskId: 't1', toolName: 'ask_human', args: { question: '사이트에 로그인해 주세요', handoff: 'browser' } };
const plainItem = { approvalId: 'ap-8', taskId: 't1', toolName: 'ask_human', args: { question: '계속할까요?' } };

function questionServer(release: (call: Call) => unknown) {
  let server = status('agent', 9);
  return (c: Call) => {
    if (c.pathname === SESSION && c.method === 'POST') { server = status('user', 10); return Response.json({ success: true, data: server }, { status: 201 }); }
    if (c.pathname === SESSION) return server;
    if (c.pathname === `${SESSION}/screenshot`) return screenshot(10);
    if (c.pathname === `${SESSION}/release`) { server = status('agent', 10); return release(c); }
    return {};
  };
}

test('handoff 질문 카드(작업 상세)에만 "브라우저 열기" — 완료하고 돌려주기는 비운 답 칸에 로케일 기본 문장을 보낸다', async () => {
  const env = setup(questionServer(() => ({ released: true, answer: 'answered', resumed: true })));
  let done = 0;
  try {
    await env.render(<StepApprovals items={[handoffItem, plainItem]} onDone={() => { done++; }} />);
    await settle();
    const cards = [...document.querySelectorAll('section')];
    assert.equal(cards[0].querySelectorAll('[data-browser-handoff]').length, 1, 'handoff 질문에는 브라우저 열기');
    assert.equal(cards[1].querySelectorAll('[data-browser-handoff]').length, 0, '보통 질문에는 없다');

    await click(cards[0].querySelector('[data-browser-handoff]'));
    assert.equal(dialog()?.dataset.takeoverPhase, 'user');
    assert.ok(byText(tk.complete) && byText(tk.release), '질문에서 열면 "완료하고 돌려주기"·"돌려주기"');
    assert.match(dialog()!.textContent!, /사이트에 로그인해 주세요/, '무엇에 답하는지 질문을 보인다');
    assert.match(dialog()!.textContent!, new RegExp(tk.recordNotice));

    await click(byText(tk.complete));
    assert.deepEqual(posts(env.calls, `${SESSION}/release`).at(-1)?.body, { epoch: 10, approvalId: 'ap-9', text: tk.defaultAnswer });
    assert.ok(!dialog());
    assert.equal(env.toasts.at(-1)?.message, tk.answered);
    assert.equal(done, 1, '닫힌 뒤 승인 목록을 다시 읽는다');
  } finally {
    await env.cleanup();
  }
});

test('답변만 실패하면 "반환 완료, 답변 미완료"와 다시 보내기 — 같은 세대·같은 답을 다시 보낸다', async () => {
  const answers = ['failed', 'answered'];
  const env = setup(questionServer(() => ({ released: true, answer: answers.shift(), resumed: false })));
  try {
    await env.render(<StepApprovals items={[handoffItem]} onDone={() => {}} />);
    await settle();
    await click(document.querySelector('[data-browser-handoff]'));
    await typeInto(document.querySelector<HTMLInputElement>(`input[aria-label="${tk.answerLabel}"]`)!, '로그인 끝났어요');
    await click(byText(tk.complete));
    assert.equal(dialog()?.dataset.takeoverPhase, 'answer_failed');
    assert.match(dialog()!.textContent!, new RegExp(tk.answerFailedTitle));
    await click(byText(tk.resend));
    const sent = posts(env.calls, `${SESSION}/release`).map((c) => c.body);
    assert.deepEqual(sent, [
      { epoch: 10, approvalId: 'ap-9', text: '로그인 끝났어요' },
      { epoch: 10, approvalId: 'ap-9', text: '로그인 끝났어요' },
    ]);
    assert.ok(!dialog());
    assert.equal(env.toasts.at(-1)?.message, tk.answered);
  } finally {
    await env.cleanup();
  }
});

test('질문에서 연 창을 숨겼다가 옆 카드로 다시 열어도, 답만 실패하면 제어가 돌아간 뒤에도 다시 보내기 화면이 남는다', async () => {
  const answers = ['failed', 'answered'];
  const env = setup(questionServer(() => ({ released: true, answer: answers.shift(), resumed: false })));
  try {
    await env.render(<><StepApprovals items={[handoffItem]} onDone={() => {}} /><BrowserTakeover taskId="t1" status="running" /></>);
    await settle();
    await click(document.querySelector('[data-browser-handoff]'));
    assert.equal(dialog()?.dataset.takeoverPhase, 'user');
    await click(byText(tk.hide));
    assert.ok(!dialog(), '숨겼다');
    await click(byText(tk.reopen));
    assert.equal(dialog()?.dataset.takeoverPhase, 'user', '옆 카드에서 같은 질문의 창으로 다시 열었다');
    await typeInto(document.querySelector<HTMLInputElement>(`input[aria-label="${tk.answerLabel}"]`)!, '로그인 끝났어요');
    await click(byText(tk.complete));
    // 반환은 끝나 서버는 에이전트 제어다 — 옆 카드가 재조회해도 창을 지우지 않는다
    assert.equal(dialog()?.dataset.takeoverPhase, 'answer_failed');
    await click(byText(tk.resend));
    assert.deepEqual(posts(env.calls, `${SESSION}/release`).map((c) => c.body), [
      { epoch: 10, approvalId: 'ap-9', text: '로그인 끝났어요' },
      { epoch: 10, approvalId: 'ap-9', text: '로그인 끝났어요' },
    ]);
    assert.ok(!dialog());
  } finally {
    await env.cleanup();
  }
});

test('승인·거절로 답하는 질문(미해결 쓰기 확인)은 입력란 대신 승인 버튼 — /approve 로 보낸다(자동 승인은 없다)', async () => {
  const ak = messages.agentTasks;
  const confirmItem = { approvalId: 'ap-7', taskId: 't1', toolName: 'ask_human', args: { question: '다시 써도 될까요?', answerMode: 'approval' } };
  const env = setup(() => ({}));
  try {
    await env.render(<StepApprovals items={[confirmItem]} onDone={() => {}} />);
    await settle();
    const card = document.querySelector('section')!;
    assert.equal(card.querySelectorAll('input').length, 0, '글 답 입력란이 없다');
    assert.ok(byText(ak.approve), '승인 버튼');
    assert.ok(!byText(ak.autoApprove), '질문형이라 자동 승인은 없다');
    await click(byText(ak.approve));
    assert.equal(posts(env.calls, '/api/agent-tasks/approvals/ap-7/approve').length, 1);
  } finally {
    await env.cleanup();
  }
});

test('이미 답한 질문과 만료된 질문은 서로 다른 안내로 알린다', async () => {
  for (const [answer, expected] of [['already_answered', tk.alreadyAnswered], ['expired', tk.expired]] as const) {
    const env = setup(questionServer(() => ({ released: true, answer, resumed: false })));
    try {
      await env.render(<StepApprovals items={[handoffItem]} onDone={() => {}} />);
      await settle();
      await click(document.querySelector('[data-browser-handoff]'));
      await click(byText(tk.complete));
      assert.equal(env.toasts.at(-1)?.message, expected, answer);
    } finally {
      await env.cleanup();
    }
  }
  assert.notEqual(tk.alreadyAnswered, tk.expired);
});

test('돌려주기가 409 이고 세션이 이미 끝났으면 상태를 다시 묻고 "답하지 못했어요"', async () => {
  const env = setup(questionServer(() => Response.json({ success: false, error: { code: 'CONFLICT', message: 'epoch' } }, { status: 409 })));
  try {
    await env.render(<StepApprovals items={[handoffItem]} onDone={() => {}} />);
    await settle();
    await click(document.querySelector('[data-browser-handoff]'));
    const gets = env.calls.filter((c) => c.method === 'GET' && c.pathname === SESSION).length;
    await click(byText(tk.complete));
    assert.equal(env.calls.filter((c) => c.method === 'GET' && c.pathname === SESSION).length, gets + 1, '409 → 상태 다시 조회');
    assert.ok(!dialog());
    assert.equal(env.toasts.at(-1)?.message, tk.notAnswered);
  } finally {
    await env.cleanup();
  }
});

test('승인함의 handoff 질문 카드에도 "브라우저 열기"', async () => {
  const env = setup((c) => {
    if (c.pathname === '/api/agent-tasks/approvals/pending') return { pending: [handoffItem, plainItem] };
    if (c.pathname === '/api/agent-tasks/approvals/recent') return { decisions: [] };
    return {};
  });
  try {
    await env.render(<TaskApprovals />);
    await settle();
    assert.equal(document.querySelectorAll('[data-browser-handoff]').length, 1);
    assert.equal(document.querySelector('[data-browser-handoff]')?.textContent?.trim(), tk.openBrowser);
  } finally {
    await env.cleanup();
  }
});
