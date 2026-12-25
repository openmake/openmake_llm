/**
 * 자동 위임 작업 카드의 위임 표시와 "채팅으로 다시 보내기"(2026-12-06) — 실제 컴포저 + 메시지 목록.
 *  - 문구를 보고 위임한 작업(조사형 보고서·첨부 파일 가공)의 카드 머리에 까닭 한 줄과 버튼이 있다. 토글로 시작한 작업엔 없다.
 *  - 버튼: 끝나지 않은 작업(실행 중·승인 대기)은 취소한 뒤 같은 문장을 채팅 WS 로 한 번 보낸다 — 다시 위임하지 않고,
 *    사용자 말풍선은 하나만 남고, 포커스는 입력창으로 간다. 파일 위임이면 같은 첨부가 채팅으로 간다.
 *  - 취소하지 못하면 채팅으로 보내지 않고 까닭을 보인다(role=alert). 실패로 끝난 작업은 취소 없이 보낸다. 완료된 작업엔 버튼이 없다.
 *  - 소켓이 열려 있지 않아 보내지 못하면 말풍선·카드를 되돌리고, 다시 누르면(이미 취소됨) 취소 없이 보낸다.
 *  - 답변이 흐르는 동안에는 눌러도 아무것도 하지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { useAppStore } from '../../apps/web/lib/store';
import { fail, mount, ok, type Call, type Routes } from './install-harness';
import { DISCONNECTED, history, withComposer, type Harness } from './composer-socket-harness';

const TASK_ID = '00000000-0000-4000-8000-0000000000aa';
const REPORT = 'AI 반도체 시장을 조사해서 보고서로 만들어줘';
const L = ko.chat.agentTask;

function routes(over: Routes = {}): Routes {
  return {
    'POST /api/agent-tasks': () => ok({ task: { id: TASK_ID, status: 'pending' } }),
    [`POST /api/agent-tasks/${TASK_ID}/execute`]: () => ok({ taskId: TASK_ID, queued: false }),
    [`POST /api/agent-tasks/${TASK_ID}/cancel`]: () => ok({ message: '작업이 취소되었습니다.', taskId: TASK_ID }),
    [`GET /api/agent-tasks/${TASK_ID}`]: () => ok({ task: { result: '끝난 보고서' }, steps: [] }),
    [`GET /api/agent-tasks/${TASK_ID}/files`]: () => ok({ files: [] }),
    ...over,
  };
}

const posts = (h: Harness, path: string) => h.view.calls.filter((c: Call) => c.method === 'POST' && c.path === path);
const created = (h: Harness) => posts(h, '/api/agent-tasks');
const cancels = (h: Harness) => posts(h, `/api/agent-tasks/${TASK_ID}/cancel`);
const card = () => history().find((m) => m.taskId === TASK_ID && m.agentTask);
const users = () => history().filter((m) => m.role === 'user');
const rerouteButton = (h: Harness) => h.view.byText('button', L.rerouteToChat);

async function delegate(h: Harness, text = REPORT) {
  await h.type(text);
  await h.send();
  await h.view.until(() => !!card() && posts(h, `/api/agent-tasks/${TASK_ID}/execute`).length > 0, '작업 카드가 붙고 실행을 요청한다');
  await h.view.settle(10);
}

async function progress(h: Harness, status: string) {
  await h.serverSays({ type: 'agent_task_progress', taskId: TASK_ID, status, progress: 30, currentTurn: 2 });
  await h.view.settle(20);
}

test('보고서 자동 위임 카드 — 까닭 한 줄과 "채팅으로 다시 보내기" 버튼(안내를 설명으로 연결)', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await delegate(h);
    assert.equal(card()?.agentTask?.autoDelegated, 'report');
    assert.ok(h.view.text().includes(L.autoDelegatedReport), '까닭을 보인다');
    const button = rerouteButton(h);
    assert.ok(button, '버튼이 있다');
    assert.equal(button.getAttribute('type'), 'button');
    assert.notEqual(button.getAttribute('aria-disabled'), 'true');
    const notice = h.view.window.document.getElementById(button.getAttribute('aria-describedby')!);
    assert.equal(notice?.textContent?.trim(), L.autoDelegatedReport, '버튼 설명이 위임 안내를 가리킨다');
    assert.deepEqual(h.view.intlErrors, [], '빠지거나 깨진 문구가 없다');
  }, routes(), { withMessages: true });
});

test('토글로 시작한 작업에는 까닭·버튼을 그리지 않는다', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    useAppStore.setState({ agentTaskMode: true });
    await delegate(h);
    assert.equal(card()?.agentTask?.autoDelegated, undefined);
    assert.ok(!h.view.text().includes(L.autoDelegatedReport));
    assert.ok(rerouteButton(h) === undefined, '버튼이 없다');
  }, routes(), { withMessages: true });
});

for (const status of ['running', 'paused'] as const) {
  test(`${status === 'running' ? '실행 중' : '승인 대기'} 작업 — 취소한 뒤 같은 문장을 채팅 WS 로 한 번 보내고 다시 위임하지 않는다`, async () => {
    const approval = { approvalId: 'apv_1', taskId: TASK_ID, toolName: 'python_execute', args: { code: 'print(1)' } };
    await withComposer(async (h) => {
      await act(async () => h.ws().open());
      await delegate(h);
      await progress(h, status);
      if (status === 'paused') {
        await h.view.until(() => (card()?.approvals?.length ?? 0) === 1, '승인 대기 카드');
      }
      assert.equal(created(h).length, 1);
      await h.view.click(rerouteButton(h)!);
      await h.view.until(() => h.ws().chats().length === 1, '채팅으로 보낸다');
      assert.equal(cancels(h).length, 1, '작업을 취소했다');
      assert.equal(h.ws().chats()[0].message, REPORT, '같은 문장');
      assert.equal(created(h).length, 1, '에이전트 작업을 다시 만들지 않는다');
      assert.equal(users().length, 1, '사용자 말풍선은 하나');
      assert.equal(users()[0].content, REPORT);
      assert.equal(card(), undefined, '작업 카드는 걷었다');
      assert.equal(useAppStore.getState().chatReroute, null);
      assert.ok(h.view.window.document.activeElement === h.textarea(), '포커스는 입력창으로');
      // 채팅 답변이 끝나도 다시 위임되지 않는다
      await h.serverSays({ type: 'token', token: '답변' });
      await h.serverSays({ type: 'done' });
      assert.equal(created(h).length, 1);
      assert.equal(h.ws().chats().length, 1);
    }, routes({ 'GET /api/agent-tasks/approvals/pending': () => ok({ pending: status === 'paused' ? [approval] : [] }) }), { withMessages: true });
  });
}

test('취소에 실패하면 채팅으로 보내지 않고 까닭을 알린다 — 다시 눌러 취소되면 보낸다', async () => {
  let cancelFails = true;
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await delegate(h);
    await progress(h, 'running');
    await h.view.click(rerouteButton(h)!);
    await h.view.until(() => useAppStore.getState().chatReroute?.phase === 'failed', '실패로 끝난다');
    assert.equal(cancels(h).length, 1);
    assert.equal(h.ws().chats().length, 0, '채팅으로 보내지 않는다');
    assert.ok(card(), '카드는 그대로');
    assert.equal(card()?.agentTask?.status, 'running');
    const alert = h.view.window.document.querySelector('[role="alert"]');
    assert.equal(alert?.textContent, L.rerouteCancelFailed);
    cancelFails = false;
    await h.view.click(rerouteButton(h)!);
    await h.view.until(() => h.ws().chats().length === 1, '다시 누르면 보낸다');
    assert.equal(cancels(h).length, 2);
    assert.equal(users().length, 1);
    assert.ok(h.view.window.document.querySelector('[role="alert"]') === null, '실패 안내는 사라졌다');
  }, routes({
    [`POST /api/agent-tasks/${TASK_ID}/cancel`]: () => (cancelFails ? fail(409, 'CONFLICT', '작업 상태가 바뀌었습니다. 다시 취소해 주세요.') : ok({ taskId: TASK_ID })),
  }), { withMessages: true });
});

test('실패로 끝난 작업은 취소 없이 채팅으로 보낸다', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await h.type(REPORT);
    await h.send();
    await h.view.until(() => card()?.agentTask?.status === 'failed', '실행 요청이 거절돼 실패 카드');
    await h.view.settle(20);
    const cancelsBefore = cancels(h).length; // 실행 거절 때 startAgentTask 가 만든 작업을 정리한 취소
    await h.view.click(rerouteButton(h)!);
    await h.view.until(() => h.ws().chats().length === 1, '채팅으로 보낸다');
    assert.equal(cancels(h).length, cancelsBefore, '취소를 다시 부르지 않는다');
    assert.equal(users().length, 1);
    assert.equal(created(h).length, 1);
  }, routes({ [`POST /api/agent-tasks/${TASK_ID}/execute`]: () => fail(409, 'DEVICE_OFFLINE', '기기 연결이 끊겼습니다') }), { withMessages: true });
});

test('완료된 작업에는 버튼을 그리지 않는다(결과 카드를 지우지 않게) — 까닭 한 줄은 남는다', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await delegate(h);
    await progress(h, 'completed');
    await h.view.until(() => card()?.agentTask?.result === '끝난 보고서', '결과를 받는다');
    assert.ok(h.view.text().includes(L.autoDelegatedReport));
    assert.ok(rerouteButton(h) === undefined);
  }, routes(), { withMessages: true });
});

test('소켓이 열려 있지 않아 보내지 못하면 말풍선·카드를 되돌리고, 열린 뒤 다시 누르면 취소 없이 보낸다', async () => {
  await withComposer(async (h) => {
    // 에이전트 작업은 REST 라 소켓 없이도 만들어진다
    await delegate(h);
    await h.view.click(rerouteButton(h)!);
    await h.view.until(() => useAppStore.getState().chatReroute?.phase === 'failed', '보내지 못한다');
    assert.equal(cancels(h).length, 1, '작업은 취소했다');
    assert.equal(card()?.agentTask?.status, 'cancelled', '카드는 취소로');
    assert.equal(users().length, 1, '말풍선을 되돌렸다');
    assert.equal(history().indexOf(users()[0]) < history().indexOf(card()!), true, '말풍선이 카드 앞');
    assert.ok(history().some((m) => m.role === 'system' && m.content === DISCONNECTED), '끊김 안내');
    assert.equal(h.view.window.document.querySelector('[role="alert"]')?.textContent, L.rerouteSendFailed);
    await act(async () => h.ws().open());
    await h.view.click(rerouteButton(h)!);
    await h.view.until(() => h.ws().chats().length === 1, '열린 뒤엔 보낸다');
    assert.equal(cancels(h).length, 1, '이미 취소된 작업은 다시 취소하지 않는다');
    assert.equal(users().length, 1);
    assert.equal(card(), undefined);
  }, routes(), { withMessages: true });
});

test('답변이 흐르는 동안에는 눌러도 아무것도 하지 않는다', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await delegate(h);
    await act(async () => useAppStore.setState({ isGenerating: true }));
    const button = rerouteButton(h)!;
    assert.equal(button.getAttribute('aria-disabled'), 'true');
    assert.equal(button.getAttribute('title'), L.rerouteWaitAnswer);
    await h.view.click(button);
    await h.view.settle(20);
    assert.equal(useAppStore.getState().chatReroute, null);
    assert.equal(cancels(h).length, 0);
    await act(async () => useAppStore.setState({ isGenerating: false }));
  }, routes(), { withMessages: true });
});

test('첨부 파일 자동 위임(Option B) — 까닭 한 줄, 다시 보내면 같은 첨부가 채팅 WS 로 간다', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await h.attach(h.file('sales.csv', 'region,total\nseoul,10\n', 'text/csv'));
    await delegate(h, '이 파일을 엑셀로 정리해줘');
    assert.equal(card()?.agentTask?.autoDelegated, 'file');
    assert.ok(h.view.text().includes(L.autoDelegatedFile));
    assert.equal((created(h)[0].body?.files as Array<{ name: string }>)[0].name, 'sales.csv');
    await h.view.click(rerouteButton(h)!);
    await h.view.until(() => h.ws().chats().length === 1, '채팅으로 보낸다');
    const chat = h.ws().chats()[0] as { message: string; files: Array<{ name: string; content?: string }> };
    assert.equal(chat.message, '이 파일을 엑셀로 정리해줘');
    assert.deepEqual(chat.files.map((f) => f.name), ['sales.csv'], '같은 첨부');
    assert.ok(chat.files[0].content?.includes('seoul'));
    assert.equal(created(h).length, 1, '다시 위임하지 않는다');
    assert.equal(users().length, 1);
  }, routes(), { withMessages: true });
});

test('실행 요청이 아직 가는 중이면 끝난 뒤에 취소한다 — 늦게 닿은 실행이 취소된 작업을 다시 돌리지 않게', async () => {
  let releaseExecute: () => void = () => {};
  const executeHeld = new Promise<void>((r) => { releaseExecute = r; });
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await delegate(h);
    await h.view.click(rerouteButton(h)!);
    await h.view.settle(30);
    assert.equal(cancels(h).length, 0, '실행 요청이 끝나기 전엔 취소하지 않는다');
    assert.equal(useAppStore.getState().chatReroute?.phase, 'working');
    const busy = h.view.byText('button', L.rerouting);
    assert.equal(busy?.getAttribute('aria-disabled'), 'true', '진행 중 표시');
    assert.ok(h.view.window.document.activeElement === busy, '누른 버튼에 포커스가 남는다');
    assert.ok([...h.view.window.document.querySelectorAll('[role="status"]')].some((el) => el.textContent === L.rerouting), '진행을 알린다');
    releaseExecute();
    await h.view.until(() => h.ws().chats().length === 1, '실행 요청이 끝난 뒤 취소하고 보낸다');
    const order = h.view.calls.filter((c) => c.method === 'POST').map((c) => c.path);
    assert.ok(order.indexOf(`/api/agent-tasks/${TASK_ID}/cancel`) > order.indexOf(`/api/agent-tasks/${TASK_ID}/execute`));
    assert.equal(users().length, 1);
  }, routes({ [`POST /api/agent-tasks/${TASK_ID}/execute`]: async () => { await executeHeld; return ok({ taskId: TASK_ID, queued: false }); } }), { withMessages: true });
});

test('5개 언어 모두 까닭·버튼 문구가 있다(문구 오류 없음)', async () => {
  for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de })) {
    useAppStore.setState(useAppStore.getInitialState(), true);
    const view = await mount(<MessageList />, {}, { locale, messages });
    view.window.HTMLElement.prototype.scrollIntoView = () => {};
    try {
      await act(async () => useAppStore.getState().setChatHistory(() => [
        { role: 'user', content: '보고서' },
        { role: 'assistant', content: '', taskId: TASK_ID, agentTask: { goal: '보고서', status: 'running', currentTurn: 1, progress: 10, autoDelegated: 'report' } },
        { role: 'user', content: '파일' },
        { role: 'assistant', content: '', taskId: 'other', agentTask: { goal: '파일', status: 'running', currentTurn: 1, progress: 10, autoDelegated: 'file' } },
        { role: 'user', content: '문서' },
        { role: 'assistant', content: '', taskId: 'third', agentTask: { goal: '문서', status: 'running', currentTurn: 1, progress: 10, autoDelegated: 'document' } },
      ]));
      await view.settle();
      const m = messages.chat.agentTask;
      assert.ok(view.text().includes(m.autoDelegatedReport), `${locale} 보고서 까닭`);
      assert.ok(view.text().includes(m.autoDelegatedFile), `${locale} 파일 까닭`);
      assert.ok(view.text().includes(m.autoDelegatedDocument), `${locale} 문서 까닭`);
      assert.equal([...view.window.document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === m.rerouteToChat).length, 3, `${locale} 버튼`);
      assert.deepEqual(view.intlErrors, [], `${locale} 문구 오류 없음`);
    } finally {
      await view.cleanup();
      useAppStore.setState(useAppStore.getInitialState(), true);
    }
  }
});
