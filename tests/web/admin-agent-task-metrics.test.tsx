import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentTaskMetricsGroup, AgentTaskMetricsResponse } from '@openmake/shared-types';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import AdminAgentTaskMetricsPage from '../../apps/web/app/(workspace)/admin/agent-task-metrics/page';

/** 지표 한 묶음 — 넘겨받기 두 종류 말고는 0 */
const group = (executor: string | null, browserTakeovers: number, sharedBrowserTakeovers: number, total: number): AgentTaskMetricsGroup => ({
  executor, total, completed: total, failed: 0, cancelled: 0, inProgress: 0, successRate: 1,
  durationP50Ms: null, durationP95Ms: null, tokenTasks: 0, tokensAvg: null, tokensSum: 0, cachedPromptTokensSum: 0,
  approvalRequests: 0, questions: 0, deviceWaits: 0, browserTakeovers, sharedBrowserTakeovers,
  interventionsPerTask: (browserTakeovers + sharedBrowserTakeovers) / total,
});

test('관리자 작업 지표는 로컬 기기 넘겨받기와 서버 샌드박스 넘겨받기를 다른 행으로 보여 준다', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/admin/agent-task-metrics' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  const data: AgentTaskMetricsResponse = {
    days: 7, dayOptions: [7], maxDays: 90,
    overall: group(null, 2, 3, 5),
    byExecutor: [group('local', 2, 0, 2), group('sandbox', 0, 3, 3)],
    byThinkingLevel: [],
    topFailures: [],
    stability: { signals: [], queueWait: { starts: 0, p50Ms: null, p95Ms: null } },
  };
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/agent-tasks/metrics') return Response.json({ success: true, data });
    return Response.json({ success: true, data: [] });
  };
  const root = createRoot(document.getElementById('root')!);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><AdminAgentTaskMetricsPage /></NextIntlClientProvider>
        </QueryClientProvider>,
      );
    });
    // 첫 표(실행 방식별 요약)의 행 — 열은 전체·로컬 기기·서버 샌드박스
    const cellsOf = (label: string) => {
      const row = [...document.querySelectorAll('table')[0].querySelectorAll('tbody tr')]
        .find((tr) => tr.querySelector('td')?.textContent?.trim() === label);
      assert.ok(row, `행 "${label}" 이 없다`);
      return [...row.querySelectorAll('td')].slice(1).map((td) => td.textContent?.trim());
    };
    const m = ko.adminAgentTaskMetrics;
    assert.deepEqual(cellsOf(m.browserTakeovers), ['2', '2', '0']);
    assert.deepEqual(cellsOf(m.sharedBrowserTakeovers), ['3', '0', '3']);
    assert.deepEqual(cellsOf(m.interventionsPerTask), ['1', '1', '1']);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    dom.window.close();
  }
});

test('다섯 언어 모두 넘겨받기 두 종류의 이름이 있고 서로 다르다', () => {
  for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de })) {
    const m = messages.adminAgentTaskMetrics as Record<string, string>;
    assert.ok(m.browserTakeovers && m.sharedBrowserTakeovers, `${locale}: 이름이 비었다`);
    assert.notEqual(m.browserTakeovers, m.sharedBrowserTakeovers, `${locale}: 두 행의 이름이 같다`);
  }
});
