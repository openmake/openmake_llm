import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import { ArtifactPanel } from '../../apps/web/components/chat/artifact-panel';
import { useAppStore } from '../../apps/web/lib/store';

// 2026-12-09 운영 라이브(v1.166.1): "막대 색을 바꿔서 다시 만들어줘" 로 같은 id 의 v2 가 생겼는데, 열려 있던 채팅 패널엔
// 버전 선택이 나타나지 않았다 — 버전 목록을 아티팩트 id 가 바뀔 때만 읽었다. 새 버전은 답변이 끝날 때 저장되므로
// 답변이 끝나면(isGenerating true → false) 목록을 다시 읽어야 한다.

const flush = () => new Promise((r) => setTimeout(r, 0));

test('a new version saved by the finished answer shows the version picker in the open panel', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  });
  const originalFetch = globalThis.fetch;
  let saved = [{ version: 1 }];
  let versionCalls = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/sessions/s1/artifacts/dash/versions') {
      versionCalls += 1;
      return Response.json({ success: true, data: { versions: saved } });
    }
    return Response.json({ success: true, data: {} });
  };
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({
    currentSessionId: 's1',
    artifacts: [{ id: 'dash', kind: 'html', title: '대시보드', lang: null, content: '<p>v1</p>', streaming: false }],
    activeArtifactId: 'dash',
    artifactPanelOpen: true,
  });
  const root = createRoot(document.getElementById('root')!);
  // 버전 메뉴(시안 v2) — 단추의 data-value 가 보이는 버전, 메뉴 항목(menuitemradio)의 data-value 가 목록.
  const picker = () => document.querySelector<HTMLElement>('[data-testid="artifact-version-menu"]');
  const versionItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"][data-value]')].map((item) => item.dataset.value);
  try {
    await act(async () => {
      root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><ArtifactPanel /></NextIntlClientProvider>);
      await flush();
    });
    assert.equal(versionCalls, 1);
    assert.equal(picker(), null, 'v1 only — no picker');

    // 다음 턴: 같은 id 로 v2 가 스트리밍되고, 답변이 끝날 때 저장된다
    await act(async () => {
      useAppStore.setState({ isGenerating: true, artifacts: [{ id: 'dash', kind: 'html', title: '대시보드', lang: null, content: '<p>v2</p>', streaming: false }] });
      await flush();
    });
    assert.equal(versionCalls, 1, 'no refetch while the answer is still being generated');
    saved = [{ version: 1 }, { version: 2 }];
    await act(async () => {
      useAppStore.setState({ isGenerating: false });
      await flush();
    });
    assert.equal(versionCalls, 2);
    const menu = picker();
    assert.ok(menu, 'picker appears after the answer ends');
    assert.deepEqual(versionItems(), ['2', '1'], 'newest first');
    assert.equal(menu.dataset.value, '2');
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    dom.window.close();
  }
});
