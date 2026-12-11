import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import ArtifactsGalleryPage from '../../apps/web/app/(workspace)/artifacts/page';
import { ArtifactPanel } from '../../apps/web/components/chat/artifact-panel';
import { ApiClient } from '../../apps/web/lib/api-client';
import { useAppStore, type Artifact } from '../../apps/web/lib/store';

const first: Artifact = { id: 'first', kind: 'markdown', title: '첫 아티팩트', lang: null, content: '첫 아티팩트의 최신 본문' };
const second: Artifact = { ...first, id: 'second', title: '둘째 아티팩트', content: '둘째 아티팩트의 최신 본문' };
const bodyPath = (sessionId: string, artifactId: string, version: number) => `/api/sessions/${sessionId}/artifacts/${artifactId}/v/${version}`;
const versionPathMarker = '/v/';

async function mount(t: TestContext, screen: React.ReactElement) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    HTMLElement: dom.window.HTMLElement, getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  });
  const versions = [1, 2, 3].map((version) => ({ version }));
  const gallery = [first, second].map(({ id, kind, lang, title }) => (
    { sessionId: 's1', artifactId: id, kind, lang, title, version: 3, published: false }
  ));
  const pending: { path: string; signal: RequestInit['signal']; resolve: (response: Response) => void }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
    const { pathname } = new URL(String(input), dom.window.location.href);
    if (pathname.endsWith('/versions')) return Response.json({ success: true, data: { versions } });
    if (pathname === '/api/artifacts/gallery') return Response.json({ success: true, data: { items: gallery } });
    assert.ok(pathname.includes(versionPathMarker), pathname);
    // AbortSignal을 관찰하되 이미 전송된 응답처럼 취소 뒤에도 응답할 수 있게 한다.
    return new Promise<Response>((resolve) => pending.push({ path: pathname, signal: options?.signal, resolve }));
  });
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({ currentSessionId: 's1', artifacts: [first, second], activeArtifactId: first.id, artifactPanelOpen: true });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const unmount = () => act(async () => root.unmount());
  t.after(async () => {
    await unmount();
    dom.window.close();
  });
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">{screen}</NextIntlClientProvider>);
  });
  // 갤러리 모달은 버전 select, 채팅 패널은 버전 메뉴(시안 v2 — 단추 data-value · 항목 menuitemradio)를 쓴다.
  const gallerySelect = () => document.querySelector<HTMLSelectElement>('select[aria-label="버전 선택"]');
  const picker = () => {
    const select = gallerySelect();
    if (select) return { value: select.value };
    const menu = document.querySelector<HTMLElement>('[data-testid="artifact-version-menu"]');
    assert.ok(menu);
    return { value: menu.dataset.value };
  };
  return {
    picker,
    unmount,
    text: () => document.querySelector('aside, [role="dialog"]')?.textContent,
    select: (version: number) => act(async () => {
      const el = gallerySelect();
      if (el) {
        el.value = String(version);
        el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        return;
      }
      const item = document.querySelector<HTMLButtonElement>(`[role="menuitemradio"][data-value="${version}"]`);
      assert.ok(item);
      item.click();
    }),
    click: (el: HTMLElement) => act(async () => el.click()),
    nextRequest: (path: string) => {
      const request = pending.shift();
      assert.equal(request?.path, path);
      assert.ok(request);
      return {
        signal: request.signal,
        respond: (content: string) => act(async () => request.resolve(Response.json({
          success: true, data: { kind: 'markdown', title: '저장된 버전', language: null, content },
        }))),
        fail: () => act(async () => request.resolve(new Response(null, { status: 500 }))),
      };
    },
  };
}

test('the panel keeps v2 when v1 responds last and keeps v2 when the next read fails', async (t) => {
  const panel = await mount(t, <ArtifactPanel />);
  await panel.select(1);
  const v1 = panel.nextRequest(bodyPath('s1', first.id, 1));
  await panel.select(2);
  const v2 = panel.nextRequest(bodyPath('s1', first.id, 2));
  await v2.respond('두 번째 버전 본문');
  await v1.respond('늦게 도착한 첫 버전 본문');
  assert.equal(panel.picker().value, '2');
  assert.match(panel.text() ?? '', /두 번째 버전 본문/);
  assert.equal(v1.signal?.aborted, true);

  await panel.select(1);
  await panel.nextRequest(bodyPath('s1', first.id, 1)).fail();
  assert.equal(panel.picker().value, '2');
  assert.match(panel.text() ?? '', /두 번째 버전 본문/);
});

test('the panel cancels a historical read when the latest version is selected', async (t) => {
  const panel = await mount(t, <ArtifactPanel />);
  await panel.select(2);
  await panel.nextRequest(bodyPath('s1', first.id, 2)).respond('두 번째 버전 본문');
  await panel.select(1);
  const v1 = panel.nextRequest(bodyPath('s1', first.id, 1));
  await panel.select(3);
  await v1.respond('늦게 도착한 첫 버전 본문');
  assert.equal(panel.picker().value, '3');
  assert.ok(panel.text()?.includes(first.content));
  assert.equal(v1.signal?.aborted, true);
});

test('the panel cancels body reads across artifact and session changes', async (t) => {
  const panel = await mount(t, <ArtifactPanel />);
  await panel.select(1);
  const firstRequest = panel.nextRequest(bodyPath('s1', first.id, 1));
  await act(async () => useAppStore.setState({ activeArtifactId: second.id }));
  await firstRequest.respond('이전 아티팩트 본문');
  assert.equal(panel.picker().value, '3');
  assert.ok(panel.text()?.includes(second.content));
  assert.equal(firstRequest.signal?.aborted, true);

  await panel.select(1);
  const sessionRequest = panel.nextRequest(bodyPath('s1', second.id, 1));
  const newSessionBody = '새 세션의 최신 본문';
  await act(async () => useAppStore.setState({
    currentSessionId: 's2', artifacts: [{ ...second, content: newSessionBody }],
  }));
  await sessionRequest.respond('이전 세션 본문');
  assert.equal(panel.picker().value, '3');
  assert.ok(panel.text()?.includes(newSessionBody));
  assert.equal(sessionRequest.signal?.aborted, true);
});

test('the unmounted panel ignores the payload before updating the historical version', async (t) => {
  const panel = await mount(t, <ArtifactPanel />);
  const get = ApiClient.get;
  let bodyReads = 0;
  t.mock.method(ApiClient, 'get', async (path: string, options?: Parameters<typeof get>[1]) => {
    const response = await get<{ data: unknown }>(path, options);
    return {
      get data() {
        bodyReads += 1;
        return response.data;
      },
    };
  });
  await panel.select(1);
  const request = panel.nextRequest(bodyPath('s1', first.id, 1));
  await panel.unmount();
  await request.respond('언마운트 뒤 도착한 본문');
  assert.equal(bodyReads, 0);
  assert.equal(request.signal?.aborted, true);
});

test('the gallery keeps v2 when an older body read settles and cancels reads on close', async (t) => {
  const gallery = await mount(t, <ArtifactsGalleryPage />);
  await gallery.click(document.querySelector<HTMLButtonElement>('button[aria-label="상세 보기"]')!);
  await gallery.nextRequest(bodyPath('s1', first.id, 3)).respond('세 번째 버전 본문');
  await gallery.select(1);
  const v1 = gallery.nextRequest(bodyPath('s1', first.id, 1));
  await gallery.select(2);
  await gallery.nextRequest(bodyPath('s1', first.id, 2)).respond('두 번째 버전 본문');
  await v1.respond('늦게 도착한 첫 버전 본문');
  assert.equal(gallery.picker().value, '2');
  assert.match(gallery.text() ?? '', /두 번째 버전 본문/);
  assert.equal(v1.signal?.aborted, true);

  await gallery.select(1);
  const pending = gallery.nextRequest(bodyPath('s1', first.id, 1));
  await gallery.click(document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="닫기"]')!);
  await pending.respond('닫힌 뒤 도착한 본문');
  assert.equal(gallery.text(), undefined);
  assert.equal(pending.signal?.aborted, true);
});

test('the gallery loads the new target when both artifacts select the same version number', async (t) => {
  const gallery = await mount(t, <ArtifactsGalleryPage />);
  const [openFirst, openSecond] = document.querySelectorAll<HTMLButtonElement>('button[aria-label="상세 보기"]');
  await gallery.click(openFirst);
  const oldTarget = gallery.nextRequest(bodyPath('s1', first.id, 3));
  await gallery.click(openSecond);
  await gallery.nextRequest(bodyPath('s1', second.id, 3)).respond(second.content);
  await oldTarget.respond(first.content);
  assert.equal(gallery.picker().value, '3');
  assert.ok(gallery.text()?.includes(second.content));
  assert.equal(oldTarget.signal?.aborted, true);
});
