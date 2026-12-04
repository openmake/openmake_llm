/**
 * 사이드바에서 대화를 열 때 아티팩트 칩이 제목을 잃지 않는지 — 2026-11-25 기록 결함.
 *
 * 빠른 시작 카드로 새 대화를 시작해 답변(아티팩트 포함)을 받은 직후, 같은 페이지에서 사이드바의 그 대화를 열면
 * 칩이 제목 대신 "아티팩트"로 보이고 헤더 "아티팩트 N" 버튼이 사라졌다(새로고침하면 정상).
 * 대화 열기(openChatSession)는 아티팩트 목록을 비우고 세션 id 를 정하는데, 패널의 복원은 세션 id 가 바뀔 때만
 * 돌아서 지금 열려 있는 대화를 다시 열면 빈 목록이 그대로 남았다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ko from '../../apps/web/messages/ko.json';
import { ArtifactPanel } from '../../apps/web/components/chat/artifact-panel';
import { ArtifactToggle } from '../../apps/web/components/chat/artifact-toggle';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { ApiClient } from '../../apps/web/lib/api-client';
import { openChatSession } from '../../apps/web/lib/open-chat-session';
import { useAppStore } from '../../apps/web/lib/store';

const TITLE = '분기 보고서 초안';
const ANSWER = `정리했습니다.\n\n[[artifact:a1]]`;
const saved = [
  { id: 1, role: 'user', content: '보고서 초안을 써 줘' },
  { id: 2, role: 'assistant', content: ANSWER },
];

/** 서버 응답 — 대화 메시지와 그 대화에 저장된 아티팩트. */
function stubServer(t: TestContext) {
  return t.mock.method(ApiClient, 'get', async (url: string) => {
    if (url.includes('/api/chat/sessions/S/messages')) return { data: { messages: saved } };
    if (url.includes('/api/sessions/S/artifacts')) {
      return { data: { artifacts: [{ artifact_id: 'a1', kind: 'document', title: TITLE, language: null, content: '# 초안' }] } };
    }
    return { data: {} };
  });
}

async function mount() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
          <ArtifactToggle />
          <MessageList />
          <ArtifactPanel />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  return async () => {
    await act(async () => root.unmount());
    queryClient.clear();
    dom.window.close();
  };
}

/** 사이드바 클릭과 같은 호출 — 조회와 패널의 복원 effect 까지 끝낸다. */
async function openFromSidebar(sid: string) {
  let result: Awaited<ReturnType<typeof openChatSession>> | undefined;
  await act(async () => {
    result = await openChatSession(sid);
  });
  await act(async () => {});
  return result;
}

/** 헤더 "아티팩트 N" 버튼 문구. */
const TOGGLE_LABEL = ko.artifacts.artifactCount.replace('{count}', '1');
const buttonTexts = () => [...document.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '');
/** 아이콘이 붙은 버튼 중 헤더 버튼을 뺀 것 — 답변 본문의 아티팩트 칩. */
const chipTexts = () => [...document.querySelectorAll('button')]
  .filter((b) => b.querySelector('svg'))
  .map((b) => b.textContent?.trim() ?? '')
  .filter((text) => text !== TOGGLE_LABEL);
const toggle = () => buttonTexts().includes(TOGGLE_LABEL);

/** 빠른 시작으로 새 대화를 보내 답변이 끝난 직후 — 스트림이 세션 id 를 정하고 아티팩트를 올려 둔 상태. */
function afterQuickStartAnswer() {
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({
    currentSessionId: 'S',
    chatHistory: [
      { role: 'user', content: '보고서 초안을 써 줘' },
      { role: 'assistant', content: ANSWER },
    ],
    artifacts: [{ id: 'a1', kind: 'document', title: TITLE, lang: null, content: '# 초안', streaming: false }],
    activeArtifactId: 'a1',
    artifactPanelOpen: false,
  });
}

test('reopening the conversation that is already open keeps the artifact chip title and the header count', async (t) => {
  stubServer(t);
  afterQuickStartAnswer();
  const cleanup = await mount();
  try {
    assert.ok(chipTexts().includes(TITLE), 'the live answer shows the title before reopening');

    assert.equal(await openFromSidebar('S'), 'opened');

    assert.deepEqual(useAppStore.getState().artifacts.map((a) => a.title), [TITLE]);
    assert.ok(chipTexts().includes(TITLE), `chip must show the title, got ${JSON.stringify(chipTexts())}`);
    assert.ok(!chipTexts().includes(ko.chat.artifactFallback), 'chip must not fall back to the generic label');
    assert.ok(toggle(), 'the header artifact count button must stay');
  } finally {
    await cleanup();
  }
});

test('opening another conversation from the sidebar restores that conversation\'s artifact titles', async (t) => {
  stubServer(t);
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({
    currentSessionId: 'Y',
    chatHistory: [{ role: 'user', content: '다른 대화' }],
    artifacts: [{ id: 'other', kind: 'document', title: '다른 문서', lang: null, content: 'x', streaming: false }],
    activeArtifactId: 'other',
  });
  const cleanup = await mount();
  try {
    assert.equal(await openFromSidebar('S'), 'opened');

    assert.deepEqual(useAppStore.getState().artifacts.map((a) => a.id), ['a1']);
    assert.ok(chipTexts().includes(TITLE), `chip must show the title, got ${JSON.stringify(chipTexts())}`);
    assert.ok(toggle(), 'the header artifact count button must show');
  } finally {
    await cleanup();
  }
});

test('a restore that finishes after a live artifact started keeps both the saved and the live artifact', async (t) => {
  const delayed = Promise.withResolvers<{ data: { artifacts: unknown[] } }>();
  t.mock.method(ApiClient, 'get', (url: string) => (url.includes('/api/sessions/S/artifacts') ? delayed.promise : Promise.resolve({ data: {} })));
  useAppStore.setState(useAppStore.getInitialState(), true);
  const cleanup = await mount();
  try {
    // 열린 대화의 저장본을 조회하는 사이 새 답변이 아티팩트를 스트리밍하기 시작했다.
    await act(async () => useAppStore.getState().setCurrentSessionId('S'));
    await act(async () => useAppStore.getState().startArtifact({ id: 'live', kind: 'document', title: '새 문서', lang: null }));
    await act(async () => {
      delayed.resolve({ data: { artifacts: [{ artifact_id: 'a1', kind: 'document', title: TITLE, language: null, content: '# 초안' }] } });
    });
    await act(async () => {});

    const after = useAppStore.getState();
    assert.deepEqual(after.artifacts.map((a) => a.title), [TITLE, '새 문서']);
    assert.equal(after.artifacts.find((a) => a.id === 'live')?.streaming, true, 'the live artifact must keep streaming');
    assert.equal(after.activeArtifactId, 'live');
  } finally {
    await cleanup();
  }
});
