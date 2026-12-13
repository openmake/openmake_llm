/**
 * 다시 연 대화의 👍/👎(시안 D10) — 이력 응답이 답마다 피드백 키(clientMessageId)와 내가 남긴 마지막 신호(feedback)를 준다.
 *  - 다시 연 답에도 피드백 단추가 있고, 고른 쪽이 켜진다(aria-pressed · 채운 아이콘). 고른 뒤에는 다시 보내지 않는다.
 *  - 이번 브라우저에서 누른 답도 같은 모양 + 방금 누른 때만 "피드백 감사해요".
 *  - 키가 없는 답(REST · 분기로 복사한 답)은 종전처럼 단추가 없다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { openChatSession } from '../../apps/web/lib/open-chat-session';
import { savedFeedback } from '../../apps/web/lib/saved-answer';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type Routes, type View } from './install-harness';

const up = (doc: Document) => doc.querySelector<HTMLButtonElement>(`button[aria-label="${ko.chat.feedbackUp}"]`);
const down = (doc: Document) => doc.querySelector<HTMLButtonElement>(`button[aria-label="${ko.chat.feedbackDown}"]`);
const posts = (v: View) => v.calls.filter((c) => c.method === 'POST' && c.path === '/api/chat/feedback');

async function withList(routes: Routes, fn: (view: View, doc: Document) => Promise<void>) {
  useAppStore.getState().clearChat();
  useAppStore.setState({ isGenerating: false, currentSessionId: null });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const view = await mount(<QueryClientProvider client={client}><MessageList /></QueryClientProvider>, { 'GET /api/models': () => ok({ models: [] }), ...routes });
  try {
    await fn(view, view.window.document);
    assert.deepEqual(view.intlErrors, []);
  } finally {
    await view.cleanup();
    client.clear();
    useAppStore.getState().clearChat();
  }
}

test('savedFeedback — 답의 키는 화면 id 로, 내가 남긴 신호는 그대로 · user 행 · 키 없는 답은 없음', () => {
  assert.deepEqual(savedFeedback({ role: 'assistant', clientMessageId: 'm-1', feedback: 'thumbs_down' }), { id: 'm-1', feedback: 'thumbs_down' });
  assert.deepEqual(savedFeedback({ role: 'assistant', clientMessageId: 'm-1' }), { id: 'm-1' });
  assert.deepEqual(savedFeedback({ role: 'assistant' }), {});
  assert.deepEqual(savedFeedback({ role: 'user', clientMessageId: 'req-1' }), {});
});

test('다시 연 대화 — 내가 고른 👎 가 켜져 있고, 다시 누르지 못한다', async () => {
  await withList({
    'GET /api/chat/sessions/s1/messages': () => ok({ messages: [
      { id: 1, role: 'user', content: '질문' },
      { id: 2, role: 'assistant', content: '답', clientMessageId: 'm-1', feedback: 'thumbs_down' },
    ] }),
  }, async (view, doc) => {
    await act(async () => { assert.equal(await openChatSession('s1'), 'opened'); });
    await view.until(() => !!down(doc), '피드백 단추');
    const last = useAppStore.getState().chatHistory.at(-1)!;
    assert.equal(last.id, 'm-1');
    assert.equal(last.feedback, 'thumbs_down');
    assert.equal(down(doc)!.getAttribute('aria-pressed'), 'true');
    assert.equal(up(doc)!.getAttribute('aria-pressed'), 'false');
    assert.equal(down(doc)!.querySelector('svg')!.getAttribute('fill'), 'currentColor', '고른 쪽은 채운 아이콘');
    assert.equal(up(doc)!.getAttribute('aria-disabled'), 'true');
    assert.ok(down(doc)!.className.includes('text-accent'));
    await view.click(up(doc)!);
    await view.settle();
    assert.equal(posts(view).length, 0, '이미 고른 답은 다시 보내지 않는다');
    assert.ok(!view.text().includes(ko.chat.feedbackThanks), '감사 알림은 방금 누른 때만');
  });
});

test('다시 연 대화 — 아직 고르지 않은 답은 눌러 보낼 수 있다 · 키 없는 답은 단추가 없다', async () => {
  await withList({
    'GET /api/chat/sessions/s1/messages': () => ok({ messages: [
      { id: 1, role: 'user', content: '질문' },
      { id: 2, role: 'assistant', content: '키 없는 답' },
    ] }),
  }, async (view, doc) => {
    await act(async () => { await openChatSession('s1'); });
    await view.until(() => view.text().includes('키 없는 답'), '답');
    assert.ok(!up(doc), '키가 없으면 종전처럼 단추가 없다');
  });
  await withList({
    'GET /api/chat/sessions/s1/messages': () => ok({ messages: [
      { id: 1, role: 'user', content: '질문' },
      { id: 2, role: 'assistant', content: '답', clientMessageId: 'm-1' },
    ] }),
    'POST /api/chat/feedback': () => ok({ recorded: true }),
  }, async (view, doc) => {
    await act(async () => { await openChatSession('s1'); });
    await view.until(() => !!up(doc), '피드백 단추');
    assert.equal(up(doc)!.getAttribute('aria-pressed'), 'false');
    await view.click(up(doc)!);
    await view.until(() => posts(view).length === 1, 'POST');
    assert.deepEqual(posts(view)[0].body, { messageId: 'm-1', sessionId: 's1', signal: 'thumbs_up' });
    assert.equal(up(doc)!.getAttribute('aria-pressed'), 'true');
    assert.equal(doc.querySelector('[data-feedback-thanks]')?.textContent, ko.chat.feedbackThanks);
    assert.equal(doc.querySelector('[data-feedback-thanks]')?.getAttribute('role'), 'status');
  });
});
