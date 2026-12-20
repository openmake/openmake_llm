/**
 * 에이전트 작업을 실행할 때 화면의 승인 정책을 서버에 그대로 보낸다 — 화면 표시와 실제 정책이 어긋나지 않게(iOS #2704 와 같은 원칙).
 * - 작성창 "승인:" 세 모드는 고른 값을 늘 싣는다. "수동"(all, 기본)도 빼지 않는다 — 빼면 서버가 설치본 기본값
 *   (TASK_SANDBOX_APPROVAL_POLICY)이나 조직 하한으로 돌려, 운영자가 high-risk·none 으로 두면 "수동"을 골라도 그 정책으로 돈다.
 * - 작업 화면의 "다시 시도"는 그 화면에 보인 정책(effective_approval_policy → approval_policy)을 싣는다. 빼면 서버가 저장값 대신
 *   기본값으로 다시 돌리면서 저장값은 그대로 남아, 화면에는 옛 정책이 계속 보인다. 보인 정책이 없으면 종전처럼 싣지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { AgentTaskDetailScreen } from '../../apps/web/components/agent-tasks/task-detail-screen';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { withComposer } from './composer-socket-harness';
import { answerConfirm } from './confirm-test-helpers';
import { ok, type Routes } from './install-harness';

const TASK_ID = '00000000-0000-4000-8000-000000002704';
const EXECUTE = `/api/agent-tasks/${TASK_ID}/execute`;
const routes: Routes = {
  'POST /api/agent-tasks': () => ok({ task: { id: TASK_ID, status: 'pending' } }),
  [`POST ${EXECUTE}`]: () => ok({ taskId: TASK_ID, queued: false }),
};

for (const mode of ['all', 'high-risk', 'none'] as const) {
  test(`작성창 "승인: ${ko.composer.approvalMode[mode === 'all' ? 'manual' : mode === 'high-risk' ? 'auto' : 'skip']}" 은 approvalPolicy: ${mode} 를 싣는다`, async () => {
    useAppStore.setState({ agentLongRunning: false, agentApprovalMode: mode, agentThinkingLevel: 'off', agentLocalExecutor: false });
    await withComposer(async (h) => {
      await act(async () => h.ws().open());
      await act(async () => {
        useAppStore.setState({
          authResolved: true,
          auth: { currentUser: { id: 'u1', email: 'name@example.com', name: 'me', role: 'user' }, isGuestMode: false },
          agentTaskMode: true,
        });
      });
      await h.type('주간 보고서를 정리해 줘');
      await h.send();
      await h.view.until(() => h.view.calls.some((c) => c.path === EXECUTE), '작업을 만들고 실행한다');
      const execute = h.view.calls.find((c) => c.method === 'POST' && c.path === EXECUTE)!;
      assert.deepEqual(execute.body, { approvalPolicy: mode });
      assert.equal(h.ws().chats().length, 0, '채팅 WS 로는 보내지 않는다');
    }, routes);
  });
}

type Call = { method: string; pathname: string; body: unknown };

/** 작업 화면을 그린다 — 응답은 작업 하나, 쓰기는 모두 성공. */
async function withDetail(task: Record<string, unknown>, run: (env: { calls: Call[]; window: JSDOM['window'] }) => Promise<void>) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agent-tasks/task-9' });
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
    const data = method !== 'GET' ? {}
      : pathname === '/api/agent-tasks/task-9' ? { task, steps: [] }
        : pathname === '/api/agent-tasks/approvals/pending' ? { pending: [] }
          : pathname.endsWith('/subagents') ? { traces: [] }
            : pathname.endsWith('/checkpoints') ? { checkpoints: [] } : {};
    return Response.json({ success: true, data });
  };
  const router = { push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {}, bfcacheId: 'test' };
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(
        <AppRouterContext.Provider value={router}>
          <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><AgentTaskDetailScreen taskId="task-9" /><ConfirmHost /></NextIntlClientProvider>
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
  const retry = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === ko.agentTasks.retryTitle);
  assert.ok(retry, '다시 시도 단추');
  await act(async () => retry!.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })));
  await answerConfirm(env.window, true);
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const failedTask = {
  id: 'task-9', goal: '주간 보고서 정리', status: 'failed', progress: 30, current_turn: 2, max_turns: 8,
  executor: 'sandbox', created_at: '2026-12-01T00:00:00Z', plan: [], plan_version: 1,
};
const executes = (calls: Call[]) => calls.filter((c) => c.method === 'POST' && c.pathname === '/api/agent-tasks/task-9/execute');

for (const [label, task, shown, sent] of [
  ['저장값', { ...failedTask, approval_policy: 'none' }, 'none', { approvalPolicy: 'none' }],
  ['실제 적용 정책(저장값 없음)', { ...failedTask, approval_policy: null, effective_approval_policy: 'high-risk' }, 'high-risk', { approvalPolicy: 'high-risk' }],
  // 화면이 실제 적용 정책을 저장값보다 먼저 보이므로 보내는 값도 그것이다(서버는 저장값이 있으면 둘을 같게 준다)
  ['실제 적용 정책이 저장값보다 먼저', { ...failedTask, approval_policy: 'all', effective_approval_policy: 'high-risk' }, 'high-risk', { approvalPolicy: 'high-risk' }],
  ['보인 정책 없음', { ...failedTask, approval_policy: null }, null, {}],
] as const) {
  test(`작업 화면 "다시 시도"는 화면에 보인 정책을 싣는다 — ${label}`, async () => {
    await withDetail(task, async (env) => {
      const policies = ko.agentTasks.triggers.policies;
      if (shown) assert.ok(document.body.textContent!.includes(policies[shown]), '정책이 화면에 보인다');
      await clickRetry(env);
      assert.deepEqual(executes(env.calls).map((c) => c.body), [sent]);
    });
  });
}
