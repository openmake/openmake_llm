/**
 * 메시지 목록의 실패 알림 — 브라우저 알림창(window.alert) 대신 오류 토스트(시안 v2 "window.alert → Toast").
 * 작업 카드 안의 승인 처리가 실패하면 원인을 담은 오류 토스트가 뜨고 승인 카드는 남아 다시 누를 수 있다.
 * 산출물 내려받기가 실패해도 같은 토스트로 알린다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { ToastHost } from '../../apps/web/components/toast-host';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { fail, mount, type Routes, type View } from './install-harness';

type ChatMessage = ReturnType<typeof useAppStore.getState>['chatHistory'][number];

const TASK_ID = 'task-31';
const APPROVAL = { approvalId: 'ap-31', taskId: TASK_ID, toolName: 'write_file', args: { path: 'reports/weekly.md' } };

function taskTurn(over: Partial<ChatMessage> = {}): ChatMessage[] {
  return [
    { role: 'user', content: '주간 보고서를 써 줘' },
    {
      role: 'assistant', content: '', taskId: TASK_ID,
      agentTask: { goal: '주간 보고서를 써 줘', status: 'paused', currentTurn: 2, progress: 40 },
      ...over,
    },
  ];
}

async function view(history: ChatMessage[], routes: Routes) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setChatHistory(() => history);
  const v = await mount(
    <QueryClientProvider client={client}>
      <MessageList />
      <ToastHost />
    </QueryClientProvider>,
    routes,
  );
  v.window.HTMLElement.prototype.scrollIntoView = () => {};
  return v;
}

/** 떠 있는 토스트 — 어조와 글(첫 줄·둘째 줄) */
const toasts = (v: View) =>
  [...v.window.document.querySelectorAll<HTMLElement>('[data-toast-tone]')].map((t) => ({
    tone: t.dataset.toastTone,
    text: [...t.querySelectorAll('span.block')].map((s) => s.textContent).join('\n'),
  }));

function spyAlert() {
  const calls: unknown[] = [];
  const original = (globalThis as { alert?: unknown }).alert;
  Object.assign(globalThis, { alert: (m: unknown) => { calls.push(m); } });
  return { calls, restore: () => Object.assign(globalThis, { alert: original }) };
}

test('작업 승인 처리가 실패하면 원인을 담은 오류 토스트 — 승인 카드는 남는다', async () => {
  const alerts = spyAlert();
  const v = await view(taskTurn({ approvals: [APPROVAL] }), {
    [`POST /api/agent-tasks/approvals/${APPROVAL.approvalId}/approve`]: () => fail(403, 'FORBIDDEN', '권한이 없습니다'),
  });
  try {
    await v.click(v.button(ko.chat.approvals.approve));
    await v.until(() => toasts(v).length > 0, '오류 토스트');
    assert.deepEqual(toasts(v), [{ tone: 'error', text: ko.chat.approvals.processFailed.replace('{error}', '권한이 없습니다') }]);
    assert.deepEqual(alerts.calls, [], '알림창은 띄우지 않는다');
    const approve = v.button(ko.chat.approvals.approve);
    assert.equal(approve.disabled, false, '승인 카드가 남아 다시 누를 수 있다');
    assert.deepEqual(useAppStore.getState().chatHistory[1].approvals, [APPROVAL]);
    assert.deepEqual(v.intlErrors, []);
  } finally {
    alerts.restore();
    await v.cleanup();
  }
});

test('산출물 내려받기가 실패하면 오류 토스트', async () => {
  const alerts = spyAlert();
  const v = await view(
    taskTurn({ agentTask: { goal: '주간 보고서를 써 줘', status: 'completed', currentTurn: 3, progress: 100, result: '끝났습니다', files: ['reports/weekly.md'] } }),
    { [`GET /api/agent-tasks/${TASK_ID}/files/download`]: () => new Response('gone', { status: 404 }) },
  );
  try {
    const file = v.byText('button', 'reports/weekly.md');
    assert.ok(file, '산출물 단추');
    await v.click(file);
    await v.until(() => toasts(v).length > 0, '오류 토스트');
    const [toast] = toasts(v);
    assert.equal(toast.tone, 'error');
    assert.ok(toast.text.startsWith(ko.chat.agentTask.downloadFailed.replace('{error}', '')), toast.text);
    assert.deepEqual(alerts.calls, [], '알림창은 띄우지 않는다');
  } finally {
    alerts.restore();
    await v.cleanup();
  }
});
