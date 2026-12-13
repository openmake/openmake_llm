/**
 * 답의 웹 검색 횟수(시안 D12) — 요약 알약 "검색 N회".
 *  - 서버가 센 값(생성 중 ws search_count · 다시 연 답의 저장값 searchCount)을 쓴다 — 사전 검색도 1회로 들어간다.
 *  - 생성 중 마지막 값과 다시 연 저장값이 같아 숫자가 바뀌지 않는다.
 *  - 값이 없는 옛 답은 종전대로(다시 연 옛 답은 도구 기록이 없어 "검색" 조각이 없다 · 출처는 "N곳 읽음").
 *  - 검색으로 세는 도구 이름은 서버와 같은 규칙(@openmake/config SEARCH_TOOL_NAMES).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SEARCH_TOOL_NAMES } from '@openmake/config';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { openChatSession } from '../../apps/web/lib/open-chat-session';
import { savedSearchCount } from '../../apps/web/lib/saved-answer';
import { useAppStore } from '../../apps/web/lib/store';
import { summarizeTurn, toolKind } from '../../apps/web/lib/turn-summary';
import ko from '../../apps/web/messages/ko.json';
import { mountChatSocket } from './artifact-socket-harness';
import { mount, ok, type Routes, type View } from './install-harness';

const searches = (n: number) => ko.chat.activity.summary.searches.replace('{count}', String(n));
const pages = (n: number) => ko.chat.activity.summary.pages.replace('{count}', String(n));
const call = (toolName: string) => ({ toolName, status: 'done' as const }) as never;

test('summarizeTurn — 서버가 센 횟수를 쓰고(사전 검색 포함), 없으면 종전대로 도구 호출로 센다', () => {
  assert.equal(summarizeTurn({ searchCount: 1 }).searches, 1, '도구 없이 사전 검색만 한 답');
  assert.equal(summarizeTurn({ searchCount: 3, toolCalls: [call('web_search'), call('fact_check')] }).searches, 3);
  assert.equal(summarizeTurn({ toolCalls: [call('web_search'), call('web_scrape')] }).searches, 1, '값이 없으면 종전대로');
  assert.equal(summarizeTurn({ searchCount: 1, toolCalls: [call('web_search'), call('research_topic')] }).searches, 2, '도착이 엇갈려도 도구 수보다 작게 보이지 않는다');
  assert.equal(summarizeTurn({ searchCount: 0 }).searches, 0);
});

test('검색으로 세는 도구 이름은 서버와 같은 규칙 · savedSearchCount 는 답의 양의 정수만', () => {
  for (const name of SEARCH_TOOL_NAMES) assert.equal(toolKind(`srv::${name}`), 'search');
  assert.equal(toolKind('web_scrape'), 'read');
  assert.equal(toolKind('run_code'), 'other');
  assert.deepEqual(savedSearchCount({ role: 'assistant', searchCount: 2 }), { searchCount: 2 });
  assert.deepEqual(savedSearchCount({ role: 'assistant' }), {});
  assert.deepEqual(savedSearchCount({ role: 'assistant', searchCount: 0 }), {});
  assert.deepEqual(savedSearchCount({ role: 'user', searchCount: 2 }), {});
});

test('생성 중 — 사전 검색 1회가 첫 토큰 전에 오고, 검색 도구마다 늘어 끝난 뒤에도 그 값이다', async () => {
  const h = await mountChatSocket({ ui: true });
  try {
    const text = () => h.dom.window.document.body.textContent ?? '';
    await h.beginTurn();
    await h.send({ type: 'search_count', messageId: 'm-1', count: 1 });
    await h.send({ type: 'token', token: '찾아본 결과예요.' });
    assert.ok(text().includes(searches(1)), '사전 검색만 한 상태 — 검색 1회');
    await h.send({ type: 'search_count', messageId: 'm-1', count: 2 });
    await h.send({ type: 'mcp_tool_start', toolName: 'web_search', messageId: 'm-1' });
    await h.send({ type: 'mcp_tool_result', toolName: 'web_search', messageId: 'm-1' });
    assert.ok(text().includes(searches(2)), '검색 도구 한 번 더 — 검색 2회(도구 카드 1개와 따로 센다)');
    await h.send({ type: 'done', messageId: 'm-1', metrics: { tokensPerSec: '1.00', tokenCount: 3 } });
    const last = useAppStore.getState().chatHistory.at(-1)!;
    assert.equal(last.searchCount, 2);
    assert.ok(text().includes(searches(2)), '끝난 뒤에도 같은 숫자');
  } finally {
    await h.done();
  }
});

async function withList(routes: Routes, fn: (view: View) => Promise<void>) {
  useAppStore.getState().clearChat();
  useAppStore.setState({ isGenerating: false, currentSessionId: null });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const view = await mount(<QueryClientProvider client={client}><MessageList /></QueryClientProvider>, { 'GET /api/models': () => ok({ models: [] }), ...routes });
  try {
    await fn(view);
    assert.deepEqual(view.intlErrors, []);
  } finally {
    await view.cleanup();
    client.clear();
    useAppStore.getState().clearChat();
  }
}

const SOURCES = [1, 2, 3].map((n) => ({ n, title: `T${n}`, url: `https://s${n}.example/a`, snippet: '' }));

test('다시 연 대화 — 저장된 검색 횟수가 알약에 그대로 · 옛 답은 종전대로("검색" 조각 없음)', async () => {
  await withList({
    'GET /api/chat/sessions/s1/messages': () => ok({ messages: [
      { id: 1, role: 'user', content: '오늘 소식' },
      { id: 2, role: 'assistant', content: '새 답', sources: SOURCES, searchCount: 2, responseTimeMs: 4000 },
      { id: 3, role: 'user', content: '예전 질문' },
      { id: 4, role: 'assistant', content: '옛 답', sources: SOURCES, responseTimeMs: 4000 },
    ] }),
  }, async (view) => {
    await act(async () => { assert.equal(await openChatSession('s1'), 'opened'); });
    await view.until(() => view.text().includes('옛 답'), '답');
    const history = useAppStore.getState().chatHistory;
    assert.equal(history[1].searchCount, 2);
    assert.equal(history[3].searchCount, undefined);
    const heads = [...view.window.document.querySelectorAll('[data-testid="assistant-message"]')].map((el) => el.textContent ?? '');
    assert.equal(heads.length, 2);
    assert.ok(heads[0].includes(searches(2)) && heads[0].includes(pages(3)), '새 답 — 검색 2회 · 3곳 읽음');
    assert.ok(!heads[1].includes(searches(1)) && !heads[1].includes(searches(2)) && heads[1].includes(pages(3)), '옛 답 — 종전대로 읽은 곳만');
  });
});
