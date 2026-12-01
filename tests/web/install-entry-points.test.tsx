/**
 * 설치를 시작하는 화면들 — 확장 탭(주소·카탈로그·공유·업데이트), 커넥터, 스킬 라이브러리, 커스텀 에이전트가
 * 모두 같은 설치 대화상자(내용 확인 → 설치)를 열고, 설치가 끝나면 자기 목록을 다시 읽는다.
 */
import { ADDRESS, PLAN_ID, appliedPlan, fail, mount, ok, readyPlan, skill, type Routes, type View } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import { ExtensionsSection } from '../../apps/web/addons/extension-curation/components/extensions-section';
import { ConnectorsSection } from '../../apps/web/addons/mcp-runtime/components/connectors-section';
import { McpCatalogPage } from '../../apps/web/addons/mcp-runtime/pages/mcp-catalog-page';
import { SkillLibraryPage } from '../../apps/web/addons/skill-runtime/pages/skill-library-page';
import CustomAgentsPage from '../../apps/web/app/(workspace)/custom-agents/page';
import { useAppStore } from '../../apps/web/lib/store';

const m = ko.install;
const PLANS = '/api/install/plans';
/** 지운 설치 API — 어떤 화면도 부르지 않는다 */
const REMOVED = /install-by-name|preview-by-name|import-from-git|\/catalog\/[^/]+\/(install|preview)|\/gallery\/[^/]+\/install|\/agents\/custom\//;

const ready = readyPlan({ components: [skill('review')] });
const INSTALL: Routes = {
  [`POST ${PLANS}`]: () => ok({ plan: ready }),
  [`POST ${PLANS}/${PLAN_ID}/apply`]: () => ok({ plan: appliedPlan([]) }),
};

// gcTime 0 — 기본값(5분)이면 그 타이머 때문에 테스트 프로세스가 끝나지 않는다
const queryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

function Providers({ children, path }: { children: ReactNode; path: string }) {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={path}>
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <QueryClientProvider client={queryClient()}>{children}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

/** 대화상자 안의 버튼 — 목록에도 같은 이름("설치")의 버튼이 있다 */
const inDialog = (v: View, label: string) => [...dialog(v)!.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
const dialog = (v: View) => v.window.document.querySelector<HTMLElement>('[role="dialog"]');
const bodies = (v: View, path = PLANS) => v.calls.filter((c) => c.method === 'POST' && c.path === path).map((c) => c.body);
const reads = (v: View, path: string) => v.calls.filter((c) => c.method === 'GET' && c.path.split('?')[0] === path).length;
/** 목록 한 줄 안의 버튼 */
const inRow = (v: View, row: string, label: string) => {
  const li = [...v.window.document.querySelectorAll('li')].find((el) => el.textContent?.includes(row))!;
  return [...li.querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!;
};
const installByAddress = async (v: View) => {
  assert.ok(dialog(v)!.querySelector('textarea'), '주소를 묻는다');
  await v.type(dialog(v)!.querySelector('textarea')!, ADDRESS);
  await v.click(inDialog(v, m.address.submit));
  await v.click(inDialog(v, m.apply.install));
  assert.ok(dialog(v)!.textContent!.includes(m.done.install.replace('{name}', 'acme-tools')));
};

test.beforeEach(() => {
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'a@test', name: 'a', role: 'user' }, isGuestMode: false } });
});

/* ── 확장 탭 ─────────────────────────────────────────── */

const EXT = '/api/users/me/extensions';
const ext = {
  id: 'e1', name: 'kit', version: '1.0.0', description: null, source_url: ADDRESS, source_ref: 'abcdef0', visibility: 'private',
  manifest: { warnings: ['ASSET_BINARY_SKIPPED: a.png — x', 'ASSET_BINARY_SKIPPED: b.png — x', '훅은 옮기지 않았습니다'] },
};
const extensionRoutes: Routes = {
  ...INSTALL,
  'GET /api/addons': () => ok({ addons: [{ id: 'extension-curation', enabled: true }] }),
  [`GET ${EXT}`]: () => ok({ extensions: [ext, { ...ext, id: 'e2', name: 'plain', version: '0.0.0' }] }),
  [`GET ${EXT}/e1`]: () => ok({ components: { skills: [{ id: 's', name: 'review', status: 'active' }], mcpServers: [], agents: [] } }),
  [`POST ${EXT}/e1/update-check`]: () => ok({ updateAvailable: true, latestVersion: '2.0.0' }),
  [`GET ${EXT}/gallery`]: () => ok({
    extensions: [
      { ...ext, id: 'shared/1', name: 'team-kit', owned: false },
      { ...ext, id: 'shared/2', name: 'remote-kit', version: '0.0.0', source_ref: 'f'.repeat(40), manifest: { sourceKind: 'remote' }, owned: false },
      { ...ext, id: 'shared/3', name: 'package-kit', version: '2.4.0', source_ref: '2.4.0', manifest: { sourceKind: 'package' }, owned: false },
    ],
    catalog: [
      { id: 'c1', url: ADDRESS, name: '마켓', description: null, plugins: [{ name: 'alpha' }, { name: 'beta' }, { name: 'empty', installable: false }] },
      { id: 'c2', url: ADDRESS, name: '하나', description: null, plugins: [{ name: 'solo' }] },
    ],
  }),
  [`POST ${EXT}/gallery/shared%2F1/plan`]: () => ok({ plan: ready }),
  'GET /api/marketplace/publish/candidates': () => ok({ skills: [], agents: [], mcpServers: [] }),
};
const extensionsTab = () => mount(<Providers path="/settings"><ExtensionsSection /></Providers>, extensionRoutes);

test('확장 탭: 주소로 설치하면 설치된 목록을 다시 읽는다', async () => {
  const v = await extensionsTab();
  try {
    await v.click(v.button(ko.extensions.installButton));
    const before = reads(v, EXT);
    await installByAddress(v);
    assert.deepEqual(bodies(v), [{ address: ADDRESS }]);
    assert.equal(reads(v, EXT), before + 1);
    await v.click(inDialog(v, m.close));
    assert.equal(dialog(v), null);
    assert.deepEqual(v.intlErrors, []);
    assert.ok(!v.calls.some((c) => REMOVED.test(c.path)));
  } finally { await v.cleanup(); }
});

test('확장 탭: 카탈로그는 원본 id 로, 플러그인이 여럿인 원본은 이름까지 보낸다', async () => {
  const v = await extensionsTab();
  try {
    assert.ok(!v.text().includes('empty'), '설치할 것이 없는 항목은 보이지 않는다');
    await v.click(inRow(v, 'beta', ko.extensions.gallery.install));
    assert.ok(dialog(v)!.textContent!.includes('acme-tools'), '주소를 묻지 않고 내용부터 보인다');
    await v.click(inDialog(v, m.cancel));
    await v.click(inRow(v, 'solo', ko.extensions.gallery.install));
    assert.deepEqual(bodies(v), [{ catalogId: 'c1', plugin: 'beta' }, { catalogId: 'c2' }]);
  } finally { await v.cleanup(); }
});

test('확장 탭: 공유된 확장은 공유 판정을 하는 갤러리 API 로 계획을 만든다', async () => {
  const v = await extensionsTab();
  try {
    await v.click(inRow(v, 'team-kit', ko.extensions.gallery.install));
    assert.deepEqual(bodies(v, `${EXT}/gallery/shared%2F1/plan`), [{}]);
    assert.deepEqual(bodies(v), [], '주소로 우회하지 않는다');
    assert.ok(dialog(v)!.textContent!.includes('acme-tools'));
  } finally { await v.cleanup(); }
});

test('확장 탭: 업데이트와 구성요소 고르기는 설치된 확장의 계획을 연다', async () => {
  const v = await extensionsTab();
  try {
    await v.click(inRow(v, 'kit', ko.extensions.update.checkAria));
    await v.click(inRow(v, 'kit', ko.extensions.update.apply));
    assert.deepEqual(bodies(v), [{ extensionId: 'e1' }]);
    await v.click(inDialog(v, m.apply.install));
    await v.click(inDialog(v, m.close));
    assert.equal(inRow(v, 'kit', ko.extensions.update.apply), undefined, '끝난 업데이트를 다시 권하지 않는다');

    const toggle = [...v.window.document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('kitv1.0.0'))!;
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    await v.click(toggle);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.ok(!v.text().includes('0.0.0'), '버전을 적지 않은 원본');
    assert.ok(v.text().includes(`${m.codes.ASSET_BINARY_SKIPPED} (2)`) && v.text().includes('훅은 옮기지 않았습니다'), '설치할 때의 안내');
    await v.click(inRow(v, 'kit', ko.extensions.manageComponents));
    assert.deepEqual(bodies(v), [{ extensionId: 'e1' }, { extensionId: 'e1' }]);
  } finally { await v.cleanup(); }
});

test('확장 탭: 사람이 알아볼 것이 없는 버전·리비전은 적지 않는다', async () => {
  const v = await extensionsTab();
  try {
    const row = (name: string) => [...v.window.document.querySelectorAll('li')].find((el) => el.textContent?.includes(name))!.textContent!;
    assert.ok(row('team-kit').includes('v1.0.0') && row('team-kit').includes('@abcdef0'));
    assert.ok(!/v0\.0\.0|@/.test(row('remote-kit').replace(ADDRESS, '')), row('remote-kit'));
    assert.ok(row('package-kit').includes('v2.4.0') && !row('package-kit').includes('@2.4.0'), row('package-kit'));
  } finally { await v.cleanup(); }
});

test('확장 탭: 공개할 수 없는 원본에는 공유 버튼이 없고, 바꾸지 못하면 알린다', async () => {
  const extensions = [
    { ...ext, id: 'git', name: 'git-kit' },
    { ...ext, id: 'cfg', name: 'pasted-kit', source_url: 'config:pasted-kit' },
    { ...ext, id: 'url', name: 'keyed-kit', source_url: 'https://mcp.example.com/mcp?key=1' },
    { ...ext, id: 'old', name: 'public-kit', source_url: 'config:public-kit', visibility: 'shared' },
    { ...ext, id: 'up', name: 'uploaded-kit', source_url: 'upload:uploaded-kit', manifest: { sourceKind: 'upload' } },
  ];
  const v = await mount(<Providers path="/settings"><ExtensionsSection /></Providers>, {
    ...extensionRoutes, [`GET ${EXT}`]: () => ok({ extensions }), [`PATCH ${EXT}/git/visibility`]: () => fail(400, 'BAD_REQUEST', 'x'),
  });
  try {
    const share = (name: string) => inRow(v, name, ko.extensions.share.toggleAria);
    assert.deepEqual(extensions.map((e) => share(e.name) !== undefined), [true, false, false, true, false]);
    assert.equal(inRow(v, 'uploaded-kit', ko.extensions.update.checkAria), undefined, '올린 파일은 다시 읽을 수 없다');
    assert.ok(inRow(v, 'git-kit', ko.extensions.update.checkAria));
    await v.click(share('git-kit'));
    assert.equal(v.window.document.querySelector('[role="alert"]')!.textContent, ko.extensions.share.failed);
  } finally { await v.cleanup(); }
});

/* ── 다른 화면 ───────────────────────────────────────── */

const SCREENS: { name: string; path: string; ui: ReactNode; button: string; list: string; routes: Routes }[] = [
  {
    name: '커넥터', path: '/settings', ui: <ConnectorsSection />, button: ko.mcpServers.addServer, list: '/api/mcp/servers',
    routes: { 'GET /api/mcp/servers': () => ok({ servers: [] }), [`GET ${EXT}`]: () => ok({ extensions: [] }) },
  },
  {
    name: '스킬 라이브러리', path: '/skill-library', ui: <SkillLibraryPage />, button: ko.skillLibrary.installButton, list: '/api/agents/skills',
    routes: { 'GET /api/agents/skills': () => ok({ skills: [], total: 0 }) },
  },
  {
    name: '커스텀 에이전트', path: '/custom-agents', ui: <CustomAgentsPage />, button: ko.customAgents.installButton, list: '/api/users/me/agents',
    routes: { 'GET /api/users/me/agents': () => ok({ agents: [] }), 'GET /api/models': () => ok({ models: [], defaultModel: 'm' }) },
  },
];

for (const s of SCREENS) {
  test(`${s.name}: 같은 설치 대화상자를 열고, 설치가 끝나면 목록을 다시 읽는다`, async () => {
    const v = await mount(<Providers path={s.path}>{s.ui}</Providers>, { ...INSTALL, ...s.routes });
    try {
      await v.click(v.button(s.button));
      const before = reads(v, s.list);
      assert.ok(before > 0, `${s.list} 를 읽는다`);
      await installByAddress(v);
      assert.deepEqual(bodies(v), [{ address: ADDRESS }]);
      assert.ok(reads(v, s.list) > before);
      assert.ok(!v.calls.some((c) => REMOVED.test(c.path)));
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  });
}

test('MCP 카탈로그: 이름과 실행 인자를 받아 설치 확인을 연다 — 접속 값은 확인 화면이 묻는다', async () => {
  const template = {
    id: 'mcp-docs', display_name: 'Docs', transport_type: 'stdio',
    args_schema: { required: ['region'], properties: { region: { title: '지역' } } }, env_schema: { required: ['KEY'], properties: { KEY: { title: '비밀 키', secret: true } } },
  };
  const v = await mount(<Providers path="/mcp-catalog"><McpCatalogPage /></Providers>, {
    ...INSTALL,
    'GET /api/mcp/catalog': () => ok({ templates: [template] }),
    'GET /api/mcp/servers': () => ok({ servers: [{ name: 'mcp-docs' }] }),
  });
  try {
    await v.click(v.button(ko.mcpCatalog.install));
    const [name, region] = [...v.window.document.querySelectorAll<HTMLInputElement>('label input')];
    assert.equal(name.value, 'mcp-docs-2', '쓰고 있는 이름을 피한다');
    assert.ok(!v.text().includes('비밀 키'));
    const submit = () => [...v.window.document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === ko.mcpCatalog.install).at(-1)!;
    assert.equal(submit().disabled, true, '필수 인자');
    await v.type(region, 'kr');
    await v.type(name, '-bad');
    assert.equal(submit().disabled, true, '서버 이름 규칙');
    await v.type(name, 'Team_Docs');
    await v.click(submit());
    assert.deepEqual(bodies(v), [{ template: { id: 'mcp-docs', name: 'Team_Docs', args: { region: 'kr' } } }]);
    const before = reads(v, '/api/mcp/servers');
    await v.click(inDialog(v, m.apply.install));
    assert.equal(reads(v, '/api/mcp/servers'), before + 1);
    assert.ok(v.text().includes(ko.mcpCatalog.installed));
    await v.click(inDialog(v, m.close));
    assert.equal(dialog(v), null);
    assert.deepEqual(v.intlErrors, []);
    assert.ok(!v.calls.some((c) => c.path.includes('from-catalog')));
  } finally { await v.cleanup(); }
});

test('스킬 라이브러리: 고른 파일의 내용으로 설치 확인을 연다', async () => {
  const v = await mount(<Providers path="/skill-library"><SkillLibraryPage /></Providers>, {
    ...INSTALL, 'GET /api/agents/skills': () => ok({ skills: [], total: 0 }),
  });
  try {
    const content = '---\nname: a\n---\n\n    본문  그대로\n';
    await v.click(v.byText('button', ko.skillLibrary.uploadButton)!);
    const input = v.window.document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [{ name: 'a.SKILL', text: async () => content }] });
    input.dispatchEvent(new v.window.Event('change', { bubbles: true }));
    await v.settle();
    await v.click(v.byText('button', ko.skillLibrary.upload.submit)!);
    assert.deepEqual(bodies(v), [{ file: { name: 'a.SKILL', content } }]);
    const before = reads(v, '/api/agents/skills');
    await v.click(inDialog(v, m.apply.install));
    assert.equal(reads(v, '/api/agents/skills'), before + 1);
    await v.click(inDialog(v, m.close));
    assert.equal(dialog(v), null);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
