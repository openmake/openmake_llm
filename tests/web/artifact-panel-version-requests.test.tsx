import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import { ArtifactPanel } from '../../apps/web/components/chat/artifact-panel';
import { getAnonSessionId } from '../../apps/web/lib/anon-session';
import { useAppStore, type Artifact } from '../../apps/web/lib/store';

const dash: Artifact = { id: 'dash', kind: 'html', title: '대시보드', lang: null, content: '<p>최신</p>', streaming: false };
const other: Artifact = { ...dash, id: 'other', title: '다른 아티팩트' };

async function mountPanel(t: TestContext, initial: Partial<ReturnType<typeof useAppStore.getState>> = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  });
  const originalFetch = globalThis.fetch;
  const requests: { url: URL; signal: RequestInit['signal']; resolve: (...versions: number[]) => void }[] = [];
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input), dom.window.location.href);
    if (url.pathname.endsWith('/versions')) {
      // 취소된 요청도 응답시켜 지연 응답이 화면에 반영되지 않는지 검사한다.
      return new Promise<Response>((resolve) => {
        requests.push({ url, signal: options?.signal, resolve: (...versions) => {
          resolve(Response.json({ success: true, data: { versions: versions.map((version) => ({ version })) } }));
        } });
      });
    }
    if (url.pathname.endsWith('/v/1')) {
      return Response.json({ success: true, data: { ...dash, title: '첫 버전', language: null, version: 1 } });
    }
    return Response.json({ success: true, data: {} });
  };
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({ currentSessionId: 's1', artifacts: [dash, other], activeArtifactId: dash.id, artifactPanelOpen: true, ...initial });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const unmount = () => act(async () => root.unmount());
  t.after(async () => {
    await unmount();
    globalThis.fetch = originalFetch;
    dom.window.close();
  });
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><ArtifactPanel /></NextIntlClientProvider>);
  });
  // 버전 메뉴(시안 v2) — 단추의 data-value 가 보이는 버전, 메뉴 항목(menuitemradio)의 data-value 가 목록(최신이 위).
  const picker = () => dom.window.document.querySelector<HTMLButtonElement>('[data-testid="artifact-version-menu"]');
  return {
    requests, picker, unmount,
    versions: () => Array.from(
      dom.window.document.querySelectorAll<HTMLElement>('[role="menuitemradio"][data-value]'),
      (item) => Number(item.dataset.value),
    ),
    selectFirstVersion: async () => {
      const trigger = picker();
      assert.ok(trigger);
      await act(async () => trigger.click());
      const item = dom.window.document.querySelector<HTMLButtonElement>('[role="menuitemradio"][data-value="1"]');
      assert.ok(item);
      await act(async () => {
        item.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
  };
}

async function updatePanel(state: Partial<ReturnType<typeof useAppStore.getState>>) {
  await act(async () => useAppStore.setState(state));
}

test('a version response cannot overwrite the list for a different session or artifact', async (t) => {
  const { requests, versions } = await mountPanel(t);
  await updatePanel({ isGenerating: true });
  await updatePanel({ isGenerating: false });
  await updatePanel({ currentSessionId: 's2' });
  assert.equal(requests[2]?.url.pathname, '/api/sessions/s2/artifacts/dash/versions');
  await act(async () => requests[2].resolve(1, 2, 3));
  await act(async () => {
    requests[0].resolve(1);
    requests[1].resolve(1, 2);
  });
  assert.deepEqual(versions(), [3, 2, 1]);

  await updatePanel({ isGenerating: true });
  await updatePanel({ isGenerating: false });
  await updatePanel({ activeArtifactId: other.id });
  await act(async () => requests[4].resolve(1, 2));
  await act(async () => requests[3].resolve(1, 2, 3, 4));
  assert.deepEqual(versions(), [2, 1]);

  await updatePanel({ isGenerating: true });
  await updatePanel({ isGenerating: false, activeArtifactId: dash.id });
  assert.equal(requests.length, 6, 'one request when generation ends during an artifact switch');
  assert.equal(requests[5].url.pathname, '/api/sessions/s2/artifacts/dash/versions');
  await act(async () => requests[5].resolve(1, 2, 3, 4));
  assert.deepEqual(versions(), [4, 3, 2, 1]);
});

test('consecutive guest turns refresh the list and keep the selected historical version', async (t) => {
  const { requests, picker, versions, selectFirstVersion } = await mountPanel(t);
  const guestId = getAnonSessionId();
  await act(async () => requests[0].resolve(1, 2));
  await selectFirstVersion();
  assert.equal(picker()?.dataset.value, '1');

  await updatePanel({ isGenerating: true, artifacts: [{ ...dash, streaming: true }, other] });
  await updatePanel({ artifacts: [dash, other] });
  assert.equal(requests.length, 1, 'artifact_end arrives before the answer is saved');
  await updatePanel({ isGenerating: false });
  await updatePanel({ isGenerating: true });
  await updatePanel({ isGenerating: false });
  assert.equal(requests.length, 3);
  assert.ok(requests.every(({ url }) => url.searchParams.get('anonSessionId') === guestId), 'requests keep the guest owner');
  await act(async () => requests[2].resolve(1, 2, 3, 4));
  await act(async () => requests[1].resolve(1, 2, 3));
  assert.deepEqual(versions(), [4, 3, 2, 1]);
  assert.equal(picker()?.dataset.value, '1');
});

test('version requests wait for an open saved artifact and are cancelled on unmount', async (t) => {
  const { requests, unmount } = await mountPanel(t, { artifactPanelOpen: false });
  await updatePanel({ isGenerating: true });
  await updatePanel({ isGenerating: false });
  assert.equal(requests.length, 0, 'closed panel');

  await updatePanel({ artifactPanelOpen: true, artifacts: [] });
  assert.equal(requests.length, 0, 'no active artifact');
  await updatePanel({ artifacts: [{ ...dash, taskId: 'task' }] });
  assert.equal(requests.length, 0, 'task artifact');

  await updatePanel({ artifacts: [dash], isGenerating: true });
  assert.equal(requests.length, 0, 'answer in progress');
  await updatePanel({ isGenerating: false });
  assert.equal(requests.length, 1);
  await unmount();
  assert.equal(requests[0].signal?.aborted, true);
  await act(async () => requests[0].resolve(1, 2));
});
