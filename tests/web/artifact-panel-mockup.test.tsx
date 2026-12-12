/**
 * 시안 맞춤 묶음 6 — 출처 · 아티팩트 패널 · 카드의 시안 모양(시안 assets/v2 app.css · ui.js X.panel / X.artcard / X.srcPanel).
 *
 * - 코드 탭(AR7): 줄 번호 보기 하나(.x-codev 12.5px · 행간 1.75 · 번호 칸 44). 원문 한 줄 = 한 칸(data-code-line)이고 번호는
 *   칸의 ::before(CSS counter)라 복사 · 선택에 섞이지 않는다. 답 본문용 코드 블록(머리 · 줄바꿈 · 복사)을 보기 칸 안에 또 넣지 않아
 *   복사 단추는 탭 줄 하나뿐이다. 탭 줄이 없는 갤러리 모달(preview)은 코드 블록 그대로.
 * - 줄바꿈 토글: 탭 줄(복사 옆)에 있고 기본 끔. 켜도 원문 한 줄이 한 칸이라 번호와 줄이 어긋나지 않는다.
 * - 머리줄은 화면 폭 전체(page.tsx 에서 패널 행 밖) — 출처 · 아티팩트 패널은 머리줄 아래에서 시작하고(S1 · AR2),
 *   전체 화면은 그 행(머리줄 아래)을 채운다(AR12).
 * - 버전 칩(AR14): 좁은 화면에서도 "v2 · 시각"을 보인다.
 * - 패널 머리 · 탭 줄 · 바닥 줄 · 출처 카드의 작은 치수(시안 값, 터치 44 유지).
 * - 대화 속 카드(AR4): 420 · 높이 62 · 모서리 12 · 안쪽 선, 열린 카드는 옅은 강조 바탕 + 강조색 55% 선, 다크 surface-2.
 * - 댓글 입력(AR10): 한 줄(34) · 모서리 8 · 입력 테두리.
 * 버전 메뉴 순서(AR8, 최신이 위)는 artifact-panel-layout · artifact-panel-versions 시험이 고정한다.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import { ArtifactPanel, ArtifactBody } from '../../apps/web/components/chat/artifact-panel';
import { ArtifactChip } from '../../apps/web/components/chat/artifact-chip';
import { ArtifactComments } from '../../apps/web/components/chat/artifact-comments';
import { SourcesPanel } from '../../apps/web/components/chat/sources-panel';
import { ApiClient } from '../../apps/web/lib/api-client';
import { useAppStore, type Artifact } from '../../apps/web/lib/store';

const page: Artifact = { id: 'page', kind: 'html', title: '대시보드', lang: 'html', content: '<!doctype html>\n<p>첫 줄</p>\n<p>끝</p>\n', streaming: false };
/** run-tests.mjs 가 저장소 루트를 cwd 로 준다 */
const src = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** jsdom + store 초기화. versions 는 created_at 이 있는 버전 목록(시각 표시용). wide = 넓은 화면(lg) matchMedia */
async function mount(
  t: TestContext,
  node: React.ReactNode,
  state: Partial<ReturnType<typeof useAppStore.getState>> = {},
  versions: { version: number; created_at?: string }[] = [{ version: 1 }],
) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: dom.window.HTMLElement,
  });
  (dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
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
  const button = (text: RegExp) => [...dom.window.document.querySelectorAll<HTMLButtonElement>('aside button:not([role^="menuitem"])')].find((b) => text.test(b.textContent ?? ''));
  return { dom, $, click, button };
}

const openPanel = (t: TestContext, artifact: Artifact, versions?: { version: number; created_at?: string }[]) =>
  mount(t, <ArtifactPanel />, { artifacts: [artifact], activeArtifactId: artifact.id, artifactPanelOpen: true }, versions);

const classes = (el: Element | null | undefined) => (el?.getAttribute('class') ?? '').split(/\s+/);
/** 줄 칸마다의 글자 — 번호는 ::before(CSS)라 글자에 없다 */
const lineTexts = (root: Element | null | undefined) => [...(root?.querySelectorAll('[data-code-line]') ?? [])].map((line) => line.textContent);

async function openCodeTab(t: TestContext, artifact: Artifact) {
  const ui = await openPanel(t, artifact);
  const codeTab = [...ui.dom.window.document.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent?.includes('코드'));
  assert.ok(codeTab);
  await ui.click(codeTab);
  return ui;
}

test('코드 탭은 줄 번호 보기 하나다 — 원문 한 줄 = 한 칸, 코드 블록을 겹쳐 넣지 않고 복사 단추는 탭 줄의 하나뿐', async (t) => {
  const ui = await openCodeTab(t, page);
  const view = ui.$('[role="tabpanel"] [data-code-lines]');
  assert.ok(view, 'line-numbered code view in the code tab');
  assert.ok(ui.$('[role="tabpanel"] [data-code-block]') === null, 'no chat code block (header · wrap · copy) inside the panel');
  // 내보내기 메뉴의 "내용 복사" 항목(menuitem)은 단추 줄이 아니다
  const copies = [...ui.dom.window.document.querySelectorAll('aside button:not([role^="menuitem"])')].filter((b) => /복사/.test(b.textContent ?? ''));
  assert.equal(copies.length, 1, 'only the tab-bar copy button');

  // 시안 .x-codev — 12.5px · 행간 1.75 · 위아래 12
  for (const c of ['font-mono', 'text-[12.5px]', 'leading-[1.75]', 'py-3', 'min-w-max']) assert.ok(classes(view).includes(c), `code view ${c}`);
  const pre = view.querySelector('pre');
  assert.ok(pre);
  for (const c of ['leading-[1.75]', 'whitespace-pre']) assert.ok(classes(pre).includes(c), `pre ${c} (the reset gives pre 1.65)`);
  const code = pre.querySelector('code');
  assert.ok(code && classes(code).includes('hljs'), 'syntax highlighting stays');
  assert.deepEqual(lineTexts(view), ['<!doctype html>', '<p>첫 줄</p>', '<p>끝</p>'], 'one cell per line (the trailing newline is not a line)');
  for (const line of view.querySelectorAll('[data-code-line]')) {
    assert.equal(line.children.length, 1, 'a cell is ::before(number) + one code span — two grid columns');
  }
});

test('줄 번호는 globals.css 의 칸 ::before counter — 번호 칸 44 · 오른쪽 16 · 흐림 · 선택 안 됨 · 낭독 안 됨', () => {
  const css = src('apps/web/app/globals.css');
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    assert.ok(at >= 0, `${selector} rule`);
    return css.slice(at, css.indexOf('}', at));
  };
  const code = rule('[data-code-lines] code');
  assert.match(code, /display: block/);
  assert.match(code, /line-height: inherit/, 'lines take the pre 1.75 (the reset gives code 1.65)');
  assert.match(code, /counter-reset: code-line/);
  const line = rule('[data-code-line]');
  assert.match(line, /display: grid/);
  assert.match(line, /grid-template-columns: 2\.75rem minmax\(0, 1fr\)/);
  assert.match(line, /counter-increment: code-line/);
  const num = rule('[data-code-line]::before');
  assert.match(num, /content: counter\(code-line\);/);
  assert.match(num, /content: counter\(code-line\) \/ "";/, 'empty alt text — screen readers skip the number');
  for (const decl of ['padding-right: 1rem', 'text-align: right', 'color: var(--muted)', 'opacity: 0.7', 'user-select: none']) assert.ok(num.includes(decl), decl);
});

test('여러 줄에 걸친 하이라이트(주석)도 줄마다 칸을 나누고 같은 색 span 을 다시 연다', async (t) => {
  const js: Artifact = { id: 'js', kind: 'code', title: '스크립트', lang: 'javascript', content: '/* 하나\n둘 */\nconst a = 1;', streaming: false };
  const ui = await mount(t, <ArtifactBody artifact={js} view="code" />);
  const lines = [...ui.dom.window.document.querySelectorAll('[data-code-line]')];
  assert.deepEqual(lines.map((l) => l.textContent), ['/* 하나', '둘 */', 'const a = 1;']);
  assert.ok(lines[0].querySelector('.hljs-comment') && lines[1].querySelector('.hljs-comment'), 'the comment colour continues on its second line');
  assert.ok(lines[2].querySelector('.hljs-keyword'));
});

test('본문에 ``` 가 들어 있어도 줄 번호 보기는 원문 전체를 그린다', async (t) => {
  const md: Artifact = { id: 'md', kind: 'markdown', title: '안내', lang: null, content: '앞\n```js\nconst a = 1;\n```\n뒤', streaming: false };
  const ui = await openCodeTab(t, md);
  assert.deepEqual(lineTexts(ui.$('[data-code-lines]')), md.content.split('\n'), 'an inner fence does not close the view early');
});

test('생성 중(코드 탭만 열림)에도 줄 번호 보기다 — 빈 본문도 한 줄', async (t) => {
  const ui = await openPanel(t, { ...page, content: '', streaming: true });
  const view = ui.$('[data-code-lines]');
  assert.ok(view, 'streaming shows the line-numbered view');
  assert.ok(ui.$('[data-code-block]') === null);
  assert.equal(view.querySelectorAll('[data-code-line]').length, 1);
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
  assert.deepEqual(lineTexts(tab), ['a = 1', 'print(a)']);
  const modal = ui.$('#modal');
  assert.ok(modal?.querySelector('[data-code-block]'), 'gallery modal keeps the code block with its own copy button');
  assert.ok(modal?.querySelector('[data-code-lines]') === null);
});

test('줄바꿈 토글 — 탭 줄(복사 옆)에 있고 기본 끔, 켜면 긴 줄을 꺾어도 원문 한 줄이 한 칸이라 번호가 어긋나지 않는다', async (t) => {
  const long: Artifact = { ...page, content: `<p>${'가'.repeat(300)}</p>\n<p>끝</p>` };
  const ui = await openCodeTab(t, long);
  const toggle = ui.button(/^줄바꿈$/);
  assert.ok(toggle, 'wrap toggle in the tab bar');
  assert.equal(toggle.nextElementSibling, ui.button(/^복사$/), 'right before the copy button');
  for (const c of ['h-[26px]', 'px-2.5', 'whitespace-nowrap', 'pointer-coarse:min-h-11', 'pointer-coarse:min-w-11']) assert.ok(classes(toggle).includes(c), `toggle ${c}`);
  // 좁은 탭 줄(패널 최소 360 · 모바일 390)에서는 아이콘만 — 이름은 화면 낭독기용으로 남는다. 탭 글자는 꺾지 않고, 모자라면 단추 묶음이 다음 줄로
  const bar = toggle.parentElement?.parentElement;
  for (const c of ['@container', 'flex-wrap']) assert.ok(classes(bar).includes(c), `tab bar ${c}`);
  assert.ok(classes(toggle.querySelector('span')).includes('@max-[25rem]:sr-only'), 'wrap label hides below 25rem');
  for (const name of [/^복사$/, /^댓글/]) assert.ok(classes(ui.button(name)?.querySelector('span')).includes('@max-[23rem]:sr-only'), `${name} label hides below 23rem`);
  for (const tab of ui.dom.window.document.querySelectorAll('[role="tab"]')) assert.ok(classes(tab).includes('whitespace-nowrap'), 'tab labels never break');
  assert.equal(toggle.getAttribute('aria-pressed'), 'false', 'off by default — same as the chat code block');
  const view = () => ui.$('[data-code-lines]');
  assert.ok(classes(view()).includes('min-w-max') && !view()!.hasAttribute('data-wrap'));
  assert.ok(classes(view()!.querySelector('pre')).includes('whitespace-pre'));
  assert.ok(classes(view()!.parentElement).includes('overflow-x-auto'), 'long lines scroll sideways');

  await ui.click(toggle);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.ok(classes(toggle).includes('text-accent'));
  assert.ok(view()!.hasAttribute('data-wrap'));
  assert.ok(!classes(view()).includes('min-w-max'), 'the view takes the card width');
  const pre = view()!.querySelector('pre');
  for (const c of ['whitespace-pre-wrap', '[overflow-wrap:anywhere]']) assert.ok(classes(pre).includes(c), `wrapped pre ${c}`);
  assert.ok(classes(view()!.parentElement).includes('overflow-x-hidden'));
  assert.equal(view()!.querySelectorAll('[data-code-line]').length, 2, 'still one cell (and one number) per source line');

  await ui.click(toggle);
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.ok(classes(view()).includes('min-w-max'));

  // 미리보기 탭에는 없다
  await ui.click([...ui.dom.window.document.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent?.includes('미리보기'))!);
  assert.ok(ui.button(/^줄바꿈$/) === undefined, 'no wrap toggle in the preview tab');
});

test('머리줄은 화면 폭 전체 — page.tsx 에서 패널 행 밖(위)에 두어 출처 · 아티팩트 패널이 머리줄 아래에서 시작한다', () => {
  const pageSrc = src('apps/web/app/(workspace)/page.tsx');
  const body = pageSrc.slice(pageSrc.indexOf('return ('));
  const at = (needle: string) => {
    const i = body.indexOf(needle);
    assert.ok(i >= 0, needle);
    return i;
  };
  assert.match(body, /return \(\s*<>/, 'fragment root — header and row are children of <main> (layout contract)');
  const headerEnd = at('</header>');
  const row = at('<div className="relative flex min-h-0 flex-1">');
  assert.ok(at('<header') < headerEnd && headerEnd < row, 'the header closes before the panel row opens');
  assert.ok(row < at('<ChatStage />') && row < at('<ArtifactPanel />') && row < at('<SourcesPanel />'), 'chat column and panels live in the row under the header');
  assert.ok(at('<ChatContextBanners />') > row, 'banners stay in the chat column');
});

test('전체 화면은 패널 행(머리줄 아래)을 채운다', async (t) => {
  const ui = await openPanel(t, page);
  const full = [...ui.dom.window.document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '전체 화면');
  assert.ok(full);
  await ui.click(full);
  const aside = ui.$('aside');
  assert.ok(aside?.hasAttribute('data-fullscreen'));
  for (const c of ['lg:absolute', 'lg:inset-0', 'lg:z-30']) assert.ok(classes(aside).includes(c), `fullscreen ${c}`);
  assert.ok(!classes(aside).includes('lg:top-[52px]'), 'no fixed header offset — the row already starts under the header');
});

test('패널 머리 · 탭 줄 · 바닥 줄 — 시안 치수(아이콘 26 · 칩 26 · 탭 26 · 단추 26 · 보기 칸 아래 10 · 바닥 줄 12/아래 10), 터치 44', async (t) => {
  const now = new Date().toISOString();
  const ui = await openPanel(t, page, [{ version: 1, created_at: now }, { version: 2, created_at: now }]);
  const icon = ui.$('aside h2')?.previousElementSibling;
  for (const c of ['h-[26px]', 'w-[26px]', 'rounded-[var(--radius-element)]']) assert.ok(classes(icon).includes(c), `kind icon ${c}`);
  assert.ok(classes(icon?.querySelector('svg')).includes('h-[15px]'), 'kind glyph 15');
  const chip = ui.$('[data-testid="artifact-version-menu"]');
  for (const c of ['h-[26px]', 'gap-[5px]', 'rounded-[var(--radius-element)]', 'pointer-coarse:min-h-11']) assert.ok(classes(chip).includes(c), `version chip ${c}`);
  for (const tab of ui.dom.window.document.querySelectorAll('[role="tab"]')) {
    assert.ok(classes(tab).includes('h-[26px]') && classes(tab).includes('pointer-coarse:min-h-11'), 'tab 26 · touch 44');
  }
  const comments = ui.button(/^댓글/);
  for (const c of ['h-[26px]', 'px-2.5', 'pointer-coarse:min-h-11']) assert.ok(classes(comments).includes(c), `comments ${c}`);
  const card = ui.$('[role="tabpanel"]')?.parentElement?.parentElement;
  assert.ok(classes(card).includes('mb-2.5') && !classes(card).includes('mb-1'), 'view card 10 above the footer');
  const foot = ui.$('aside')?.lastElementChild;
  for (const c of ['pb-2.5', 'leading-[1.45]', 'text-xs', 'px-4']) assert.ok(classes(foot).includes(c), `footer ${c}`);
  assert.ok(!classes(foot).includes('h-8'), 'footer has no fixed 32 height');
});

test('출처 카드 — 시안 .x-src 모서리 12 · 여백 12/14 · 다크 surface-2', async (t) => {
  // 패널은 대화 속 답의 출처 목록일 때만 열린다(selectOpenSources)
  const sources = [{ n: 1, title: '문서', url: 'https://example.com/a', snippet: '요약' }];
  const ui = await mount(t, <SourcesPanel />, { chatHistory: [{ role: 'assistant', content: '답 [1]', sources }] as never });
  await act(async () => {
    useAppStore.getState().openSourcesPanel(sources);
    await settle();
  });
  const card = ui.$('[data-testid="sources-panel-list"] li > a');
  assert.ok(card);
  for (const c of ['rounded-[var(--radius-container)]', 'px-3.5', 'py-3', 'bg-surface', '[[data-theme=dark]_&]:bg-surface-2']) assert.ok(classes(card).includes(c), `source card ${c}`);
  for (const c of ['rounded-xl', 'p-3']) assert.ok(!classes(card).includes(c), `source card no longer ${c}`);
});

test('버전 칩은 좁은 화면에서도 "v2 · 시각"을 보인다', async (t) => {
  const now = new Date().toISOString();
  const ui = await openPanel(t, page, [{ version: 1, created_at: now }, { version: 2, created_at: now }]);
  const trigger = ui.$('[data-testid="artifact-version-menu"]');
  assert.ok(trigger);
  const time = [...trigger.querySelectorAll('span')].find((s) => s.textContent?.startsWith('·'));
  assert.ok(time, 'the chip shows the saved time');
  assert.ok(!classes(time).includes('hidden') && !classes(time).includes('sm:inline'), 'not hidden below sm');
  assert.ok(classes(time).includes('max-[359px]:hidden'), 'only screens narrower than 360 drop the time for the title');
  assert.ok(classes(trigger).includes('whitespace-nowrap'), 'the chip never spills out of its menu wrapper over the next button');
  // 시안 "v3 · 방금"(사용자 결정 2026-12-12) — 정확한 시각은 <time dateTime> · title
  const stamp = time.querySelector('time')!;
  assert.equal(stamp?.textContent, ko.time.justNow);
  assert.equal(stamp.getAttribute('datetime'), new Date(now).toISOString());
  assert.ok(stamp.getAttribute('title'));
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
