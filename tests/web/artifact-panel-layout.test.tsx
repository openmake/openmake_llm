/**
 * 아티팩트 패널 시안 v2 — 두 줄 머리(탭) · 버전 메뉴 · 내보내기 메뉴(키보드) · 전체 화면 ↔ 분할 · 바뀐 줄.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import { ArtifactPanel } from '../../apps/web/components/chat/artifact-panel';
import { diffLines } from '../../apps/web/components/chat/diff-view';
import { useAppStore, type Artifact } from '../../apps/web/lib/store';

const doc: Artifact = { id: 'doc', kind: 'markdown', title: '분기 보고서', lang: null, content: '# 제목\n\n첫 줄\n둘째 줄', streaming: false };
const page: Artifact = { id: 'page', kind: 'html', title: '대시보드', lang: null, content: '<p>최신</p>', streaming: false };
/** 응답 본문 읽기까지 끝나게 몇 차례 양보한다. */
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

async function mountPanel(t: TestContext, artifact: Artifact, versions: number[] = [1]) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  });
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), dom.window.location.href);
    requested.push(pathname);
    if (pathname.endsWith('/versions')) {
      return Response.json({ success: true, data: { versions: versions.map((version) => ({ version })) } });
    }
    const match = /\/v\/(\d+)$/.exec(pathname);
    if (match) {
      const version = Number(match[1]);
      return Response.json({
        success: true,
        data: { kind: artifact.kind, title: artifact.title, language: null, version, content: `${artifact.content}\n이전 판 ${version}` },
      });
    }
    return Response.json({ success: true, data: {} });
  });
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({ currentSessionId: 's1', artifacts: [artifact], activeArtifactId: artifact.id, artifactPanelOpen: true });
  const root = createRoot(dom.window.document.getElementById('root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
  });
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><ArtifactPanel /></NextIntlClientProvider>);
    await settle();
  });
  const $ = <T extends Element = HTMLElement>(selector: string) => dom.window.document.querySelector<T & Element>(selector);
  const key = (el: Element, keyName: string) =>
    act(async () => { el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: keyName, bubbles: true })); });
  return {
    dom, requested, $, key,
    menuOf: (trigger: Element) => dom.window.document.getElementById(trigger.getAttribute('aria-controls') ?? '') as HTMLElement,
    click: (el: Element) => act(async () => {
      (el as HTMLElement).click();
      await settle();
    }),
    tabs: () => [...dom.window.document.querySelectorAll<HTMLElement>('[role="tab"]')],
    selectedTab: () => $('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
    panelText: () => $('[role="tabpanel"]')?.textContent ?? '',
    aside: () => $('aside') as HTMLElement,
  };
}

test('markdown shows preview · code · doc tabs and switches the view by click and arrow keys', async (t) => {
  const ui = await mountPanel(t, doc);
  assert.deepEqual(ui.tabs().map((tab) => tab.textContent?.trim()), ['미리보기', '코드', '문서']);
  assert.equal(ui.selectedTab(), '미리보기');
  assert.ok(!ui.$('[role="tabpanel"] pre'), 'preview renders the markdown, not the source');

  await ui.click(ui.tabs()[1]);
  assert.equal(ui.selectedTab(), '코드');
  assert.ok(ui.$('[role="tabpanel"] pre'), 'code tab shows the source block');
  assert.ok(ui.$('[role="tabpanel"]')?.getAttribute('aria-labelledby') === ui.tabs()[1].id);

  await ui.key(ui.tabs()[1], 'ArrowRight');
  assert.equal(ui.selectedTab(), '문서');
  assert.ok(ui.dom.window.document.activeElement === ui.tabs()[2], 'arrow keys move focus with the selection');
  assert.ok(ui.$('[role="tabpanel"] article h2')?.textContent?.includes(doc.title), 'doc tab shows the reading layout');

  await ui.key(ui.tabs()[2], 'ArrowRight');
  assert.equal(ui.selectedTab(), '미리보기', 'wraps around');
  assert.deepEqual(ui.tabs().map((tab) => tab.tabIndex), [0, -1, -1], 'roving tabindex');
});

test('html offers preview and code only and the status bar reports what is known', async (t) => {
  const ui = await mountPanel(t, page);
  assert.deepEqual(ui.tabs().map((tab) => tab.textContent?.trim()), ['미리보기', '코드']);
  const status = ui.aside().lastElementChild?.textContent ?? '';
  assert.ok(status.includes(ko.artifacts.panel.sandbox), status);
  assert.match(status, /대시보드\.html/);
  assert.match(status, /1줄/);
  await ui.click(ui.tabs()[1]);
  assert.doesNotMatch(ui.aside().lastElementChild?.textContent ?? '', /샌드박스/, 'sandbox note belongs to the preview tab');
});

test('the version menu lists versions, marks the shown one and loads the picked version', async (t) => {
  const ui = await mountPanel(t, doc, [1, 2, 3]);
  const trigger = ui.$<HTMLButtonElement>('[data-testid="artifact-version-menu"]');
  assert.ok(trigger);
  assert.equal(trigger.dataset.value, '3');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  const menu = ui.menuOf(trigger);
  assert.equal(menu.hidden, true);

  await ui.click(trigger);
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert.equal(menu.hidden, false);
  const radios = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  // 최신이 위 — 시안 버전 메뉴(v3 → v1)
  assert.deepEqual(radios.map((item) => item.dataset.value), ['3', '2', '1']);
  assert.deepEqual(radios.map((item) => item.getAttribute('aria-checked')), ['true', 'false', 'false']);
  assert.ok(ui.dom.window.document.activeElement === radios[0], 'focus starts on the shown version');

  await ui.click(radios[2]);
  assert.equal(menu.hidden, true);
  assert.ok(ui.dom.window.document.activeElement === trigger, 'focus returns to the trigger');
  assert.ok(ui.requested.includes('/api/sessions/s1/artifacts/doc/v/1'));
  assert.equal(trigger.dataset.value, '1');
  assert.match(ui.panelText(), /이전 판 1/);
});

test('the version menu compares with the previous version and shows changed lines in the code tab', async (t) => {
  const ui = await mountPanel(t, doc, [1, 2]);
  const trigger = ui.$<HTMLButtonElement>('[data-testid="artifact-version-menu"]')!;
  await ui.click(trigger);
  const compare = ui.$('[role="menu"] [data-value="compare"]');
  assert.ok(compare, 'compare entry appears when there is an earlier version');
  assert.match(compare.textContent ?? '', /v1 대비 바뀐 줄 보기/);
  await ui.click(compare);
  assert.ok(ui.requested.includes('/api/sessions/s1/artifacts/doc/v/1'));
  assert.equal(ui.selectedTab(), '코드', 'diff opens in the code tab');
  assert.match(ui.panelText(), /v1 → v2/);
  assert.match(ui.panelText(), /1줄 삭제/, 'the earlier version had one more line');

  await ui.click(trigger);
  await ui.click(ui.$('[role="menu"] [data-value="hide-diff"]')!);
  assert.doesNotMatch(ui.panelText(), /v1 → v2/);
});

test('the export menu works by keyboard: open, move, escape back, activate', async (t) => {
  const ui = await mountPanel(t, page);
  const trigger = ui.$<HTMLButtonElement>('[data-testid="artifact-export-menu"]')!;
  const menu = ui.menuOf(trigger);
  assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
  const items = () => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  assert.deepEqual(items().map((item) => item.dataset.value), ['pdf', 'docx', 'xlsx', 'download', 'copy']);
  assert.match(items()[1].textContent ?? '', /보고서만/, 'docx is marked as report only');

  trigger.focus();
  await ui.key(trigger, 'ArrowDown');
  assert.equal(menu.hidden, false);
  assert.ok(ui.dom.window.document.activeElement === items()[0]);
  await ui.key(items()[0], 'ArrowDown');
  assert.ok(ui.dom.window.document.activeElement === items()[1]);
  await ui.key(items()[1], 'End');
  assert.ok(ui.dom.window.document.activeElement === items()[4]);
  await ui.key(items()[4], 'ArrowDown');
  assert.ok(ui.dom.window.document.activeElement === items()[0], 'wraps to the first item');

  let panelClosed = false;
  const unsubscribe = useAppStore.subscribe((s) => { if (!s.artifactPanelOpen) panelClosed = true; });
  await ui.key(items()[0], 'Escape');
  unsubscribe();
  assert.equal(menu.hidden, true);
  assert.ok(ui.dom.window.document.activeElement === trigger, 'escape returns focus to the trigger');
  assert.equal(panelClosed, false, 'escape closes only the menu');

  await ui.key(trigger, 'ArrowUp');
  assert.ok(ui.dom.window.document.activeElement === items()[4], 'arrow up opens on the last item');
  let copied = '';
  Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText: async (text: string) => { copied = text; } }, configurable: true });
  t.after(() => { delete (globalThis.navigator as { clipboard?: unknown }).clipboard; });
  await ui.click(items()[4]);
  assert.equal(copied, page.content);
  assert.equal(menu.hidden, true);
});

test('csv exports only xlsx and kinds without server conversion keep download and copy', async (t) => {
  const ui = await mountPanel(t, { ...doc, id: 'csv', kind: 'csv', content: 'a,b\n1,2' });
  const trigger = ui.$<HTMLButtonElement>('[data-testid="artifact-export-menu"]')!;
  const menu = ui.menuOf(trigger);
  assert.deepEqual([...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.dataset.value), ['xlsx', 'download', 'copy']);
});

test('fullscreen toggles between split and full view and escape returns to split', async (t) => {
  const ui = await mountPanel(t, page);
  const toggle = ui.$<HTMLButtonElement>('button[aria-label="전체 화면"]');
  assert.ok(toggle);
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.ok(ui.aside().className.includes('lg:relative'));
  assert.ok(ui.$('[role="separator"][aria-orientation="vertical"]'), 'split view keeps the resize handle');
  assert.equal(ui.aside().style.getPropertyValue('--panel-w'), '560px');

  await ui.click(toggle);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.ok(ui.aside().className.includes('lg:absolute'));
  assert.ok(!ui.aside().className.includes('lg:relative'));
  assert.ok(ui.aside().hasAttribute('data-fullscreen'));
  assert.ok(ui.$('[role="separator"][aria-orientation="vertical"]') === null, 'no resize handle in full view');

  await ui.key(toggle, 'Escape');
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.ok(ui.aside().className.includes('lg:relative'));
  assert.equal(useAppStore.getState().artifactPanelOpen, true, 'escape leaves full view without closing the panel');

  await ui.click(toggle);
  await act(async () => useAppStore.setState({ artifactPanelOpen: false }));
  await act(async () => useAppStore.setState({ artifactPanelOpen: true }));
  assert.equal(ui.$<HTMLButtonElement>('button[aria-label="전체 화면"]')?.getAttribute('aria-pressed'), 'false', 'reopening starts split');
});

test('the comments rail opens beside the view, widens the panel and is hidden for task artifacts', async (t) => {
  const ui = await mountPanel(t, page);
  const toggle = [...ui.dom.window.document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
    .find((b) => b.textContent?.includes('댓글'));
  assert.ok(toggle);
  assert.ok(!ui.requested.some((p) => p.includes('/comments')), 'comments are not loaded while the rail is closed');
  assert.equal(ui.aside().style.getPropertyValue('--panel-extra'), '0px');
  await ui.click(toggle);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.ok(ui.$('section[aria-label="댓글"]'), 'rail is rendered');
  assert.equal(ui.aside().style.getPropertyValue('--panel-extra'), '120px');
  assert.ok(ui.requested.some((p) => p.includes('/comments')));

  await act(async () => useAppStore.setState({ artifacts: [{ ...page, taskId: 'task-1' }] }));
  assert.ok(ui.$('section[aria-label="댓글"]') === null, 'task artifacts have no comments');
  assert.equal(ui.aside().style.getPropertyValue('--panel-extra'), '0px');
});

test('diffLines counts added and removed lines and falls back when too large', () => {
  const small = diffLines('a\nb\nc', 'a\nB\nc\nd');
  assert.equal(small.additions, 2);
  assert.equal(small.deletions, 1);
  assert.equal(small.approximate, false);
  assert.deepEqual(small.rows.map((row) => `${row.type}:${row.text}`), ['same:a', 'del:b', 'add:B', 'same:c', 'add:d']);
  assert.equal(diffLines('x\r\ny\n', 'x\ny').additions, 0, 'line endings and a trailing newline are not changes');

  const before = Array.from({ length: 2100 }, (_, i) => `old ${i}`).join('\n');
  const after = Array.from({ length: 2100 }, (_, i) => `new ${i}`).join('\n');
  const big = diffLines(before, after);
  assert.equal(big.approximate, true);
  assert.equal(big.additions, 2100);
  assert.equal(big.deletions, 2100);
});
