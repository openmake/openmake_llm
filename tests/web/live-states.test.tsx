/**
 * 진행 중 · 중지 · 오류 상태와 토스트 꾸밈(시안 v2 — 감사 묶음 7) 가운데 보이던 것이 사라지지 않는 것. 동작 경로는 그대로다.
 * - L1 활동 줄 글자 secondary(fg-2), 움직임을 줄이면 멈춘 빛 대신 fg-2 한 색
 * - L6 흐르는 중 머리만 온 표 줄은 감춘다 — 끝나면(멈춤 포함) 받은 글 그대로
 * - L10 끊김 안내의 단추 28px · 13px
 * - L12 생각만 한 답 "생각 4초"
 * - L15 토스트 카드 46px · 되돌리기 단추 26px · 13px
 * - D9 동작 줄 순서 복사 · 다시 생성 · 분기 · 👍 · 👎
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { ToastHost } from '../../apps/web/components/toast-host';
import { useAppStore } from '../../apps/web/lib/store';
import { notify } from '../../apps/web/lib/toast';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type View } from './install-harness';

// 요소를 assert.equal(…, null) 로 비교하지 않는다 — 실패하면 보고기가 JSDOM 요소를 통째로 직렬화하다 멈춘다. 참/거짓으로 본다.

type ChatHistory = ReturnType<typeof useAppStore.getState>['chatHistory'];
const A = ko.chat.activity;
const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));
const q = (doc: Document, testId: string) => doc.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const classes = (el: Element | null | undefined) => (el?.getAttribute('class') ?? '').split(/\s+/);

async function withList(fn: (view: View, doc: Document) => Promise<void>) {
  useAppStore.getState().clearChat();
  useAppStore.setState({ isGenerating: false, activeTool: null, turnToolCalls: [], pendingChatApprovals: [], activeAgent: null, activeSkills: [], pendingServedModel: null, currentSessionId: 'sess-live' });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const view = await mount(<QueryClientProvider client={client}><MessageList /></QueryClientProvider>, { 'GET /api/models': () => ok({ models: [] }) });
  try {
    await fn(view, view.window.document);
    assert.deepEqual(view.intlErrors, []);
  } finally {
    await view.cleanup();
    client.clear();
    useAppStore.getState().clearChat();
    useAppStore.setState({ isGenerating: false, pendingServedModel: null, currentSessionId: null });
  }
}

async function set(view: View, patch: Partial<ReturnType<typeof useAppStore.getState>>) {
  await act(async () => useAppStore.setState(patch));
  await view.settle();
}

test('L1 — 활동 줄 글자는 fg-2, 움직임을 줄이면 흐르는 빛 대신 fg-2 한 색', async () => {
  await withList(async (view, doc) => {
    await set(view, { chatHistory: [{ role: 'user', content: '질문' }], isGenerating: true, turnStartedAt: Date.now() - 1_000 });
    assert.ok(classes(q(doc, 'activity-line')).includes('text-fg-2'), `활동 줄: ${q(doc, 'activity-line')?.className}`);
    const label = q(doc, 'activity-label')!;
    assert.equal(label.getAttribute('data-shimmer'), 'on');
    for (const c of ['text-transparent', 'motion-reduce:bg-none', 'motion-reduce:text-fg-2', 'motion-reduce:[animation:none]']) {
      assert.ok(classes(label).includes(c), `활동 문구에 ${c} 없음: ${label.className}`);
    }
  });
});

test('L10 — 멈춤 · 오류 안내의 다시 생성 · 다시 시도 단추는 28px · 13px(터치 44px)', async () => {
  await withList(async (view, doc) => {
    const answer = { role: 'assistant' as const, content: '받은 데까지', servedModel: 'qwen-test', elapsedMs: 4_000, sources: [{ n: 1, title: '출처', url: 'https://example.com/1', snippet: '' }] };
    for (const notice of [
      { role: 'system' as const, notice: true, noticeKind: 'stopped' as const, content: ko.chatSocket.streamStopped },
      { role: 'system' as const, notice: true, noticeKind: 'error' as const, content: '오류: 끊김' },
    ]) {
      await set(view, { chatHistory: [{ role: 'user', content: '질문' }, answer, notice] });
      const note = q(doc, notice.noticeKind === 'error' ? 'answer-error' : 'answer-stopped')!;
      assert.ok(note, `${notice.noticeKind} 안내`);
      assert.ok(view.text().includes('받은 데까지'), '받은 본문은 남는다');
      const retry = note.querySelector('button')!;
      assert.ok(retry, '다시 생성/다시 시도 단추는 안내 안에 그대로');
      for (const c of ['min-h-7', 'text-[13px]', 'pointer-coarse:min-h-11']) assert.ok(classes(retry).includes(c), `안내 단추에 ${c} 없음: ${retry.className}`);
      for (const c of ['min-h-8', 'text-xs']) assert.equal(classes(retry).includes(c), false, `안내 단추에 ${c} 가 남았다`);
    }
  });
});

test('L12 — 생각만 한 답은 "생각 N초", D9 — 동작 줄은 복사 · 다시 생성 · 분기 · 👍 · 👎', async () => {
  await withList(async (view, doc) => {
    const finished: ChatHistory = [
      { role: 'user', content: '질문' },
      { role: 'assistant', content: '답', reasoning: '생각', elapsedMs: 4_200, id: 'client-msg-1', dbId: 41, servedModel: 'qwen-test' },
    ];
    await set(view, { chatHistory: finished });
    assert.equal(q(doc, 'turn-summary-text')!.textContent, fill(A.summary.thoughtSeconds, { count: 4 }));
    const answer = q(doc, 'assistant-message')!;
    const order = [...answer.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label')).filter((l) => l !== null && l !== ko.chat.activity.summary.thought);
    const expected = [ko.chat.copyMessage, ko.chat.regenerate, ko.chat.branchHere, ko.chat.feedbackUp, ko.chat.feedbackDown];
    assert.deepEqual(order.filter((l) => expected.includes(l!)), expected);
  });
});

test('D16 — 모바일 틀(lg 아래)에선 답 아래 메타를 숨긴다(데스크톱은 그대로)', async () => {
  await withList(async (view, doc) => {
    await set(view, { chatHistory: [{ role: 'user', content: '질문' }, { role: 'assistant', content: '끝난 답', servedModel: 'qwen-test', elapsedMs: 3_100 }] });
    const meta = q(doc, 'answer-meta')!;
    assert.ok(meta.textContent!.includes('qwen-test'));
    assert.ok(classes(meta).includes('max-lg:hidden'), `메타: ${meta.className}`);
    assert.ok(classes(meta).includes('flex'), 'lg 이상은 그대로 보인다');
  });
});

test('L6 — 흐르는 중 머리만 온 표 줄은 감추고, 표가 되거나 흐르기가 끝나면(멈춤) 그대로 보인다', async () => {
  await withList(async (view, doc) => {
    const head = '표 앞 단락이에요.\n\n| 상황 | 첫 토큰 지연 |\n';
    await set(view, { isGenerating: true, turnStartedAt: Date.now(), chatHistory: [{ role: 'user', content: '질문' }, { role: 'assistant', content: head, streaming: true }] });
    assert.ok(view.text().includes('표 앞 단락이에요.'));
    assert.ok(!view.text().includes('| 상황'), '원문 표 머리가 보이지 않는다');
    assert.ok(!doc.querySelector('table'));

    await set(view, { chatHistory: [{ role: 'user', content: '질문' }, { role: 'assistant', content: `${head}|---|---|\n| 긴 공통`, streaming: true }] });
    const th = [...doc.querySelectorAll('table th')].map((c) => c.textContent);
    assert.deepEqual(th, ['상황', '첫 토큰 지연'], '구분 줄이 오면 표로 그린다');
    assert.ok(doc.querySelector('table td')?.textContent?.includes('긴 공통'), '덜 온 행도 행으로 보인다');

    // 머리만 온 채로 멈췄다 — 흐르기가 끝나면 받은 글이 하나도 사라지지 않는다
    await set(view, {
      isGenerating: false,
      chatHistory: [{ role: 'user', content: '질문' }, { role: 'assistant', content: head }, { role: 'system', notice: true, noticeKind: 'stopped', content: ko.chatSocket.streamStopped }],
    });
    assert.ok(view.text().includes('| 상황 | 첫 토큰 지연 |'), '끊긴 답은 받은 원문 그대로');
  });
});

test('L15 — 토스트 카드는 시안 높이 46 · 좌우 14/12 — 위아래 13(Astryx 는 끝 단추를 글줄 안에 겹친다, 기본 16)', () => {
  const css = readFileSync(join(process.cwd(), 'apps/web/app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const at = css.indexOf('\n.astryx-toast {\n');
  assert.ok(at >= 0, '.astryx-toast 규칙(층 밖)');
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('\n}', at));
  assert.match(body, /padding:\s*13px 12px 13px 14px;/);
});

test('L15 — 토스트 되돌리기 단추는 26px · 13px(터치는 44px)', async () => {
  const view = await mount(
    <PathnameContext.Provider value="/">
      <ToastHost />
    </PathnameContext.Provider>,
    {},
  );
  try {
    await act(async () => notify({ message: '폴더로 옮겼어요', tone: 'success', action: { label: '되돌리기', onAction() {} } }));
    await view.settle();
    const undo = view.byText('button', '되돌리기')!;
    assert.ok(undo, '되돌리기 단추');
    for (const c of ['h-[26px]', 'text-[13px]', 'pointer-coarse:h-11']) assert.ok(classes(undo).includes(c), `되돌리기에 ${c} 없음: ${undo.className}`);
    for (const c of ['h-8', 'text-sm']) assert.equal(classes(undo).includes(c), false, `되돌리기에 ${c} 가 남았다`);
    assert.deepEqual(view.intlErrors, []);
  } finally {
    await view.cleanup();
  }
});
