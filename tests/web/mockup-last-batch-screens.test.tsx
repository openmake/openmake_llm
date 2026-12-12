/**
 * 시안 마지막 묶음(재감사 3장 · 6장) — 화면에 그려 확인하는 쪽.
 *
 * - ST5 글자 수: 사용자 지시 설명 줄 끝에 " · 0 / 4000자"(시안 .x-field 설명 줄), 입력 아래 오른쪽 줄은 없다.
 * - ST8 카드 안쪽: 설정 카드 행 여백 좌우 18(테두리 1 안쪽이라 17).
 * - AG7 산출물 행: 시안 .x-perm — 종류 아이콘 + 파일 이름 + 오른쪽 옅은 폴더 경로, 행 바탕 surface-2 · 모서리 element.
 * - N5 "시작": lib/date-format 의 짧은 형식(같은 해 "12월 1일 09:00"), 정확한 시각은 title, 고정폭 글꼴이 아니다.
 * - AG7 작업 지시: 옆 칸 카드 여백 12/14(테두리 안 11/13), 카드 모양 입력.
 * - X5 플러그인 드로어: 폭 440, 머리 48 아이콘 칸 + "v버전 · 공개 범위", 첫 줄 배지(배포 · 권한 · 업데이트 상태).
 * - N1 좁은 화면 아티팩트 시트: 생성 중이면 머리에 "중단"(입력창과 같은 이름 · 44), 넓은 화면 · 생성 끝에는 없다.
 * - N2 빈 미리보기: 그릴 것이 없으면 코드 탭을 먼저 연다. 사용자가 탭을 고른 뒤에는 그대로 둔다.
 */
import './dom-before-react';
import { mount as mountView, ok, type Routes } from './install-harness';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import SettingsPage from '../../apps/web/app/(workspace)/settings/settings-screen';
import { AgentTaskDetailScreen } from '../../apps/web/components/agent-tasks/task-detail-screen';
import { ExtensionsWorkspace } from '../../apps/web/components/extensions/extensions-workspace';
import { ArtifactPanel } from '../../apps/web/components/chat/artifact-panel';
import { readExtensionLocation } from '../../apps/web/lib/extensions-workspace';
import { GENERATION_STOP_EVENT } from '../../apps/web/lib/generation-stop';
import { useAppStore, type Artifact } from '../../apps/web/lib/store';

const classes = (el: Element | null | undefined) => new Set((el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean));
const settle = async () => {
  for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };

/** jsdom 전역 + fetch 응답 + 그리기. wide = 넓은 화면(lg) matchMedia */
async function mount(t: TestContext, node: ReactNode, respond: (path: string, init?: RequestInit) => unknown, { url = 'http://localhost/', wide = true } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url, pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, CustomEvent: dom.window.CustomEvent,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  (dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: wide, addEventListener() {}, removeEventListener() {} });
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    const out = respond(pathname, init);
    return out instanceof Response ? out : Response.json({ success: true, data: out ?? {} });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const search = new URL(url).searchParams;
  await act(async () => {
    root.render(
      <AppRouterContext.Provider value={router as never}>
        <SearchParamsContext.Provider value={search as never}>
          <QueryClientProvider client={client}>
            <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>
          </QueryClientProvider>
        </SearchParamsContext.Provider>
      </AppRouterContext.Provider>,
    );
  });
  await settle();
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
    dom.window.close();
  });
  return dom;
}

const signedIn = () => useAppStore.setState({
  authResolved: true,
  auth: { currentUser: { id: '7', email: 'name@example.com', name: 'n', role: 'user' }, isGuestMode: false },
});

/* ── ST5 · ST8 설정 ──────────────────────────────────────── */

test('ST5 글자 수는 사용자 지시 설명 줄 끝에, ST8 설정 카드 행 여백은 좌우 18(테두리 안 17)', async (t) => {
  useAppStore.setState(useAppStore.getInitialState(), true);
  signedIn();
  const dom = await mount(t, <SettingsPage />, (path) => {
    if (path === '/api/models') return { defaultModel: 'local-llm:m', models: [{ modelId: 'local-llm:m', name: 'm', provider: 'local-llm' }], imageModel: null };
    if (path === '/api/users/me/custom-instructions') return { customInstructions: '짧게 답해 줘' };
    if (path === '/api/users/me/model-assignments') return { slots: [], assignments: [], effective: [] };
    if (path === '/api/external-keys') return { providers: [] };
    return {};
  }, { url: 'http://localhost/settings?tab=model' });
  const doc = dom.window.document;
  const count = doc.querySelector('[data-char-count]');
  assert.ok(count, '글자 수');
  assert.equal(count!.textContent, ko.settings.customInstructions.charCount.replace('{count}', String('짧게 답해 줘'.length)).replace('{max}', '4000'));
  const description = count!.closest('p')!;
  assert.ok(description.textContent!.startsWith(ko.settings.customInstructions.description), '설명 줄 안(시안 .x-field 설명 줄 끝)');
  const textarea = doc.querySelector('textarea')!;
  assert.ok(description.compareDocumentPosition(textarea) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, '입력보다 위');
  assert.equal(doc.querySelectorAll('[data-char-count]').length, 1, '입력 아래 오른쪽 줄은 없다');
  const card = textarea.closest('[class*="px-[17px]"]');
  assert.ok(card && classes(card).has('py-0'), '카드 행 여백 좌우 17(+테두리 1 = 18)');
});

/* ── AG7 · N5 에이전트 상세 ──────────────────────────────── */

/*
  "시작"은 사용자 브라우저(프로세스) 시간대로 보인다 — UTC 고정 시각을 넣으면 러너 시간대마다 글자가 달라진다(CI UTC 00:00 ↔ KST 09:00).
  date-format.test 와 같이 시작 시각을 로컬 시각으로 만든다. 같은 해 · 같은 달에서 오늘과 열흘 넘게 떨어진 날이라
  실행한 날짜와 무관하게 "오늘 · 어제 · 내일"이 아닌 "월 일 시:분" 표기가 된다.
*/
const startedLocal = (() => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() <= 15 ? 25 : 5, 9, 0);
})();
const startedShort = `${startedLocal.getMonth() + 1}월 ${startedLocal.getDate()}일 09:00`;

const doneTask = {
  id: 'task-9', goal: '분기 보고서\n표와 그림을 만든다', status: 'completed', progress: 100, current_turn: 4, max_turns: 8,
  model: 'local-model', executor: 'sandbox', approval_policy: 'all', created_at: startedLocal.toISOString(), plan: [],
};

test('AG7 산출물 행(종류 아이콘 · 이름 · 폴더) · N5 "시작" 짧은 날짜 · 작업 지시 카드 여백', async (t) => {
  useAppStore.setState(useAppStore.getInitialState(), true);
  signedIn();
  const dom = await mount(t, <AgentTaskDetailScreen taskId="task-9" />, (path) => {
    if (path === '/api/agent-tasks/task-9') return { task: doneTask, steps: [] };
    if (path === '/api/agent-tasks/task-9/files') return { files: ['reports/q4/summary.md', 'data/sales.csv', 'chart.png'] };
    if (path.endsWith('/subagents')) return { traces: [] };
    if (path.endsWith('/checkpoints')) return { checkpoints: [] };
    return {};
  }, { url: 'http://localhost/agent-tasks/task-9' });
  const doc = dom.window.document;
  const rows = [...doc.querySelectorAll('[data-task-outputs] button')];
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.querySelector('[data-output-name]')?.textContent), ['summary.md', 'sales.csv', 'chart.png'], '이름은 파일 이름만');
  assert.deepEqual(rows.map((r) => r.querySelector('[data-output-dir]')?.textContent ?? ''), ['reports/q4/', 'data/', ''], '폴더는 오른쪽 옅은 글자');
  assert.deepEqual(rows.map((r) => r.getAttribute('data-output-kind')), ['text', 'table', 'image']);
  assert.ok(rows[0].getAttribute('title')!.endsWith('reports/q4/summary.md'), '전체 경로는 title 에 남는다');
  for (const c of ['bg-surface-2', 'rounded-[var(--radius-element)]', 'px-3', 'py-2.5', 'text-sm', 'gap-2.5']) assert.ok(classes(rows[0]).has(c), `행: ${c}`);
  assert.ok(rows[0].querySelector('svg.h-\\[15px\\]'), '종류 아이콘 15');

  const started = doc.querySelector('[data-task-started]')!;
  assert.equal(started.textContent, startedShort, '같은 해는 "월 일 시:분"(lib/date-format, 24시간제)');
  assert.ok(started.getAttribute('title'), '정확한 시각은 title');
  assert.ok(!classes(started).has('font-mono'), '고정폭 글꼴이 아니다');
});

test('AG7 작업 지시 — 옆 칸 카드 여백 12/14(테두리 안 11/13), 카드 모양 입력', async (t) => {
  useAppStore.setState(useAppStore.getInitialState(), true);
  signedIn();
  const dom = await mount(t, <AgentTaskDetailScreen taskId="task-9" />, (path) => {
    if (path === '/api/agent-tasks/task-9') return { task: { ...doneTask, status: 'running' }, steps: [] };
    if (path === '/api/agent-tasks/approvals/pending') return { pending: [] };
    return {};
  }, { url: 'http://localhost/agent-tasks/task-9' });
  const steering = dom.window.document.querySelector('[data-steering="card"]');
  assert.ok(steering, '카드 모양 입력');
  const card = classes(steering!.parentElement);
  assert.ok(card.has('p-[11px_13px]') && !card.has('p-4'), '카드 여백 11/13(기본 p-4 를 대신한다)');
});

/* ── X5 플러그인 드로어 ──────────────────────────────────── */

const plugin = {
  id: 'e1', name: 'design-utilities', version: '2.1.3', description: 'd', source_url: 'https://github.com/example/design-utilities', source_ref: 'abcdef0',
  visibility: 'shared', permission_state: 'reviewed', permissions_requested: ['network:internet'], permissions_granted: ['network:internet'], manifest: {},
  org_deployment: { mode: 'default_on', removable: true },
};
const pluginRoutes: Routes = {
  'GET /api/addons': () => ok({ addons: [{ id: 'extension-curation', enabled: true }] }),
  'GET /api/users/me/extensions': () => ok({ extensions: [plugin] }),
  'GET /api/users/me/extensions/e1': () => ok({ components: { skills: [], mcpServers: [], commands: [], agents: [], hooks: [] } }),
};
function Workspace({ path }: { path: string }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }));
  const location = new URL(path, 'http://localhost');
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={location.pathname}>
        <SearchParamsContext.Provider value={location.searchParams as never}>
          <QueryClientProvider client={client}>
            <ExtensionsWorkspace {...readExtensionLocation(Object.fromEntries(location.searchParams))} />
          </QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

test('X5 플러그인 드로어 — 폭 440, 머리 48 아이콘 칸 + "v버전 · 공개 범위", 첫 줄 배지(배포 · 권한)', async () => {
  useAppStore.setState(useAppStore.getInitialState(), true);
  signedIn();
  const v = await mountView(<Workspace path="/extensions?type=plugin&item=e1" />, pluginRoutes);
  try {
    const doc = v.window.document;
    await v.until(() => !!doc.querySelector('[data-testid="ext-drawer-icon"]'), '드로어 머리');
    const icon = doc.querySelector('[data-testid="ext-drawer-icon"]')!;
    for (const c of ['h-12', 'w-12', 'rounded-[13px]', 'bg-surface-2']) assert.ok(classes(icon).has(c), `아이콘 칸: ${c}`);
    assert.equal(icon.getAttribute('aria-hidden'), 'true');
    assert.ok(icon.querySelector('svg.h-\\[22px\\]'), '아이콘 22');
    const header = icon.parentElement!.closest('div')!;
    assert.ok(doc.body.textContent!.includes(`v2.1.3 · ${ko.extensions.share.shared}`), '부제 "v버전 · 공개 범위"');
    assert.ok(header);
    const badges = doc.querySelector('[data-testid="ext-drawer-badges"]')!;
    assert.ok(badges.textContent!.includes(ko.extensions.deployment.defaultOn), '배포 방식');
    assert.ok(badges.querySelector('[data-testid="ext-permission-badge"]'), '권한');
    const sized = [...doc.querySelectorAll<HTMLElement>('[style]')].find((el) => el.style.cssText.includes('27.5rem'));
    assert.ok(sized, '드로어 폭 min(27.5rem, 100vw) = 440');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

/* ── N1 · N2 아티팩트 패널 ───────────────────────────────── */

const streaming: Artifact = { id: 'a1', kind: 'html', title: '대시보드', lang: 'html', content: '<!doctype html><html><head>', streaming: true };
const cut: Artifact = { id: 'a2', kind: 'html', title: '분기 매출', lang: 'html', content: '<!doctype html>\n<html>\n<head>\n<style>\nbody { margin: 0;', streaming: false, unsaved: true };
const page: Artifact = { id: 'a3', kind: 'html', title: '보고서', lang: 'html', content: '<!doctype html><p>첫 줄</p>', streaming: false };

async function openPanel(t: TestContext, artifact: Artifact, { wide = true, generating = false } = {}) {
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({
    currentSessionId: 's1', artifacts: [artifact], activeArtifactId: artifact.id, artifactPanelOpen: true,
    isGenerating: generating, turnArtifactIds: generating ? [artifact.id] : [],
  });
  return mount(t, <ArtifactPanel />, (path) => (path.endsWith('/versions') ? { versions: [{ version: 1 }] } : {}), { wide });
}
const selectedTab = (dom: JSDOM) => dom.window.document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim();

test('N1 좁은 화면 시트 — 생성 중이면 머리에 "중단"(입력창과 같은 이름 · 44), 누르면 중단 요청', async (t) => {
  const dom = await openPanel(t, streaming, { wide: false, generating: true });
  const stop = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="artifact-sheet-stop"]');
  assert.ok(stop, '시트 머리에 중단');
  assert.equal(stop!.getAttribute('aria-label'), ko.composer.stop, '입력창 중단과 같은 이름');
  assert.ok(classes(stop).has('h-11') && classes(stop).has('w-11'), '44');
  assert.equal(dom.window.document.querySelector('aside')?.getAttribute('role'), 'dialog', '시트(좁은 화면)');
  let requested = 0;
  dom.window.addEventListener(GENERATION_STOP_EVENT, () => { requested += 1; });
  await act(async () => { stop!.click(); });
  assert.equal(requested, 1, '입력창 중단과 같은 abort 로 간다(소켓 훅이 듣는다)');
  assert.equal(useAppStore.getState().artifactPanelOpen, true, '시트를 닫지 않는다');
});

test('N1 넓은 화면(입력창이 보인다)과 생성이 끝난 시트에는 중단이 없다', async (t) => {
  const wide = await openPanel(t, streaming, { wide: true, generating: true });
  assert.equal(wide.window.document.querySelector('[data-testid="artifact-sheet-stop"]'), null, '넓은 화면');
  const idle = await openPanel(t, page, { wide: false, generating: false });
  assert.equal(idle.window.document.querySelector('[data-testid="artifact-sheet-stop"]'), null, '생성 끝');
});

test('N2 그릴 것이 없는 미리보기 — 코드 탭을 먼저 연다(본문이 있으면 미리보기 그대로)', async (t) => {
  const blank = await openPanel(t, cut);
  assert.equal(selectedTab(blank), ko.artifacts.panel.tabCode, '빈 미리보기는 코드 탭');
  const normal = await openPanel(t, page);
  assert.equal(selectedTab(normal), ko.artifacts.panel.tabPreview, '그릴 것이 있으면 미리보기');
});

test('N2 사용자가 미리보기 탭을 고르면 빈 미리보기라도 그대로 둔다', async (t) => {
  const dom = await openPanel(t, cut);
  const preview = [...dom.window.document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent?.includes(ko.artifacts.panel.tabPreview))!;
  await act(async () => { preview.click(); });
  await settle();
  assert.equal(selectedTab(dom), ko.artifacts.panel.tabPreview, '고른 탭');
  await act(async () => { useAppStore.setState({ artifacts: [{ ...cut, content: `${cut.content} }` }] }); });
  await settle();
  assert.equal(selectedTab(dom), ko.artifacts.panel.tabPreview, '같은 아티팩트가 다시 그려져도 고른 탭을 바꾸지 않는다');
});
