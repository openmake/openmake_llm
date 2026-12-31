/**
 * 작업 승인 카드의 대상 서버 이름 — 작업 상세(StepApprovals)와 승인함(TaskApprovals)이 도구 이름 옆에 보인다. 서버가 없는 호출은 도구 이름만 보인다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';

import messages from '../../apps/web/messages/ko.json';
import { StepApprovals } from '../../apps/web/components/agent-tasks/step-approvals';
import { TaskApprovals } from '../../apps/web/components/approvals/task-approvals';
import { useAppStore } from '../../apps/web/lib/store';

useAppStore.setState({ authResolved: true });

const items = [
  { approvalId: 'a1', taskId: 't1', toolName: 'mcp_call', args: { server: 'crm', tool: 'search' }, riskClass: 'external' as const, serverName: 'crm-prod' },
  { approvalId: 'a2', taskId: 't1', toolName: 'bash', args: { command: 'ls' }, riskClass: 'exec' as const },
];

/** 화면을 그리고 각 도구 이름이 든 요소의 글을 돌려준다 */
async function toolLabels(node: React.ReactNode): Promise<string[]> {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/approvals' });
  Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    const data = path.endsWith('/approvals/pending') ? { pending: items } : path.endsWith('/approvals/recent') ? { decisions: [] } : {};
    return Response.json({ success: true, data });
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>
        </QueryClientProvider>,
      );
    });
    for (let i = 0; i < 20; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return ['mcp_call', 'bash'].map((name) => {
      const label = [...document.querySelectorAll('.font-mono')].find((el) => el.textContent?.trim().startsWith(name));
      assert.ok(label, `${name} 이 보인다`);
      // 작업 상세는 서버 이름이 도구 이름의 바로 다음 형제, 승인함은 그 안에 있다
      return `${label.textContent ?? ''}${label.nextElementSibling?.tagName === 'SPAN' ? label.nextElementSibling.textContent ?? '' : ''}`.trim();
    });
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    globalThis.fetch = originalFetch;
    dom.window.close();
  }
}

test('작업 상세 — 도구 이름 옆에 서버 이름', async () => {
  const [external, local] = await toolLabels(<StepApprovals items={items} onDone={() => {}} />);
  assert.equal(external, 'mcp_call · crm-prod');
  assert.equal(local, 'bash');
});

test('승인함 — 도구 이름 옆에 서버 이름', async () => {
  const [external, local] = await toolLabels(<TaskApprovals />);
  assert.ok(external.startsWith('mcp_call · crm-prod'), external);
  assert.ok(!local.includes('·') && !local.includes('crm'), local);
});
