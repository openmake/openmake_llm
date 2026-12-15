/**
 * 시안 맞춤 묶음 2 — 채팅 머리줄 · 입력창 · 안내 문구 · 생성 중 표시(design/web-app-mockup assets/v2 app.css · ui.js).
 *
 * - 머리줄(.x-top): 높이 52 · 선 없음 · 좌우 16/12. 오른쪽 단추는 ghost sm(28 · 13px · 모서리 8, 터치 44) — G3 · G5 · G6.
 * - 빈 화면 머리줄에는 제목이 없다(화면낭독기용 h1 은 남긴다) · 꺼진 공유 단추도 없다 — E1 · G6.
 * - 입력창: 폭 760(+ 좌우 16), sm 부터 글자 15.5/1.6 · 안쪽 여백 16/14/10/18 · 보내기 34 · 모델 칩 13px — E3 · E4 · E6 · D15.
 * - 읽기 폭: 본문 680(+ 좌우 16) — 입력창보다 양쪽 40 씩 좁다(D3). 빈 화면 기둥(인사 · 빠른 시작 · 이어서 하기)은 입력창 폭.
 * - 안내 문구 12/1.45(D14) · 생성 중 테두리는 파랑 → 초록 고리(포커스 링 없음, L4) · 흐르는 답 끝은 숨 쉬는 점(L5).
 * 좁은 폭(<sm) 입력창은 종전 그대로다(모바일 시안 값은 다른 묶음 · #2447 한 줄 규칙). JSDOM 은 배치를 계산하지 않으므로
 * 실제 치수는 Playwright 로 쟀다(보고서 mockup-chat.md) — 여기서는 그 치수를 만드는 클래스 계약을 고정한다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { ChatHeaderTitle } from '../../apps/web/components/chat/chat-header-title';
import { ConversationShareButton } from '../../apps/web/components/chat/conversation-share-button';
import { ArtifactToggle } from '../../apps/web/components/chat/artifact-toggle';
import { CompareEntry } from '../../apps/web/components/chat/empty-hero';
import { ChatScrollArea } from '../../apps/web/components/chat/chat-scroll-area';
import { withComposer, type Harness } from './composer-socket-harness';
import { mount, ok } from './install-harness';

const classes = (el: Element | null) => new Set((el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean));
const hasAll = (el: Element | null, list: string[], what: string) => {
  const c = classes(el);
  for (const x of list) assert.ok(c.has(x), `${what}: ${x}`);
};
const src = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

function Wrap({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </AppRouterContext.Provider>
  );
}
const resetChat = () =>
  useAppStore.setState({ chatHistory: [], currentSessionId: null, knownSessionTitle: null, artifacts: [], artifactPanelOpen: false, isGenerating: false });

test('머리줄 — 시안 .x-top: 높이 52 · 아래 선 없음 · 좌우 16/12, 제목은 시안 제목 단추(안쪽 8)와 같은 x, 오른쪽 단추 사이 4', () => {
  // page.tsx 는 서버 컴포넌트라 여기서 그리지 않고 소스로 본다(chat-header-title.test 와 같은 방식)
  const page = src('apps/web/app/(workspace)/page.tsx');
  const header = /<header className="([^"]+)"/.exec(page)?.[1] ?? '';
  const c = new Set(header.split(/\s+/));
  for (const x of ['h-[52px]', 'pl-4', 'pr-3', 'items-center']) assert.ok(c.has(x), `머리줄 ${x}`);
  for (const x of ['h-14', 'border-b', 'px-5']) assert.ok(!c.has(x), `종전 ${x} 없음`);
  // 좁은 화면(max-lg)만 제목을 가운데로 — lg 이상 클래스는 종전 그대로
  assert.match(page, /<div className="min-w-0 max-lg:flex max-lg:flex-1 max-lg:justify-center">\s*<ChatHeaderTitle \/>/, '제목 묶음');
  // 안쪽 8 은 제목이 맡는다 — 저장된 대화는 제목 단추(시안 .x-title 좌우 8), 그 밖은 같은 여백의 h1 글자(G4)
  const title = src('apps/web/components/chat/chat-header-title.tsx');
  assert.match(title, /const TITLE_BUTTON =\s*"[^"]*\bh-8\b[^"]*\bpx-2\b[^"]*"/, '제목 단추 높이 32 · 좌우 8');
  assert.match(title, /<h1 className=\{cn\("truncate px-2 /, '제목을 모르는 h1 도 좌우 8 — 글자 x 가 같다');
  assert.match(page, /<div className="flex shrink-0 items-center gap-1">\s*<CompareEntry \/>/, '오른쪽 단추 사이 4(시안 .x-top .r)');
});

test('머리줄 단추 — 공유 · 아티팩트 · 모델 비교는 시안 ghost sm(28 · 13px · 모서리 8, 터치 44), 테두리 · 바탕 없음', async () => {
  resetChat();
  useAppStore.setState({
    currentSessionId: 's1',
    chatHistory: [{ role: 'user', content: '질문' }] as never,
    artifacts: [{ id: 'a1' }] as never,
  });
  const v = await mount(<Wrap><ConversationShareButton /><ArtifactToggle /></Wrap>, {});
  try {
    const doc = v.window.document;
    const share = [...doc.querySelectorAll('button')].find((b) => b.textContent?.includes(ko.conversationShare.button))!;
    const toggle = doc.querySelector('button[aria-pressed]')!;
    for (const [el, name] of [[share, '공유'], [toggle, '아티팩트']] as const) {
      hasAll(el, ['inline-flex', 'min-h-7', 'px-2.5', 'text-[13px]', 'font-medium', 'rounded-[var(--radius-element)]', 'pointer-coarse:min-h-11'], name);
      for (const x of ['border', 'border-border', 'bg-surface-2', 'text-xs', 'py-1', 'h-7']) assert.ok(!classes(el).has(x), `${name}: 종전 ${x} 없음`);
      assert.ok(classes(el.querySelector('svg')).has('h-[15px]'), `${name}: 아이콘 15`);
    }
    // 아티팩트 패널이 열리면 눌림 표시(강조 바탕) — 모양은 그대로
    await v.click(toggle);
    hasAll(toggle, ['bg-accent-soft', 'text-accent', 'min-h-7'], '눌린 아티팩트');
  } finally {
    await v.cleanup();
    resetChat();
  }

  const e = await mount(<Wrap><CompareEntry /></Wrap>, {});
  try {
    const link = e.window.document.querySelector('a[href="/compare"]')!;
    assert.ok(link, '빈 화면에는 모델 비교');
    hasAll(link, ['inline-flex', 'min-h-7', 'px-2.5', 'text-[13px]', 'font-medium', 'rounded-[var(--radius-element)]', 'pointer-coarse:min-h-11'], '모델 비교');
    for (const x of ['min-h-9', 'text-sm', 'rounded-lg']) assert.ok(!classes(link).has(x), `모델 비교: 종전 ${x} 없음`);
  } finally {
    await e.cleanup();
  }
});

test('빈 화면 머리줄 — "새 대화" 제목은 화면에서 감추고(화면낭독기용 h1 은 남김), 메시지가 생기면 보인다', async () => {
  resetChat();
  const v = await mount(<Wrap><ChatHeaderTitle /></Wrap>, {});
  try {
    const h1 = () => v.window.document.querySelector('h1')!;
    assert.equal(h1().textContent, ko.sidebar.newChat, '쪽 제목은 그대로 "새 대화"');
    assert.ok(classes(h1()).has('sr-only'), '빈 화면에서는 화면에 보이지 않는다(시안 빈 화면 머리줄에 제목 없음)');

    // 첫 질문을 보낸 뒤(세션 · 제목은 아직 모름) — 첫 질문 앞부분이 임시 제목(L8)
    await act(async () => { useAppStore.setState({ chatHistory: [{ role: 'user', content: '질문' }] as never }); });
    assert.equal(h1().textContent, '질문');
    assert.ok(!classes(h1()).has('sr-only'), '대화 중에는 보인다');

    // 제목을 아는 대화를 열고 있는 중(목록 · 메시지를 받기 전)에도 제목은 보인다
    await act(async () => {
      useAppStore.setState({ chatHistory: [], currentSessionId: 's9', knownSessionTitle: { sessionId: 's9', title: '연 대화' } });
    });
    // 저장된 대화의 제목은 단추(▾ 메뉴) — 쪽 제목의 이름은 단추 안 제목 글자(aria-labelledby)
    const labelled = v.window.document.getElementById(h1().getAttribute('aria-labelledby') ?? '');
    assert.equal(labelled?.textContent, '연 대화');
    assert.ok(!classes(h1()).has('sr-only'), '제목을 알면 빈 상태여도 보인다');
  } finally {
    await v.cleanup();
    resetChat();
  }
});

const composerRoot = (h: Harness) => h.textarea().parentElement!;
const composerColumn = (h: Harness) => composerRoot(h).parentElement!;
const doc = (h: Harness) => h.view.window.document;

test('입력창 — 폭 760(+ 좌우 16), sm 부터 시안 글자 15.5/1.6 · 안쪽 여백 16/14/10/18 · 보내기 34 · 모델 칩 13px', async () => {
  resetChat();
  await withComposer(async (h) => {
    hasAll(composerColumn(h), ['mx-auto', 'w-full', 'max-w-[49.5rem]', 'px-4', 'sm:pb-[max(1.125rem,env(safe-area-inset-bottom))]'], '입력창 기둥');
    assert.ok(!classes(composerColumn(h)).has('max-w-3xl'), '종전 768(안쪽 736) 아님');

    const ta = h.textarea();
    hasAll(ta, ['sm:text-[15.5px]', 'sm:leading-[1.6]', 'sm:pt-4', 'sm:pb-2.5', 'sm:pl-[18px]', 'sm:pr-3.5'], '글자 칸(sm)');
    // 좁은 폭은 종전 값 그대로 — 모바일 시안 값 · 한 줄 규칙(#2447)은 다른 묶음
    hasAll(ta, ['text-[15px]', 'leading-relaxed', 'pt-3.5', 'px-[1.125rem]'], '글자 칸(좁은 폭)');
    hasAll(ta, ['min-h-[3.25rem]', 'sm:min-h-[4.125rem]'], '빈 화면 글자 칸 최소 높이(시안 14 + 52)');

    const row = ta.nextElementSibling!;
    hasAll(row, ['sm:pl-[18px]', 'sm:pr-3.5', 'sm:pt-0', 'pb-2.5'], '아래 줄(sm) — 입력창 안쪽 여백에 맞춘다');

    const send = doc(h).querySelector(`button[aria-label="${ko.composer.send}"]`)!;
    hasAll(send, ['h-9', 'w-9', 'sm:h-[34px]', 'sm:w-[34px]', 'pointer-coarse:h-11', 'pointer-coarse:w-11'], '보내기');
    const plus = doc(h).querySelector(`button[aria-label="${ko.composer.plusMenu.label}"]`)!;
    hasAll(plus, ['h-8', 'w-8'], '+ 단추는 32 그대로');
    assert.ok(!classes(plus).has('sm:h-[34px]'), '+ 단추는 보내기 크기를 따라가지 않는다');

    const model = doc(h).querySelector('[data-model-chip]');
    if (model) {
      hasAll(model, ['text-[13px]', 'gap-[7px]', 'pointer-coarse:h-11'], '모델 칩');
      assert.ok(!classes(model).has('text-xs'), '모델 칩 종전 12px 아님');
      assert.ok(classes(model.querySelector('span[aria-hidden]')).has('h-[7px]'), '모델 점 7');
    }
  });
  resetChat();
});

test('안내 문구 — 대화 중에만, 시안 .x-disc 12/1.45', async () => {
  resetChat();
  await withComposer(async (h) => {
    const disc = () => [...doc(h).querySelectorAll('p')].find((p) => p.textContent === ko.composer.disclaimer) ?? null;
    assert.ok(disc() === null, '빈 화면에는 안내 문구 없음(종전 그대로)');
    await act(async () => { useAppStore.setState({ chatHistory: [{ role: 'user', content: '질문' }] as never }); });
    hasAll(disc(), ['text-xs', 'leading-[1.45]', 'text-center', 'mt-2'], '안내 문구');
    assert.ok(!classes(disc()).has('text-[11px]'), '종전 11px 아님');
  });
  resetChat();
});

test('생성 중 입력창 — 포커스 링 대신 파랑 → 초록 → 강조색 고리(빈 구간 없음, 불투명 .9). 끝나면 포커스 링이 돌아온다', async () => {
  resetChat();
  await withComposer(async (h) => {
    const FOCUS = 'has-[textarea:focus]:[box-shadow:var(--sh-float,0_0_0_1px_var(--border),var(--sh-2)),0_0_0_4px_var(--accent-ring)]';
    assert.ok(classes(composerRoot(h)).has(FOCUS), '평소에는 입력 중 강조 링');
    assert.ok(doc(h).querySelector('[data-composer-glow]') === null, '평소에는 고리 없음');

    await act(async () => { useAppStore.setState({ chatHistory: [{ role: 'user', content: '질문' }] as never, isGenerating: true }); });
    assert.ok(!classes(composerRoot(h)).has(FOCUS), '생성 중에는 강조 링을 겹치지 않는다(굵은 파란 빛이 되던 것)');
    const glow = doc(h).querySelector('[data-composer-glow]');
    assert.ok(glow, '생성 중 고리');
    hasAll(glow, ['opacity-90', '-inset-[1.5px]', '-z-10', 'pointer-events-none'], '고리 바깥');
    assert.equal(glow.getAttribute('aria-hidden'), 'true');
    const spin = glow.firstElementChild!;
    hasAll(spin, ['bg-[conic-gradient(var(--mk-blue-a),var(--mk-green-a),var(--accent),var(--mk-blue-a))]', 'animate-[spin_4s_linear_infinite]'], '도는 그라데이션');
    assert.ok(![...classes(spin)].some((c) => c.includes('transparent')), '빈 구간(transparent) 없는 고리');

    await act(async () => { useAppStore.setState({ isGenerating: false }); });
    assert.ok(classes(composerRoot(h)).has(FOCUS), '끝나면 강조 링');
    assert.ok(doc(h).querySelector('[data-composer-glow]') === null);
  });
  resetChat();
});

test('읽기 폭 · 흐르는 답 끝 — 본문 680(+ 좌우 16), 끝 표시는 숨 쉬는 8px 점(파랑 → 초록)', async () => {
  resetChat();
  await withComposer(async (h) => {
    await act(async () => {
      useAppStore.setState({
        chatHistory: [{ role: 'user', content: '질문' }, { role: 'assistant', content: '흐르는 답', streaming: true }] as never,
        isGenerating: true,
      });
    });
    await h.view.settle();
    const list = doc(h).querySelector('[aria-busy]')!;
    hasAll(list, ['mx-auto', 'w-full', 'max-w-[44.5rem]', 'px-4'], '메시지 목록');
    assert.ok(!classes(list).has('max-w-3xl'), '종전 768(본문 736) 아님');

    const tail = doc(h).querySelector('[data-stream-tail]');
    assert.ok(tail, '흐르는 중 끝 표시');
    hasAll(tail, ['inline-block', 'h-2', 'w-2', 'rounded-full', 'ml-1', 'align-[1px]', 'bg-[linear-gradient(135deg,var(--mk-blue-a),var(--mk-green-a))]', 'animate-[stream-tail-breathe_1.2s_ease-in-out_infinite]'], '끝 점');
    assert.equal(tail.getAttribute('aria-hidden'), 'true', '꾸밈 — 진행 알림은 StreamStatusAnnouncer 가 맡는다');
    assert.ok(doc(h).querySelector('span.animate-pulse.bg-accent.w-1\\.5') === null, '종전 파란 막대 커서 없음');

    await act(async () => {
      useAppStore.setState({ chatHistory: [{ role: 'user', content: '질문' }, { role: 'assistant', content: '끝난 답' }] as never, isGenerating: false });
    });
    assert.ok(doc(h).querySelector('[data-stream-tail]') === null, '끝나면 점이 사라진다');
  }, {}, { withMessages: true });
  resetChat();

  // 숨 쉬기 — 작아지며(0.6) 옅어진다(0.5). 움직임 줄이기는 globals.css 의 전역 규칙이 끈다
  const css = src('apps/web/app/globals.css');
  assert.match(css, /@keyframes stream-tail-breathe\s*\{\s*50%\s*\{\s*transform:\s*scale\(0\.6\);\s*opacity:\s*0\.5;\s*\}\s*\}/);
});

test('빈 화면 기둥 — 인사 · 빠른 시작이 입력창과 같은 폭(760 + 좌우 16), 스크롤 상자는 본문 기둥 폭', async () => {
  resetChat();
  await withComposer(async (h) => {
    const column = composerColumn(h);
    const quick = doc(h).querySelector('button.min-h-14')?.parentElement ?? null;
    assert.ok(quick, '빠른 시작 줄');
    const hero = doc(h).querySelector('h2')?.parentElement ?? null;
    for (const [el, name] of [[column, '입력창'], [quick, '빠른 시작'], [hero, '인사']] as const) {
      hasAll(el, ['mx-auto', 'w-full', 'max-w-[49.5rem]', 'px-4'], name);
    }
  }, { 'GET /api/chat/sessions': () => ok({ sessions: [] }) }, { withMessages: true });
  resetChat();

  // 이어서 하기 · 켠 컨텍스트 칩 — 소스로(데이터가 있어야 그려진다)
  assert.match(src('apps/web/components/chat/recent-work.tsx'), /data-testid="recent-work" className="[^"]*\bmax-w-\[49\.5rem\][^"]*\bpx-4\b/);
  assert.match(src('apps/web/components/chat/active-context.tsx'), /className="mx-auto flex w-full max-w-\[49\.5rem\][^"]*\bpx-4\b/);

  const v = await mount(<ChatScrollArea><p>메시지</p></ChatScrollArea>, {});
  try {
    const scroller = v.window.document.querySelector('.overflow-y-auto')!;
    hasAll(scroller, ['max-w-[44.5rem]', 'w-full', 'overflow-y-auto'], '스크롤 상자 — 메시지 목록과 같은 폭이라 스크롤바가 본문 옆에 붙는다');
  } finally {
    await v.cleanup();
  }
});
