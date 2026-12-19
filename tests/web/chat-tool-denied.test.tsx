/**
 * 승인을 받지 못한 도구 호출의 카드(2026-12-19) — 서버가 시작 없이 거절 결과(summary.denied·deniedReason)를 보내면
 * 펼친 단계에 "이름 · 거절됨 · 사유" 줄이 "실패"와 다른 글·모양(warn)으로 보인다. 거절된 검색·읽기는 "웹 검색"·"페이지 N곳 읽음"에
 * 섞이지 않고, 요약 알약은 "도구 N회" 로 센다.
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
const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));
const q = (doc: Document, testId: string) => doc.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const toolList = (doc: Document) => doc.querySelector(`ul[aria-label="${T.label}"]`);
const classes = (el: Element) => el.className.split(/\s+/);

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

test('거절된 호출은 "실패"와 다른 줄 — "이름 · 거절됨 · 사유", data-step-status="denied", 검색·읽기여도 따로 한 줄', async () => {
  const deniedText = 'Error: 사용자가 도구 web_fetch 실행을 승인하지 않았습니다.';
  await withList(async (view, doc) => {
    await act(async () => useAppStore.setState({
      chatHistory: [
        { role: 'user', content: '질문' },
        {
          role: 'assistant',
          content: '답',
          toolCalls: [
            { toolName: 'web_fetch', status: 'denied', deniedReason: 'user', args: '{"url":"https://example.com/a"}', preview: deniedText },
            { toolName: 'web_scrape', status: 'denied', deniedReason: 'timeout', args: '{"url":"https://example.com/b"}' },
            { toolName: 'web_search', status: 'denied', deniedReason: 'unattended', args: '{"query":"q"}' },
            { toolName: 'srv::create_item', status: 'denied', deniedReason: 'policy_floor' },
            { toolName: 'bash', status: 'denied' },
            { toolName: 'notion::query', status: 'error', durationMs: 1_500 },
          ],
        },
      ],
    }));
    await view.settle();
    // 요약 알약 — 거절 다섯과 실패 하나 모두 "도구 N회"(하지 않은 검색·읽지 않은 곳으로 세지 않는다)
    assert.equal(q(doc, 'turn-summary-text')!.textContent, fill(ko.chat.activity.summary.tools, { count: 6 }));

    await view.click(q(doc, 'turn-summary')!);
    const steps = [...toolList(doc)!.querySelectorAll<HTMLElement>(':scope > li')];
    assert.deepEqual(steps.map((li) => li.getAttribute('data-step-kind')), ['tool', 'tool', 'tool', 'tool', 'tool', 'tool'], '거절된 읽기·검색은 "페이지 N곳 읽음"·"웹 검색" 줄에 섞이지 않는다');
    assert.deepEqual(steps.map((li) => li.getAttribute('data-step-status')), ['denied', 'denied', 'denied', 'denied', 'denied', 'error']);

    const name = (li: HTMLElement) => li.querySelector('span.font-mono')!.textContent;
    const label = (li: HTMLElement) => li.querySelector<HTMLElement>('span.truncate')!;
    assert.deepEqual(steps.slice(0, 5).map(name), ['web_fetch', 'web_scrape', 'web_search', 'srv::create_item', 'bash']);
    assert.deepEqual(steps.slice(0, 5).map((li) => label(li).textContent), [
      `· ${T.denied} · ${T.deniedUser}`,
      `· ${T.denied} · ${T.deniedTimeout}`,
      `· ${T.denied} · ${T.deniedNoChannel}`,
      `· ${T.denied} · ${T.deniedPolicy}`,
      `· ${T.denied}`,
    ], '실행하지 않았으니 시간은 없고, 사유를 모르면 "거절됨" 만');
    assert.ok(label(steps[5]).textContent!.includes(T.failed), '실패는 종전대로 "실패"');

    // 모양 — 거절은 warn(점·글), 실패는 danger
    assert.ok(classes(steps[0]).includes('before:bg-warn'));
    assert.ok(classes(label(steps[0])).includes('text-warn'));
    assert.ok(!classes(label(steps[0])).includes('text-danger'));
    assert.ok(classes(steps[5]).includes('before:bg-danger'));

    // 펼치면 인자와 모델에게 돌려준 거절 글 — 결과 칸은 실패색이 아니다
    const details = steps[0].querySelector('details')!;
    assert.ok(details, '인자·미리보기가 있는 거절 줄은 펼칠 수 있다');
    assert.ok(details.textContent!.includes('{"url":"https://example.com/a"}'));
    const pres = details.querySelectorAll('pre');
    assert.equal(pres[1].textContent, deniedText);
    assert.ok(!classes(pres[1]).includes('text-danger'));
  });
});

test('생성 중 거절 결과(시작 알림 없음)가 오면 실행 중 카드를 닫지 않고 거절 줄을 더한다', async () => {
  await withList(async (view, doc) => {
    await act(async () => {
      useAppStore.setState({ chatHistory: [{ role: 'user', content: '질문' }] });
      useAppStore.getState().toolCallStarted('web_search');
      useAppStore.getState().toolCallFinished('bash', { ok: false, durationMs: 0, denied: true, deniedReason: 'user', preview: 'Error: x' });
    });
    await view.settle();
    assert.deepEqual(useAppStore.getState().turnToolCalls.map((c) => [c.toolName, c.status, c.deniedReason]), [
      ['web_search', 'running', undefined],
      ['bash', 'denied', 'user'],
    ]);
    const steps = [...toolList(doc)!.querySelectorAll<HTMLElement>(':scope > li')];
    assert.deepEqual(steps.map((li) => li.getAttribute('data-step-status')), ['running', 'denied']);
  });
});

test('거절 카드 문구는 5개 로케일 모두에 있다', () => {
  const keys = ['denied', 'deniedUser', 'deniedTimeout', 'deniedNoChannel', 'deniedPolicy'] as const;
  for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de })) {
    const cards = messages.chat.toolCards as Record<string, unknown>;
    for (const key of keys) {
      assert.equal(typeof cards[key], 'string', `${locale} chat.toolCards.${key}`);
      assert.ok((cards[key] as string).trim(), `${locale} chat.toolCards.${key} 가 비었다`);
    }
  }
});
