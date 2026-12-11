/**
 * 출처 패널(시안 v2) — 답 아래 "출처 N" 이 여는 오른쪽 칸. 그 답의 `sources` 로 제목·도메인·발췌(있을 때만)를 보이고 원문은 새 탭
 * (`rel="noopener noreferrer"`). 오른쪽 칸은 아티팩트 패널과 함께 써서 나중에 연 것만 열린다(규칙은 store 한 곳).
 * 좁은 화면은 드로어(role=dialog·aria-modal·포커스 가둠), 넓은 화면은 옆 칸(complementary).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import type { SearchSourceRef } from '@openmake/shared-types';
import ko from '../../apps/web/messages/ko.json';
import { SourcesButton, SourcesPanel } from '../../apps/web/components/chat/sources-panel';
import { useAppStore, selectOpenSources } from '../../apps/web/lib/store';

const SOURCES: SearchSourceRef[] = [
  { n: 1, title: 'Automatic Prefix Caching — vLLM', url: 'https://docs.vllm.ai/en/latest/apc.html', snippet: '같은 앞부분의 KV 캐시 블록을 재사용한다.' },
  { n: 2, title: 'PagedAttention', url: 'https://www.arxiv.org/abs/2309.06180', snippet: '' },
  { n: 3, title: '기사', url: 'https://news.google.com/rss/articles/CBMi1?oc=5', snippet: '요약', source: 'chosun.com' },
];
const OTHER: SearchSourceRef[] = [{ n: 1, title: '다른 답', url: 'https://example.com/a', snippet: '' }];

function resetStore() {
  useAppStore.getState().clearChat();
  useAppStore.setState({
    chatHistory: [
      { role: 'user', content: '질문' },
      { role: 'assistant', content: '답 [출처 1]', sources: SOURCES },
      { role: 'assistant', content: '다른 답 [1]', sources: OTHER },
    ],
  });
}

test('오른쪽 칸 규칙 — 나중에 연 것만 열린다(출처 ↔ 아티팩트)', () => {
  resetStore();
  const s = () => useAppStore.getState();
  s().setArtifactPanelOpen(true);
  s().openSourcesPanel(SOURCES);
  assert.equal(s().artifactPanelOpen, false, '출처를 열면 아티팩트 패널은 닫힌다');
  assert.equal(selectOpenSources(s()), SOURCES);

  s().setArtifactPanelOpen(true);
  assert.equal(s().sourcesPanel, null, '아티팩트를 열면 출처 패널은 닫힌다');

  s().openSourcesPanel(SOURCES);
  s().startArtifact({ id: 'a1', kind: 'html', title: '대시보드', lang: null });
  assert.equal(s().artifactPanelOpen, true);
  assert.equal(s().sourcesPanel, null, '흘러 들어온 아티팩트가 열려도 출처 패널은 닫힌다');

  s().openSourcesPanel(SOURCES);
  s().setArtifactPanelOpen(false);
  assert.equal(selectOpenSources(s()), SOURCES, '아티팩트를 닫는 것은 출처 패널과 무관');

  s().clearChat();
  assert.equal(s().sourcesPanel, null, '새 대화는 닫는다');
});

test('보이는 출처는 지금 대화에 그 답이 있을 때만(대화 전환·기록 다시 불러오기)', () => {
  resetStore();
  useAppStore.getState().openSourcesPanel(SOURCES);
  // 같은 대화를 다시 불러오면 출처 배열이 새 참조다 — 옛 패널은 보이지 않는다
  useAppStore.getState().setChatHistory(() => [{ role: 'assistant', content: '답', sources: SOURCES.map((x) => ({ ...x })) }]);
  assert.equal(selectOpenSources(useAppStore.getState()), null);
});

async function mount(opts: { side: boolean }) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: dom.window.HTMLElement, // useFocusTrap 이 activeElement 를 HTMLElement 로 거른다
  });
  (dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: opts.side, addEventListener() {}, removeEventListener() {} });
  const root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
        <div>
          <SourcesButton sources={SOURCES} />
          <SourcesButton sources={OTHER} />
        </div>
        <SourcesPanel />
      </NextIntlClientProvider>,
    );
  });
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="sources-button"]')];
  const panel = () => document.getElementById('chat-sources-panel');
  const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); };
  return { dom, root, buttons, panel, click };
}

test('"출처 N" 단추가 그 답의 출처 패널을 열고 닫는다 — 목록은 제목·도메인·발췌(있을 때만)·새 탭 링크', async () => {
  resetStore();
  const p = await mount({ side: true });
  const [mine, other] = p.buttons();
  assert.equal(mine.textContent, '출처 3');
  assert.equal(mine.getAttribute('aria-expanded'), 'false');
  assert.equal(p.panel(), null);
  assert.deepEqual([...mine.querySelectorAll('[data-initial]')].map((m) => m.getAttribute('data-initial')), ['D', 'A', 'C'], '겹친 글자 원(도메인 첫 글자)');

  await p.click(mine);
  assert.equal(mine.getAttribute('aria-expanded'), 'true');
  assert.equal(mine.getAttribute('aria-controls'), 'chat-sources-panel');
  assert.equal(other.getAttribute('aria-expanded'), 'false');
  const panel = p.panel()!;
  assert.ok(panel);
  assert.equal(panel.querySelector('h2')?.textContent, '출처 3');
  const cards = [...panel.querySelectorAll<HTMLAnchorElement>('[data-testid="sources-panel-list"] a')];
  assert.equal(cards.length, 3);
  assert.deepEqual(cards.map((a) => a.getAttribute('href')), SOURCES.map((x) => x.url));
  for (const a of cards) {
    assert.equal(a.getAttribute('target'), '_blank');
    assert.equal(a.getAttribute('rel'), 'noopener noreferrer');
  }
  assert.match(cards[0].textContent ?? '', /docs\.vllm\.ai.*Automatic Prefix Caching — vLLM.*같은 앞부분의 KV 캐시 블록을 재사용한다\./);
  assert.match(cards[1].textContent ?? '', /arxiv\.org2PagedAttention$/, '발췌가 비면 발췌 줄이 없다');
  assert.match(cards[2].textContent ?? '', /^chosun\.com3/, '중계 주소는 언론사 도메인으로 보인다(sourceDomain 규칙)');
  assert.equal(document.querySelector('img'), null, '원격 파비콘을 받지 않는다');

  // 다른 답의 단추는 그 답의 출처로 바꾼다
  await p.click(other);
  assert.equal(p.panel()!.querySelectorAll('[data-testid="sources-panel-list"] li').length, 1);
  assert.equal(other.getAttribute('aria-expanded'), 'true');
  assert.equal(mine.getAttribute('aria-expanded'), 'false');

  // 같은 단추를 다시 누르면 닫는다
  await p.click(other);
  assert.equal(p.panel(), null);
  await act(async () => p.root.unmount());
});

test('넓은 화면은 옆 칸(complementary), 좁은 화면은 드로어(dialog·aria-modal) — 닫기 단추·Escape 로 닫는다', async () => {
  resetStore();
  const wide = await mount({ side: true });
  await wide.click(wide.buttons()[0]);
  assert.equal(wide.panel()!.getAttribute('role'), 'complementary');
  assert.equal(wide.panel()!.getAttribute('aria-modal'), null);
  await act(async () => { wide.panel()!.dispatchEvent(new wide.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  assert.equal(wide.panel(), null, '옆 칸도 Escape 로 닫힌다');
  await act(async () => wide.root.unmount());

  resetStore();
  const narrow = await mount({ side: false });
  await narrow.click(narrow.buttons()[0]);
  const drawer = narrow.panel()!;
  assert.equal(drawer.getAttribute('role'), 'dialog');
  assert.equal(drawer.getAttribute('aria-modal'), 'true');
  assert.ok(drawer.contains(document.activeElement), '드로어가 열리면 포커스가 안으로 들어간다');
  const close = drawer.querySelector<HTMLButtonElement>('button[aria-label="출처 패널 닫기"]')!;
  await narrow.click(close);
  assert.equal(narrow.panel(), null);
  assert.equal(useAppStore.getState().sourcesPanel, null);

  await narrow.click(narrow.buttons()[0]);
  await act(async () => { narrow.panel()!.dispatchEvent(new narrow.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  assert.equal(narrow.panel(), null, '드로어는 Escape 로 닫힌다(useFocusTrap)');
  await act(async () => narrow.root.unmount());
});
