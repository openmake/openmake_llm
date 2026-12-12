/**
 * 시안 맞춤 묶음 6 — 아티팩트 패널 · 카드의 시안 모양(시안 assets/v2 app.css · ui.js X.panel / X.artcard).
 *
 * - 코드 탭(AR7): 줄 번호 보기 하나(.x-codev 12.5px · 행간 1.75 · 번호 칸 44). 답 본문용 코드 블록(머리 · 줄바꿈 · 복사)을
 *   보기 칸 안에 또 넣지 않아 복사 단추는 탭 줄 하나뿐이다. 탭 줄이 없는 갤러리 모달(preview)은 코드 블록 그대로.
 * - 전체 화면(AR12): 대화 머리줄(52) 아래를 채운다 — 머리줄을 가리지 않는다.
 * - 버전 칩(AR14): 좁은 화면에서도 "v2 · 시각"을 보인다.
 * - 대화 속 카드(AR4): 420 · 높이 62 · 모서리 12 · 안쪽 선, 열린 카드는 옅은 강조 바탕 + 강조색 55% 선, 다크 surface-2.
 * - 댓글 입력(AR10): 한 줄(34) · 모서리 8 · 입력 테두리.
 * 버전 메뉴 순서(AR8, 최신이 위)는 artifact-panel-layout · artifact-panel-versions 시험이 고정한다.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import { ArtifactPanel, ArtifactBody } from '../../apps/web/components/chat/artifact-panel';
import { ArtifactChip } from '../../apps/web/components/chat/artifact-chip';
import { ArtifactComments } from '../../apps/web/components/chat/artifact-comments';
import { ApiClient } from '../../apps/web/lib/api-client';
import { useAppStore, type Artifact } from '../../apps/web/lib/store';

const page: Artifact = { id: 'page', kind: 'html', title: '대시보드', lang: 'html', content: '<!doctype html>\n<p>첫 줄</p>\n<p>끝</p>\n', streaming: false };

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** jsdom + store 초기화. versions 는 created_at 이 있는 버전 목록(시각 표시용). */
async function mount(t: TestContext, node: React.ReactNode, state: Partial<ReturnType<typeof useAppStore.getState>> = {}, versions: { version: number; created_at?: string }[] = [{ version: 1 }]) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), dom.window.location.href);
    if (pathname.endsWith('/versions')) return Response.json({ success: true, data: { versions } });
    return Response.json({ success: true, data: {} });
  });
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({ currentSessionId: 's1', ...state });
  const root = createRoot(dom.window.document.getElementById('root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
  });
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>);
    await settle();
  });
  const $ = <T extends Element = HTMLElement>(selector: string) => dom.window.document.querySelector<T & Element>(selector);
  const click = (el: Element) => act(async () => {
    (el as HTMLElement).click();
    await settle();
  });
  return { dom, $, click };
}

const openPanel = (t: TestContext, artifact: Artifact, versions?: { version: number; created_at?: string }[]) =>
  mount(t, <ArtifactPanel />, { artifacts: [artifact], activeArtifactId: artifact.id, artifactPanelOpen: true }, versions);

const classes = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);

test('코드 탭은 줄 번호 보기 하나다 — 코드 블록을 겹쳐 넣지 않고 복사 단추는 탭 줄의 하나뿐', async (t) => {
  const ui = await openPanel(t, page);
  const codeTab = [...ui.dom.window.document.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent?.includes('코드'));
  assert.ok(codeTab);
  await ui.click(codeTab);

  const view = ui.$('[role="tabpanel"] [data-code-lines]');
  assert.ok(view, 'line-numbered code view in the code tab');
  assert.ok(ui.$('[role="tabpanel"] [data-code-block]') === null, 'no chat code block (header · wrap · copy) inside the panel');
  // 내보내기 메뉴의 "내용 복사" 항목(menuitem)은 단추 줄이 아니다
  const copies = [...ui.dom.window.document.querySelectorAll('aside button:not([role^="menuitem"])')].filter((b) => /복사/.test(b.textContent ?? ''));
  assert.equal(copies.length, 1, 'only the tab-bar copy button');

  // 시안 .x-codev — 12.5px · 행간 1.75 · 위아래 12, 번호 칸 44(오른쪽 16) · 흐린 번호
  for (const c of ['font-mono', 'text-[12.5px]', 'leading-[1.75]', 'py-3']) assert.ok(classes(view).includes(c), `code view ${c}`);
  const gutter = view.querySelector('pre[aria-hidden]');
  assert.ok(gutter);
  assert.equal(gutter.textContent, '1\n2\n3', 'one number per line (the trailing newline is not a line)');
  for (const c of ['w-11', 'pr-4', 'select-none', 'text-right', 'text-muted', 'opacity-70', 'leading-[1.75]']) assert.ok(classes(gutter).includes(c), `gutter ${c}`);
  const codePre = view.querySelector('pre:not([aria-hidden])');
  assert.ok(codePre);
  assert.ok(classes(codePre).includes('leading-[1.75]'), 'code lines use the gutter line height (the reset gives pre 1.65)');
  const code = codePre.querySelector('code');
  assert.ok(code && classes(code).includes('hljs'), 'syntax highlighting stays');
  // 마크다운 → HTML 변환이 code 끝에 줄바꿈 하나를 붙인다(pre 끝 줄바꿈은 빈 줄을 그리지 않는다)
  assert.equal(code.textContent, '<!doctype html>\n<p>첫 줄</p>\n<p>끝</p>\n');
});

test('본문에 ``` 가 들어 있어도 줄 번호 보기는 원문 전체를 그린다', async (t) => {
  const md: Artifact = { id: 'md', kind: 'markdown', title: '안내', lang: null, content: '앞\n```js\nconst a = 1;\n```\n뒤', streaming: false };
  const ui = await openPanel(t, md);
  const codeTab = [...ui.dom.window.document.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent?.includes('코드'));
  await ui.click(codeTab!);
  const view = ui.$('[data-code-lines]');
  assert.ok(view);
  assert.equal(view.querySelector('pre[aria-hidden]')?.textContent, '1\n2\n3\n4\n5');
  assert.equal(view.querySelector('pre:not([aria-hidden]) code')?.textContent, `${md.content}\n`, 'an inner fence does not close the view early');
});

test('생성 중(코드 탭만 열림)에도 줄 번호 보기다', async (t) => {
  const ui = await openPanel(t, { ...page, content: '<p>', streaming: true });
  const view = ui.$('[data-code-lines]');
  assert.ok(view, 'streaming shows the line-numbered view');
  assert.ok(ui.$('[data-code-block]') === null);
  assert.equal(view.querySelector('pre[aria-hidden]')?.textContent, '1');
});

test('code 종류의 코드 탭도 줄 번호 보기 — 탭 줄이 없는 갤러리 모달(preview)은 복사 단추 있는 코드 블록 그대로', async (t) => {
  const py: Artifact = { id: 'py', kind: 'code', title: '합계', lang: 'python', content: 'a = 1\nprint(a)', streaming: false };
  const ui = await mount(t, (
    <>
      <div id="panel-tab"><ArtifactBody artifact={py} view="code" /></div>
      <div id="modal"><ArtifactBody artifact={py} view="preview" /></div>
    </>
  ));
  const tab = ui.$('#panel-tab');
  assert.ok(tab?.querySelector('[data-code-lines]'), 'panel code tab — line numbers');
  assert.ok(tab?.querySelector('[data-code-block]') === null);
  assert.equal(tab?.querySelector('[data-code-lines] pre[aria-hidden]')?.textContent, '1\n2');
  const modal = ui.$('#modal');
  assert.ok(modal?.querySelector('[data-code-block]'), 'gallery modal keeps the code block with its own copy button');
  assert.ok(modal?.querySelector('[data-code-lines]') === null);
});

test('전체 화면은 대화 머리줄(52) 아래를 채운다 — 머리줄을 가리지 않는다', async (t) => {
  const ui = await openPanel(t, page);
  const full = [...ui.dom.window.document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '전체 화면');
  assert.ok(full);
  await ui.click(full);
  const aside = ui.$('aside');
  assert.ok(aside?.hasAttribute('data-fullscreen'));
  for (const c of ['lg:absolute', 'lg:inset-x-0', 'lg:bottom-0', 'lg:top-[52px]']) assert.ok(classes(aside).includes(c), `fullscreen ${c}`);
  assert.ok(!classes(aside).includes('lg:inset-0'), 'does not cover the chat header');
});

test('버전 칩은 좁은 화면에서도 "v2 · 시각"을 보인다', async (t) => {
  const now = new Date().toISOString();
  const ui = await openPanel(t, page, [{ version: 1, created_at: now }, { version: 2, created_at: now }]);
  const trigger = ui.$('[data-testid="artifact-version-menu"]');
  assert.ok(trigger);
  const time = [...trigger.querySelectorAll('span')].find((s) => s.textContent?.startsWith('·'));
  assert.ok(time, 'the chip shows the saved time');
  assert.ok(!classes(time).includes('hidden'), 'not hidden below sm');
});

test('대화 속 아티팩트 카드는 시안 크기 — 420 · 높이 62 · 모서리 12 · 안쪽 선 · 다크 surface-2', async (t) => {
  const ui = await mount(t, <ArtifactChip id="page" />, { artifacts: [page], artifactPanelOpen: false });
  const card = ui.$('button');
  assert.ok(card);
  for (const c of ['max-w-[420px]', 'rounded-[var(--radius-container)]', 'py-2.5', 'pl-2.5', 'pr-3', 'gap-3', 'ring-1', 'ring-inset', 'ring-border', 'bg-surface', '[[data-theme=dark]_&]:bg-surface-2', 'hover:shadow-2', 'hover:ring-border-strong']) {
    assert.ok(classes(card).includes(c), `card ${c}`);
  }
  for (const c of ['border', 'max-w-md', 'rounded-xl', 'hover:bg-surface-2']) assert.ok(!classes(card).includes(c), `card no longer ${c}`);
  assert.ok(!card.hasAttribute('data-shown'));
  const thumb = card.firstElementChild;
  for (const c of ['h-[42px]', 'w-14', 'rounded-[var(--radius-element)]', 'bg-surface-2', 'text-muted']) assert.ok(classes(thumb).includes(c), `thumb ${c}`);
  const icon = thumb?.querySelector('svg');
  assert.ok(classes(icon).includes('h-5') && classes(icon).includes('w-5'), 'icon 20');
});

test('패널에 열린 카드는 옅은 강조 바탕 + 강조색 55% 선 + 그림자 1', async (t) => {
  const ui = await mount(t, <ArtifactChip id="page" />, { artifacts: [page], activeArtifactId: 'page', artifactPanelOpen: true });
  const card = ui.$('button');
  assert.ok(card?.hasAttribute('data-shown'));
  for (const c of ['bg-[color-mix(in_srgb,var(--accent-soft)_60%,var(--surface))]', 'ring-accent/55', 'shadow-1', '[[data-theme=dark]_&]:bg-surface-2']) {
    assert.ok(classes(card).includes(c), `open card ${c}`);
  }
  for (const c of ['bg-surface', 'ring-border', 'hover:ring-border-strong', 'border-accent']) assert.ok(!classes(card).includes(c), `open card has no ${c}`);
});

test('댓글 입력은 한 줄(34) · 모서리 8 · 입력 테두리 · 포커스 강조 선 + 링', async (t) => {
  t.mock.method(ApiClient, 'get', async () => ({ data: { comments: [], canWrite: true } }));
  const ui = await mount(t, <ArtifactComments sessionId="s1" artifactId="page" title="대시보드" />);
  const input = ui.$<HTMLTextAreaElement>('textarea');
  assert.ok(input, 'comment input');
  assert.equal(input.rows, 1);
  for (const c of ['min-h-[34px]', 'rounded-[var(--radius-element)]', 'py-2', 'px-2.5', 'text-[13px]', 'leading-[1.4]', 'ring-1', 'ring-inset', 'ring-[color:var(--border-control)]', 'focus:ring-accent', 'focus:shadow-[0_0_0_3px_var(--accent-ring)]', 'resize-y']) {
    assert.ok(classes(input).includes(c), `input ${c}`);
  }
  assert.ok(!classes(input).includes('border'), 'ring instead of a size-changing border');
});
