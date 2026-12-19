/**
 * 도구 실행 안에서 정책이 막은 호출의 카드(2026-12-19) — 서버가 "실행 중" 카드를 연 뒤 거절 결과(summary.denied·deniedPolicy)를 보내면
 * 그 카드가 "실패"가 아니라 "이름 · 거절됨 · 사유"(warn)로 닫힌다(줄 하나). SSRF 로 막힌 페이지 읽기도 "페이지 N곳 읽음"에 섞이지 않고
 * 도구 줄로 보인다. 걸린 시간은 보이지 않는다(실행하지 않았다).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { mount, ok, type View } from './install-harness';

const T = ko.chat.toolCards;
const toolList = (doc: Document) => doc.querySelector(`ul[aria-label="${T.label}"]`);
const classes = (el: Element) => el.className.split(/\s+/);
const steps = (doc: Document) => [...toolList(doc)!.querySelectorAll<HTMLElement>(':scope > li')];
const label = (li: HTMLElement) => li.querySelector<HTMLElement>('span.truncate')!;
const SSRF_TEXT = 'Error: 오류: SSRF blocked: resolved to blocked IP range: 127.0.0.1';

async function withList(fn: (view: View, doc: Document) => Promise<void>) {
  useAppStore.getState().clearChat();
  useAppStore.setState({ isGenerating: false, activeTool: null, turnToolCalls: [], pendingChatApprovals: [], activeAgent: null, activeSkills: [], artifacts: [] });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const view = await mount(<QueryClientProvider client={client}><MessageList /></QueryClientProvider>, { 'GET /api/models': () => ok({ models: [] }) });
  try {
    await fn(view, view.window.document);
    assert.deepEqual(view.intlErrors, []);
  } finally {
    await view.cleanup();
    client.clear();
    useAppStore.getState().clearChat();
  }
}

test('생성 중 실행 안 정책 거절이 오면 "실행 중" 카드가 거절로 닫힌다 — 줄 하나, 시간 없음, warn', async () => {
  await withList(async (view, doc) => {
    await act(async () => {
      useAppStore.setState({ chatHistory: [{ role: 'user', content: '질문' }] });
      useAppStore.getState().toolCallStarted('extract_webpage');
    });
    await view.settle();
    assert.deepEqual(steps(doc).map((li) => li.getAttribute('data-step-status')), ['running']);

    await act(async () => {
      useAppStore.getState().toolCallFinished('extract_webpage', {
        ok: false, durationMs: 7, denied: true, deniedPolicy: 'ssrf', args: '{"url":"http://127.0.0.1:52416/health"}', preview: SSRF_TEXT,
      });
    });
    await view.settle();
    assert.deepEqual(useAppStore.getState().turnToolCalls.map((c) => [c.toolName, c.status, c.deniedPolicy]), [
      ['extract_webpage', 'denied', 'ssrf'],
    ], '실행 중 항목을 거절로 바꾼다(새 줄을 더하지 않는다)');
    const lis = steps(doc);
    assert.deepEqual(lis.map((li) => [li.getAttribute('data-step-kind'), li.getAttribute('data-step-status')]), [['tool', 'denied']],
      '읽지 않은 페이지는 "페이지 N곳 읽음"이 아니라 도구 줄');
    assert.equal(label(lis[0]).textContent, `· ${T.denied} · ${T.deniedSsrf}`, '실행하지 않았으니 시간은 없다');
    assert.ok(classes(lis[0]).includes('before:bg-warn'));
    assert.ok(classes(label(lis[0])).includes('text-warn'));
  });
});

test('정책 거절 종류마다 사유 문구 — 역할·정책 훅·반출·인자/경로·SSRF, 일반 실패와 읽은 페이지는 종전대로', async () => {
  await withList(async (view, doc) => {
    await act(async () => useAppStore.setState({
      chatHistory: [
        { role: 'user', content: '질문' },
        {
          role: 'assistant',
          content: '답',
          toolCalls: [
            { toolName: 'ops_metrics', status: 'denied', deniedPolicy: 'role' },
            { toolName: 'srv::run', status: 'denied', deniedPolicy: 'hook' },
            { toolName: 'web_search', status: 'denied', deniedPolicy: 'egress', args: '{"query":"q"}' },
            { toolName: 'mcp_call', status: 'denied', deniedPolicy: 'args' },
            { toolName: 'web_scrape', status: 'denied', deniedPolicy: 'ssrf', args: '{"url":"http://10.0.0.1/"}' },
            { toolName: 'srv::fetch', status: 'error', durationMs: 900, preview: 'Error: 403 Forbidden' },
            { toolName: 'extract_webpage', status: 'done', durationMs: 300, args: '{"url":"https://example.com/a"}' },
          ],
        },
      ],
    }));
    await view.settle();
    const summary = doc.querySelector<HTMLElement>('[data-testid="turn-summary"]');
    if (summary) await view.click(summary);
    const lis = steps(doc);
    assert.deepEqual(lis.map((li) => li.getAttribute('data-step-kind')), ['tool', 'tool', 'tool', 'tool', 'tool', 'tool', 'pages'],
      '거절된 검색·읽기는 "웹 검색"·"페이지 N곳 읽음"에 섞이지 않는다(실제로 읽은 페이지만 센다)');
    assert.deepEqual(lis.map((li) => li.getAttribute('data-step-status')), ['denied', 'denied', 'denied', 'denied', 'denied', 'error', 'done']);
    assert.deepEqual(lis.slice(0, 5).map((li) => label(li).textContent), [
      `· ${T.denied} · ${T.deniedRole}`,
      `· ${T.denied} · ${T.deniedHook}`,
      `· ${T.denied} · ${T.deniedEgress}`,
      `· ${T.denied} · ${T.deniedArgs}`,
      `· ${T.denied} · ${T.deniedSsrf}`,
    ]);
    assert.ok(label(lis[5]).textContent!.includes(T.failed), '외부 API 403 같은 실행 실패는 종전대로 "실패"');
    assert.ok(classes(lis[5]).includes('before:bg-danger'));
  });
});

test('실행 안 정책 거절 문구는 5개 로케일 모두에 있다', () => {
  const keys = ['deniedRole', 'deniedHook', 'deniedEgress', 'deniedArgs', 'deniedSsrf'] as const;
  for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de })) {
    const cards = messages.chat.toolCards as Record<string, unknown>;
    for (const key of keys) {
      assert.equal(typeof cards[key], 'string', `${locale} chat.toolCards.${key}`);
      assert.ok((cards[key] as string).trim(), `${locale} chat.toolCards.${key} 가 비었다`);
    }
  }
});
