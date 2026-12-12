/**
 * 쪽 화면 틀(시안 v2 .x-page · .x-page-in · .x-ph1) — 기록 · 확장 · 설정 · 관리자 · 에이전트 작업이 같은 틀을 쓴다.
 * 틀(PageFrame)이 스크롤 컨테이너 하나를 만들고, 그 안의 머리(PageHeader)는 흐름 안(아래 선 없음)에 서며
 * 본문(PageBody)은 스크롤 영역을 겹쳐 만들지 않는다. 관리자는 레이아웃이, add-on 관리자 화면은 catch-all 이 틀을 준다.
 * 시안에 없는 워크스페이스 쪽 화면(아티팩트 · 승인 · 사용량 · 개발자 허브 · 커스텀 에이전트 · 설치 · 조직 배포 · 지식)도 같은 틀이다.
 */
import { fail, mount, ok, type Routes, type View } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { isValidElement, useState, type ReactElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import { PageBody, PageFrame, PageHeader } from '../../apps/web/components/ui/primitives';
import { PageTabs } from '../../apps/web/components/ui/page-tabs';
import { AdminGuard } from '../../apps/web/components/admin-guard';
import { useAppStore } from '../../apps/web/lib/store';
import { WEB_ADDON_PAGES, renderAddonPage } from '../../apps/web/addons/pages';
import AdminLayout from '../../apps/web/app/(workspace)/admin/layout';
import AdminAddonPage from '../../apps/web/app/(workspace)/(admin-addons)/admin/[...addonPath]/page';
import AdminPage from '../../apps/web/app/(workspace)/admin/page';
import HistoryPage from '../../apps/web/app/(workspace)/history/page';
import SettingsScreen from '../../apps/web/app/(workspace)/settings/settings-screen';
import { ExtensionsWorkspace } from '../../apps/web/components/extensions/extensions-workspace';
import { AgentTasksListScreen } from '../../apps/web/components/agent-tasks/task-list-screen';
import { AgentTaskDetailScreen } from '../../apps/web/components/agent-tasks/task-detail-screen';
import { ResearchPage } from '../../apps/web/addons/deep-research/pages/research-page';
import ArtifactsGalleryPage from '../../apps/web/app/(workspace)/artifacts/page';
import ApprovalsPage from '../../apps/web/app/(workspace)/approvals/page';
import UsagePage from '../../apps/web/app/(workspace)/usage/page';
import DeveloperPage from '../../apps/web/app/(workspace)/developer/page';
import ApiAccessPage from '../../apps/web/app/(workspace)/api-access/page';
import DesktopAppPage from '../../apps/web/app/(workspace)/desktop-app/page';
import CustomAgentsPage from '../../apps/web/app/(workspace)/custom-agents/page';
import { InstallPage } from '../../apps/web/components/install/install-page';
import { OrganizationExtensionsScreen } from '../../apps/web/components/organizations/org-extension-deployments';
import { SpaceListView } from '../../apps/web/addons/knowledge/pages/space-list';

const NOW = new Date().toISOString();

function identity(role: 'admin' | 'user') {
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'name@example.com', name: 'a', role }, isGuestMode: false } as never });
}

function Providers({ pathname, children }: { pathname: string; children?: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={pathname}>
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

const cls = (el: Element | null | undefined) => (el?.getAttribute('class') ?? '').split(/\s+/);

/** 화면이 쪽 틀 하나 안에 머리(흐름 안 · 선 없음)와 본문을 둔다 — 시안 폭(px)과 제목을 함께 본다 */
function assertFramed(v: View, width: number, title: string) {
  const doc = v.window.document;
  const frames = doc.querySelectorAll('[data-page-frame]');
  assert.equal(frames.length, 1, '쪽 틀은 하나');
  const frame = frames[0];
  for (const c of ['relative', 'min-h-0', 'flex-1', 'overflow-y-auto']) assert.ok(cls(frame).includes(c), `틀이 스크롤 컨테이너다(${c})`);
  assert.ok(cls(frame.firstElementChild).includes(`max-w-[${width}px]`), `안쪽 최대 폭 ${width}`);
  const header = frame.querySelector('[data-page-header]');
  assert.ok(header, '머리는 틀(스크롤 흐름) 안');
  assert.ok(!cls(header).includes('border-b'), '머리 아래 선 없음');
  assert.ok(cls(header).includes('mb-[18px]'), '머리 아래 18');
  assert.equal(header!.querySelector('h1')?.textContent, title);
  // 실패 메시지가 DOM 요소를 통째로 펼치지 않게 개수 · 같음만 본다
  assert.equal(frame.querySelectorAll('.overflow-y-auto.flex-1').length, 0, '틀 안에 페이지 스크롤 영역을 겹쳐 만들지 않는다');
  return { frame, header: header! };
}

test('틀 안의 머리 · 본문 · 탭은 흐름 안 모양이고, 틀 밖은 종전 머리 띠 · 1152 본문을 쓴다', async () => {
  identity('user');
  const v = await mount(
    <Providers pathname="/a">
      <PageFrame width="wide">
        <PageHeader
          title="제목"
          description={<span data-testid="meta">상태 줄</span>}
          badge={<span data-testid="badge">관리자 전용</span>}
          actions={<button type="button">동작</button>}
        />
        <PageTabs tabs={[{ href: '/a', label: 'A' }, { href: '/b', label: 'B' }]} label="탭" />
        <PageBody className="space-y-6"><p data-testid="body">본문</p></PageBody>
      </PageFrame>
    </Providers>,
  );
  try {
    const doc = v.window.document;
    const { frame, header } = assertFramed(v, 1120, '제목');
    const h1 = header.querySelector('h1')!;
    for (const c of ['text-[24px]', 'sm:text-[26px]', 'leading-[1.2]']) assert.ok(cls(h1).includes(c), `제목 모양(${c}) — 시안 26/1.2, 모바일 24`);
    // 배지는 제목 옆 — 제목(h1)의 접근 이름에는 섞이지 않는다
    const badge = doc.querySelector('[data-testid="badge"]')!;
    assert.ok(!h1.contains(badge) && h1.parentElement!.contains(badge));
    // 설명이 요소면 문단 대신 같은 글자 모양의 블록
    assert.equal(doc.querySelector('[data-testid="meta"]')!.parentElement!.tagName, 'DIV');
    assert.ok(cls(header.lastElementChild).includes('ml-auto'), '동작은 오른쪽');
    const tabs = doc.querySelector('nav[aria-label="탭"]')!;
    assert.ok(frame.contains(tabs) && !cls(tabs).includes('px-4') && cls(tabs).includes('mb-[18px]'), '탭은 틀의 안쪽 폭을 따른다');
    const body = doc.querySelector('[data-testid="body"]')!.parentElement!;
    assert.deepEqual(cls(body), ['space-y-6'], '본문은 className 만 단 블록');
  } finally { await v.cleanup(); }

  const legacy = await mount(
    <Providers pathname="/a">
      <PageHeader title="제목" description="설명" />
      <PageBody><p data-testid="body">본문</p></PageBody>
    </Providers>,
  );
  try {
    const doc = legacy.window.document;
    assert.ok(!doc.querySelector('[data-page-frame]'), '틀 밖');
    const band = doc.querySelector('h1')!.parentElement!.parentElement!;
    assert.ok(cls(band).includes('border-b') && cls(band).includes('px-4'), '틀 밖 머리는 화면 폭 띠');
    const inner = doc.querySelector('[data-testid="body"]')!.parentElement!;
    assert.ok(cls(inner.parentElement).includes('overflow-y-auto') && cls(inner).includes('max-w-6xl'), '틀 밖 본문은 제 스크롤 영역 + 1152');
  } finally { await legacy.cleanup(); }
});

const element = (node: unknown): ReactElement<{ children?: ReactNode; width?: string }> => {
  assert.ok(isValidElement(node));
  return node as ReactElement<{ children?: ReactNode; width?: string }>;
};

test('관리자 레이아웃과 add-on 관리자 catch-all 은 가드 안에서 같은 쪽 틀(1120)로 감싼다', async () => {
  const child = <p>화면</p>;
  const layout = element(AdminLayout({ children: child }));
  assert.equal(layout.type, AdminGuard);
  const frame = element(layout.props.children);
  assert.equal(frame.type, PageFrame);
  assert.equal(frame.props.width, 'wide');
  assert.equal(frame.props.children, child);

  // add-on 이 무엇이든(레지스트리의 관리자 영역 화면 전부) 같은 틀 — Base 는 이름을 모른다
  const adminPages = WEB_ADDON_PAGES.filter((p) => p.area === 'admin');
  assert.ok(adminPages.length > 0);
  for (const { path } of adminPages) {
    const page = element(await AdminAddonPage({ params: Promise.resolve({ addonPath: [path] }), searchParams: Promise.resolve({}) }));
    assert.equal(page.type, AdminGuard, path);
    const inner = element(page.props.children);
    assert.equal(inner.type, PageFrame, path);
    assert.equal(inner.props.width, 'wide', path);
    assert.equal(element(inner.props.children).type, element(renderAddonPage([path], {}, undefined, 'admin')).type, path);
  }
});

test('관리자 대시보드 — 틀 안 머리, 배지는 제목 옆, 관리자 탭은 틀의 안쪽 폭', async () => {
  identity('admin');
  const routes: Routes = { 'GET /api/addons': () => ok({ addons: [] }) };
  const v = await mount(<Providers pathname="/admin"><AdminLayout><AdminPage /></AdminLayout></Providers>, routes);
  try {
    const { frame, header } = assertFramed(v, 1120, ko.admin.title);
    const h1 = header.querySelector('h1')!;
    assert.ok(h1.parentElement!.textContent!.includes(ko.admin.adminOnly) && !h1.textContent!.includes(ko.admin.adminOnly), '"관리자 전용" 은 제목 옆');
    assert.ok(!header.lastElementChild!.textContent!.includes(ko.admin.adminOnly), '오른쪽 동작 칸에는 없다');
    const nav = v.window.document.querySelector(`nav[aria-label="${ko.adminNavigation.label}"]`)!;
    assert.ok(frame.contains(nav) && !cls(nav).includes('px-4'), '관리자 탭은 틀 안');
    assert.ok(cls(nav).includes('mb-[18px]'), '둘째 줄 탭이 없으면 첫 줄이 본문과 18 띄운다');
  } finally { await v.cleanup(); }
});

test('대화 기록 — 틀(960) 안에 머리 · 검색, 그 아래 폴더 레일 200 + 결과 두 열(결과는 따로 스크롤하지 않는다)', async () => {
  identity('user');
  const v = await mount(<Providers pathname="/history"><HistoryPage /></Providers>, {
    'GET /api/addons': () => ok({ addons: [] }),
    'GET /api/chat/folders': () => ok({ folders: [{ id: 'f1', name: '리서치 메모', sessionCount: 1 }] }),
    'GET /api/agent-tasks': () => ok({ tasks: [] }),
    'GET /api/chat/conversations': () => ok({ sessions: [{ id: 'c1', title: 'vLLM 프리픽스 캐싱 정리', updatedAt: NOW, messageCount: 4, model: 'm', folderId: null, tags: [] }] }),
  });
  try {
    await v.until(() => v.text().includes('vLLM 프리픽스 캐싱 정리'), '목록');
    const { frame } = assertFramed(v, 960, ko.history.title);
    const doc = v.window.document;
    const rail = doc.querySelector(`nav[aria-label="${ko.history.folders.railFolders}"]`)!;
    const grid = rail.closest('aside')!.parentElement!;
    assert.ok(cls(grid).includes('md:grid-cols-[200px_minmax(0,1fr)]') && cls(grid).includes('md:gap-7'), '시안 .x-hist 200 + 1fr, 사이 28');
    assert.ok(frame.contains(grid));
    const search = doc.querySelector(`input[aria-label="${ko.history.searchPlaceholder}"]`)!;
    assert.ok(!grid.contains(search), '검색은 두 열 위에 걸친다');
    const row = [...doc.querySelectorAll('li')].find((li) => li.textContent!.includes('vLLM 프리픽스 캐싱 정리'))!;
    let el: Element | null = row.parentElement;
    while (el && !cls(el).includes('overflow-y-auto')) el = el.parentElement;
    assert.ok(el === frame, '결과는 틀과 함께 스크롤한다');
  } finally { await v.cleanup(); }
});

test('딥 리서치 탭(add-on)도 대화 기록과 같은 틀 · 같은 폭이다', async () => {
  identity('user');
  const v = await mount(<Providers pathname="/research"><ResearchPage /></Providers>, { 'GET /api/addons': () => ok({ addons: [] }) });
  try {
    assertFramed(v, 960, ko.research.pageTitle);
  } finally { await v.cleanup(); }
});

test('확장 — 틀(1040) 안 머리, 주소로 설치는 오른쪽 동작', async () => {
  identity('user');
  const v = await mount(<Providers pathname="/extensions"><ExtensionsWorkspace view="installed" /></Providers>, { 'GET /api/addons': () => ok({ addons: [] }) });
  try {
    const { header } = assertFramed(v, 1040, ko.extensionWorkspace.title);
    assert.ok(header.lastElementChild!.textContent!.includes(ko.extensions.installButton));
  } finally { await v.cleanup(); }
});

test('설정 — 틀(1000) 안 머리', async () => {
  identity('user');
  const v = await mount(<Providers pathname="/settings"><SettingsScreen /></Providers>, { 'GET /api/addons': () => ok({ addons: [] }) });
  try {
    assertFramed(v, 1000, ko.settings.pageTitle);
  } finally { await v.cleanup(); }
});

test('에이전트 작업 목록 · 상세 — 틀(1120) 안 머리, 상세는 경로가 머리 위 · 상태 줄은 설명 자리', async () => {
  identity('user');
  const list = await mount(<Providers pathname="/agent-tasks"><AgentTasksListScreen /></Providers>, { 'GET /api/agent-tasks': () => ok({ tasks: [] }) });
  try {
    assertFramed(list, 1120, ko.agentTasks.page.title);
  } finally { await list.cleanup(); }

  const task = { id: 'task-7', goal: '주간 보고서 정리\n지난주 회의록으로 보고서를 쓴다', status: 'paused', progress: 42, current_turn: 3, max_turns: 8, executor: 'sandbox', created_at: '2026-12-01T00:00:00Z', plan: [] };
  const detail = await mount(<Providers pathname="/agent-tasks/task-7"><AgentTaskDetailScreen taskId="task-7" /></Providers>, {
    'GET /api/agent-tasks/task-7': () => ok({ task, steps: [] }),
  });
  try {
    await detail.until(() => !!detail.window.document.querySelector('[data-testid="task-status-pill"]'), '상세');
    const { frame, header } = assertFramed(detail, 1120, '주간 보고서 정리');
    const crumb = detail.window.document.querySelector(`nav[aria-label="${ko.agentTasks.page.breadcrumb}"]`)!;
    assert.ok(frame.contains(crumb) && crumb.compareDocumentPosition(header) & 4, '경로는 틀 안, 머리 위');
    assert.ok(header.querySelector('[data-testid="task-status-pill"]'), '상태 줄은 머리의 설명 자리');
    assert.ok(header.lastElementChild!.querySelector(`button[aria-label="${ko.agentTasks.deleteTitle}"]`), '동작은 머리 오른쪽');
  } finally { await detail.cleanup(); }
});

/* ── 시안에 없는 나머지 쪽 화면 — 화면을 오갈 때 머리 모양이 같다 ───────────────── */

const empty: Routes = {
  'GET /api/addons': () => ok({ addons: [] }),
  'GET /api/artifacts/gallery': () => ok({ items: [] }),
  'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
  'GET /api/agent-tasks/approvals/recent': () => ok({ decisions: [] }),
  'GET /api/users/me/agents': () => ok({ agents: [] }),
  'GET /api/users/me/agents/pending': () => ok({ agents: [] }),
  'GET /api/api-keys': () => ok({ api_keys: [] }),
  'GET /api/knowledge/spaces': () => ok({ spaces: [] }),
  // add-on 이 끼우는 승인 섹션(스킬 · MCP 서버)의 빈 목록
  'GET /api/agents/skills/drafts': () => ok({ drafts: [] }),
  'GET /api/mcp/servers/drafts': () => ok([]),
  // 사용량 — 비용 추정이 실패하면 그 섹션만 그리지 않는다(화면 동작)
  'GET /api/usage/cost': () => fail(500, 'INTERNAL', 'x'),
};

// [화면, 경로, 요소, 안쪽 폭, 제목] — 표 · 격자 · 차트가 있는 화면은 wide(1120), 한 열 흐름(설치)은 default(960)
const REST: [string, string, ReactNode, number, string][] = [
  ['아티팩트', '/artifacts', <ArtifactsGalleryPage key="a" />, 1120, ko.artifacts.page.title],
  ['승인 대기', '/approvals', <ApprovalsPage key="b" />, 1120, ko.approvals.title],
  ['사용량', '/usage', <UsagePage key="c" />, 1120, ko.usage.title],
  ['개발자 문서', '/developer', <DeveloperPage key="d" />, 1120, ko.developer.pageTitle],
  ['API 접근', '/api-access', <ApiAccessPage key="e" />, 1120, ko.apiAccess.title],
  ['데스크톱 앱', '/desktop-app', <DesktopAppPage key="f" />, 1120, ko.desktopApp.title],
  ['커스텀 에이전트', '/custom-agents', <CustomAgentsPage key="g" />, 1120, ko.customAgents.pageTitle],
  ['설치', '/install', <InstallPage key="h" />, 960, ko.install.title],
  ['조직 확장 배포', '/organizations/o1/extensions', <OrganizationExtensionsScreen key="i" orgId="o1" />, 1120, ko.orgExtensionDeployments.title],
  ['지식(add-on)', '/knowledge', <SpaceListView key="j" />, 1120, ko.knowledge.sectionTitle],
];

for (const [name, pathname, ui, width, title] of REST) {
  test(`${name} — 쪽 틀(${width}) 하나 안에 흐름 안 머리 · 본문`, async () => {
    identity('user');
    const v = await mount(<Providers pathname={pathname}>{ui}</Providers>, empty);
    try {
      assertFramed(v, width, title);
    } finally { await v.cleanup(); }
  });
}

test('개발자 허브 탭(문서 · API 접근 · 데스크톱 앱)은 같은 폭이라 탭을 오가도 머리가 그 자리에 있다 — 탭 줄은 틀 안쪽 폭', async () => {
  identity('user');
  for (const [pathname, ui] of [['/developer', <DeveloperPage key="d" />], ['/api-access', <ApiAccessPage key="e" />], ['/desktop-app', <DesktopAppPage key="f" />]] as const) {
    const v = await mount(<Providers pathname={pathname}>{ui}</Providers>, empty);
    try {
      const { frame } = assertFramed(v, 1120, v.window.document.querySelector('h1')!.textContent!);
      const tabs = frame.querySelector(`a[href="/api-access"]`)!.closest('nav')!;
      assert.ok(!cls(tabs).includes('px-4') && cls(tabs).includes('mb-[18px]'), pathname);
    } finally { await v.cleanup(); }
  }
});

test('설치 — 카드는 머리와 같은 왼쪽 선, 고정 단추 줄의 --install-inset 은 틀의 아래 여백(24 · lg 28)과 같다', async () => {
  identity('user');
  const v = await mount(<Providers pathname="/install"><InstallPage /></Providers>, empty);
  try {
    const { frame } = assertFramed(v, 960, ko.install.title);
    const card = frame.querySelector('.rounded-xl')!;
    assert.ok(!cls(card).includes('mx-auto'), '카드를 가운데로 밀지 않는다(머리와 왼쪽 선이 같다)');
    assert.ok(cls(card).includes('max-w-2xl'), '카드 폭(설치 대화 상자와 같은 672)은 그대로');
    assert.ok(cls(frame).includes('pb-6') && cls(card).includes('[--install-inset:1.5rem]'), '아래 여백 24 = 1.5rem');
    assert.ok(cls(frame).includes('lg:pb-7') && cls(card).includes('lg:[--install-inset:1.75rem]'), 'lg 아래 여백 28 = 1.75rem');
  } finally { await v.cleanup(); }
});
