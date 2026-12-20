/**
 * 목록의 "다시 시도"도 작업 화면과 같게 그 행의 승인 정책을 서버에 그대로 보낸다(#2714 후속).
 * 목록 응답도 상세와 같은 toPublicTask 라 실제 적용 정책(effective_approval_policy)과 저장값(approval_policy)이 온다.
 * 빼면 서버가 저장값 대신 설치본 기본값·조직 하한으로 다시 돌려, 같은 작업을 목록과 작업 화면에서 다시 시도한 결과가 달라진다.
 * 보낼 정책이 없거나 알 수 없는 값이면 종전처럼 싣지 않는다(서버 스키마가 400 으로 거절하지 않게).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import { AgentTasksListScreen } from '../../apps/web/components/agent-tasks/task-list-screen';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { answerConfirm } from './confirm-test-helpers';

type Call = { method: string; pathname: string; body: unknown };

/** 목록을 그린다 — 목록 응답은 작업 하나, 쓰기는 모두 성공. */
async function withList(task: Record<string, unknown>, run: (env: { calls: Call[]; window: JSDOM['window'] }) => Promise<void>) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agent-tasks' });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    Event: dom.window.Event, CustomEvent: dom.window.CustomEvent,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
  });
  const dialog = dom.window.HTMLDialogElement.prototype;
  dialog.showModal ??= function () { this.open = true; };
  dialog.close ??= function () { this.open = false; };
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const calls: Call[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    calls.push({ method, pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const data = method === 'GET' && pathname === '/api/agent-tasks' ? { tasks: [task], total: 1 } : {};
    return Response.json({ success: true, data });
  };
  const router = { push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {}, bfcacheId: 'test' };
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(
        <AppRouterContext.Provider value={router}>
          <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><AgentTasksListScreen /><ConfirmHost /></NextIntlClientProvider>
        </AppRouterContext.Provider>,
      );
    });
    for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await run({ calls, window: dom.window });
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    dom.window.close();
  }
}

async function clickRetry(env: { window: JSDOM['window'] }) {
  const retry = document.querySelector<HTMLButtonElement>(`button[aria-label="${ko.agentTasks.retryTitle}"]`);
  assert.ok(retry, '목록 행의 다시 시도 단추');
  await act(async () => retry!.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })));
  await answerConfirm(env.window, true);
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const failedTask = {
  id: 'task-9', goal: '주간 보고서 정리', status: 'failed', progress: 30, current_turn: 2, max_turns: 8,
  executor: 'sandbox', created_at: '2026-12-01T00:00:00Z',
};
const executes = (calls: Call[]) => calls.filter((c) => c.method === 'POST' && c.pathname === '/api/agent-tasks/task-9/execute');

for (const [label, task, sent] of [
  ['저장값', { ...failedTask, approval_policy: 'none' }, { approvalPolicy: 'none' }],
  ['실제 적용 정책(저장값 없음)', { ...failedTask, approval_policy: null, effective_approval_policy: 'high-risk' }, { approvalPolicy: 'high-risk' }],
  ['실제 적용 정책이 저장값보다 먼저(작업 화면과 같은 순서)', { ...failedTask, approval_policy: 'all', effective_approval_policy: 'high-risk' }, { approvalPolicy: 'high-risk' }],
  ['"수동"(all)도 빼지 않는다', { ...failedTask, approval_policy: 'all', effective_approval_policy: 'all' }, { approvalPolicy: 'all' }],
  ['정책 없음 — 종전처럼 싣지 않는다', { ...failedTask, approval_policy: null }, {}],
  ['알 수 없는 값 — 싣지 않는다', { ...failedTask, approval_policy: 'everything' }, {}],
] as const) {
  test(`목록 "다시 시도"는 그 행의 승인 정책을 싣는다 — ${label}`, async () => {
    await withList(task, async (env) => {
      await clickRetry(env);
      assert.deepEqual(executes(env.calls).map((c) => c.body), [sent]);
    });
  });
}
