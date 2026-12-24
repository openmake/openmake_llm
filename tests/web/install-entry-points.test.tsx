/** 기존 주소·공유·카탈로그·업데이트 설치 진입점의 계약을 통합 워크스페이스에서 검증한다. */
import { ADDRESS, PLAN_ID, PLAN_ID_2, appliedPlan, fail, mcp, mount, ok, readyPlan, skill, type Routes, type View } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import CustomAgentsPage from '../../apps/web/app/(workspace)/custom-agents/page';
import { ExtensionsWorkspace } from '../../apps/web/components/extensions/extensions-workspace';
import { readExtensionLocation } from '../../apps/web/lib/extensions-workspace';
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

function Providers({ children, path }: { children?: ReactNode; path: string }) {
  const [target, navigate] = useState(path);
  const [client] = useState(queryClient);
  const router = { push: navigate, replace: navigate, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const location = new URL(target, 'http://localhost');
  const workspace = readExtensionLocation(Object.fromEntries(location.searchParams));
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={location.pathname}>
        <SearchParamsContext.Provider value={location.searchParams as never}>
          <QueryClientProvider client={client}>{children ?? <ExtensionsWorkspace {...workspace} />}</QueryClientProvider>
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
/**
 * 목록 한 줄의 ⋯ 메뉴 항목 — 그 줄의 메뉴를 열어 찾는다. 누를 항목이면 메뉴를 열어 둔 채 돌려주고,
 * 있는지만 볼 때(peek)와 없을 때는 메뉴를 닫는다.
 */
const inRowMenu = async (v: View, row: string, label: string, { peek = false } = {}) => {
  const doc = v.window.document;
  const li = [...doc.querySelectorAll('li')].find((el) => el.textContent?.includes(row))!;
  const more = li.querySelector<HTMLButtonElement>(`button[aria-label="${ko.extensions.rowMenuAria.replace('{name}', row)}"]`)!;
  await v.click(more);
  const menu = doc.getElementById(more.getAttribute('aria-controls')!)!;
  // 항목 글 = 이름(+ 설명) — 이름으로 찾는다
  const item = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.trim().startsWith(label));
  if (!item || peek) {
    await v.press(doc.activeElement ?? more, 'Escape');
    if (more.getAttribute('aria-expanded') === 'true') await v.click(more);
  }
  return item;
};
/** 목록 한 줄의 글 */
const rowText = (v: View, row: string) => [...v.window.document.querySelectorAll('li')].find((el) => el.textContent?.includes(row))!.textContent!;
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
  'GET /api/addons': () => ok({ addons: [{ id: 'extension-curation', enabled: true }, { id: 'mcp-runtime', enabled: false }, { id: 'skill-runtime', enabled: false }] }),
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
    groupSources: true,
  }),
  [`POST ${EXT}/gallery/shared%2F1/plan`]: () => ok({ plan: ready }),
  'GET /api/marketplace/publish/candidates': () => ok({ skills: [], agents: [], mcpServers: [] }),
};
const extensionsTab = (view: 'installed' | 'discover' = 'installed') =>
  mount(<Providers path={view === 'discover' ? '/extensions?view=discover' : '/extensions?type=plugin'} />, extensionRoutes);

test('확장 워크스페이스: 주소로 설치하면 설치된 목록을 다시 읽는다', async () => {
  const v = await extensionsTab();
  try {
    await v.click(v.button(ko.extensions.installButton));
    const before = reads(v, EXT);
    await installByAddress(v);
    assert.deepEqual(bodies(v), [{ address: ADDRESS }]);
    assert.equal(reads(v, EXT), before + 1);
    await v.click(inDialog(v, m.close));
    assert.ok(dialog(v) === null);
    assert.deepEqual(v.intlErrors, []);
    assert.ok(!v.calls.some((c) => REMOVED.test(c.path)));
  } finally { await v.cleanup(); }
});

test('확장 워크스페이스: 카탈로그는 원본 id 로, 플러그인이 여럿인 원본은 묶음 카드를 열어 이름까지 보낸다', async () => {
  const v = await extensionsTab('discover');
  try {
    // 전체 원본 목록 — 플러그인이 하나뿐인 원본은 그대로, 여럿인 원본은 카드 한 줄(카드를 열기 전에는 플러그인이 보이지 않는다)
    assert.ok(!v.text().includes('beta'), '여럿인 원본의 플러그인은 카드 안에 있다');
    await v.click(inRow(v, 'solo', ko.extensions.gallery.install));
    assert.ok(dialog(v)!.textContent!.includes('acme-tools'), '주소를 묻지 않고 내용부터 보인다');
    await v.click(inDialog(v, m.cancel));
    await v.click(inRow(v, '마켓', ko.extensions.catalog.groupOpen));
    assert.ok(!v.text().includes('empty'), '설치할 것이 없는 항목은 보이지 않는다');
    await v.click(inRow(v, 'beta', ko.extensions.gallery.install));
    assert.deepEqual(bodies(v), [{ catalogId: 'c2' }, { catalogId: 'c1', plugin: 'beta' }]);
  } finally { await v.cleanup(); }
});

test('확장 워크스페이스: 공유된 확장은 공유 판정을 하는 갤러리 API 로 계획을 만든다', async () => {
  const v = await extensionsTab('discover');
  try {
    await v.click(inRow(v, 'team-kit', ko.extensions.gallery.install));
    assert.deepEqual(bodies(v, `${EXT}/gallery/shared%2F1/plan`), [{}]);
    assert.deepEqual(bodies(v), [], '주소로 우회하지 않는다');
    assert.ok(dialog(v)!.textContent!.includes('acme-tools'));
  } finally { await v.cleanup(); }
});

test('확장 워크스페이스: 업데이트와 구성요소 고르기는 설치된 확장의 계획을 연다', async () => {
  let applied = false;
  const v = await mount(<Providers path="/extensions?type=plugin" />, {
    ...extensionRoutes,
    // 적용하면 서버가 원본의 새 커밋을 적는다
    [`GET ${EXT}`]: () => ok({ extensions: [applied ? { ...ext, source_ref: '1234567' } : ext, { ...ext, id: 'e2', name: 'plain', version: '0.0.0' }] }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => { applied = true; return ok({ plan: appliedPlan([]) }); },
  });
  try {
    await v.click((await inRowMenu(v, 'kit', ko.extensions.update.checkAria))!);
    await v.click(inRow(v, 'kit', ko.extensions.update.apply));
    assert.deepEqual(bodies(v), [{ extensionId: 'e1' }]);
    await v.click(inDialog(v, m.apply.install));
    await v.click(inDialog(v, m.close));
    assert.ok(!inRow(v, 'kit', ko.extensions.update.apply), '끝난 업데이트를 다시 권하지 않는다');
    assert.ok(rowText(v, 'kit').includes(ko.extensions.update.updated));

    const toggle = [...v.window.document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('kitv1.0.0'))!;
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    await v.click(toggle);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.ok(!v.text().includes('0.0.0'), '버전을 적지 않은 원본');
    assert.ok(v.text().includes(`${m.codes.ASSET_BINARY_SKIPPED} (2)`) && v.text().includes('훅은 옮기지 않았습니다'), '설치할 때의 안내');
    await v.click(v.button(ko.extensions.manageComponents));
    assert.deepEqual(bodies(v), [{ extensionId: 'e1' }, { extensionId: 'e1' }]);
  } finally { await v.cleanup(); }
});

test('확장 워크스페이스: 모두 확인 → 모두 업데이트 — 볼 것이 없는 업데이트만 적용하고 나머지는 검토로 남긴다', async () => {
  const u = ko.extensions.update;
  const row = (id: string, name: string, over: Record<string, unknown> = {}) => ({ ...ext, id, name, manifest: { warnings: [] }, ...over });
  const list = [
    row('a1', 'alpha'), row('b2', 'bravo'), row('c3', 'charlie'), row('d4', 'delta'),
    row('u5', 'uploaded', { manifest: { sourceKind: 'upload', warnings: [] } }),
  ];
  const updated = list.map((e) => (e.id === 'a1' ? { ...e, version: '2.0.0' } : e));
  let listReads = 0;
  const updatePlan = (id: string, over: Record<string, unknown>) =>
    readyPlan({ id, mode: 'update', existing: { extensionId: 'x', version: '1.0.0', commit: 'abcdef0' }, ...over });
  const plans: Record<string, unknown> = {
    // 바뀐 스킬만 — 그대로 적용
    a1: { plan: updatePlan(PLAN_ID, { components: [skill('review', { change: 'changed' })] }) },
    // 새로 실행될 MCP 서버 — 적용하지 않고 검토
    b2: { plan: updatePlan(PLAN_ID_2, { components: [skill('review', { change: 'same' }), mcp('search')] }) },
    // 원본에서 고를 것이 있다 — 검토
    c3: { choices: { name: 'charlie', choices: [{ name: 'one' }, { name: 'two' }] } },
  };
  const v = await mount(<Providers path="/extensions?type=plugin" />, {
    ...extensionRoutes,
    [`GET ${EXT}`]: () => ok({ extensions: listReads++ === 0 ? list : updated }),
    [`POST ${EXT}/a1/update-check`]: () => ok({ updateAvailable: true, latestVersion: '2.0.0' }),
    [`POST ${EXT}/b2/update-check`]: () => ok({ updateAvailable: true, latestVersion: null }),
    [`POST ${EXT}/c3/update-check`]: () => ok({ updateAvailable: true, latestVersion: null }),
    [`POST ${EXT}/d4/update-check`]: () => ok({ updateAvailable: false, latestVersion: null }),
    [`POST ${PLANS}`]: (call) => ok(plans[String(call.body?.extensionId)]),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => ok({ plan: appliedPlan([]) }),
  });
  try {
    await v.click(v.button(u.checkAll));
    await v.until(() => v.text().includes(u.applyAll.replace('{count}', '3')), '업데이트가 있는 3개');
    const checked = v.calls.filter((c) => c.path.endsWith('/update-check')).map((c) => c.path.split('/')[5]).sort();
    assert.deepEqual(checked, ['a1', 'b2', 'c3', 'd4'], '올린 파일은 원본을 다시 읽을 수 없어 확인하지 않는다');
    const li = (name: string) => [...v.window.document.querySelectorAll('li')].find((el) => el.textContent?.includes(name))!.textContent!;
    assert.ok(li('delta').includes(u.latest));

    await v.click(v.button(u.applyAll.replace('{count}', '3')));
    await v.until(() => v.text().includes(u.summary.replace('{updated}', '1').replace('{review}', '2').replace('{failed}', '0')), '결과 요약');

    assert.deepEqual(bodies(v), [{ extensionId: 'a1' }, { extensionId: 'b2' }, { extensionId: 'c3' }], '하나씩 차례로 계획을 만든다');
    assert.deepEqual(bodies(v, `${PLANS}/${PLAN_ID}/apply`), [{ select: ['skill:review'], env: {} }], '볼 것이 없는 계획만 기본 선택 그대로 적용');
    assert.deepEqual(bodies(v, `${PLANS}/${PLAN_ID_2}/apply`), [], '새 MCP 서버가 있는 계획은 적용하지 않는다');
    assert.ok(v.calls.some((c) => c.method === 'DELETE' && c.path === `${PLANS}/${PLAN_ID_2}`), '적용하지 않은 계획은 버린다');

    assert.ok(li('alpha').includes(u.updated) && li('alpha').includes('v2.0.0'), '목록을 다시 읽어 새 판을 보인다');
    assert.ok(li('bravo').includes(u.review.replace('{reason}', u.reviewReason.servers)));
    assert.ok(li('charlie').includes(u.review.replace('{reason}', u.reviewReason.choices)));
    assert.equal(listReads, 2, '목록은 끝에 한 번만 다시 읽는다');
    assert.ok(inRow(v, 'alpha', u.apply) === undefined, '끝난 업데이트는 다시 권하지 않는다');

    // 검토로 남은 것은 그 줄의 업데이트 화면에서 마무리한다
    await v.click(inRow(v, 'bravo', u.apply));
    assert.ok(dialog(v), '업데이트 화면을 연다');
    assert.deepEqual(bodies(v).at(-1), { extensionId: 'b2' });
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('확장 워크스페이스: 한 줄을 업데이트 화면에서 적용해도 다른 줄의 확인 결과는 남는다', async () => {
  const u = ko.extensions.update;
  const row = (id: string, name: string) => ({ ...ext, id, name, manifest: { warnings: [] } });
  const list = [row('a1', 'alpha'), row('b2', 'bravo'), row('c3', 'charlie'), row('d4', 'delta')];
  let applied = false;
  const v = await mount(<Providers path="/extensions?type=plugin" />, {
    ...extensionRoutes,
    // 적용하면 서버가 alpha 에 원본의 새 커밋을 적는다 — 다른 줄은 그대로
    [`GET ${EXT}`]: () => ok({ extensions: list.map((e) => (applied && e.id === 'a1' ? { ...e, version: '2.0.0', source_ref: '1234567' } : e)) }),
    [`POST ${EXT}/a1/update-check`]: () => ok({ updateAvailable: true, latestVersion: '2.0.0' }),
    [`POST ${EXT}/b2/update-check`]: () => ok({ updateAvailable: true, latestVersion: '1.1.0' }),
    [`POST ${EXT}/c3/update-check`]: () => ok({ updateAvailable: true, latestVersion: null }),
    [`POST ${EXT}/d4/update-check`]: () => ok({ updateAvailable: false, latestVersion: null }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => { applied = true; return ok({ plan: appliedPlan([]) }); },
  });
  try {
    await v.click(v.button(u.checkAll));
    await v.until(() => v.text().includes(u.applyAll.replace('{count}', '3')), '업데이트가 있는 3개');
    const checks = () => v.calls.filter((c) => c.path.endsWith('/update-check')).length;
    assert.equal(checks(), 4);

    await v.click(inRow(v, 'alpha', u.apply));
    await v.click(inDialog(v, m.apply.install));
    await v.click(inDialog(v, m.close));
    await v.until(() => rowText(v, 'alpha').includes('v2.0.0'), '목록을 다시 읽어 새 판을 보인다');

    assert.ok(rowText(v, 'alpha').includes(u.updated), '적용한 줄은 업데이트함');
    assert.ok(!inRow(v, 'alpha', u.apply), '끝난 업데이트를 다시 권하지 않는다');
    assert.ok(rowText(v, 'bravo').includes(u.available.replace('{version}', '1.1.0')), '다른 줄의 결과는 남는다');
    assert.ok(inRow(v, 'bravo', u.apply) && inRow(v, 'charlie', u.apply), '남은 업데이트는 그 줄에서 바로 이어 간다');
    assert.ok(rowText(v, 'delta').includes(u.latest));
    assert.ok(v.text().includes(u.applyAll.replace('{count}', '2')), '모두 업데이트는 남은 2개');
    assert.equal(checks(), 4, '다시 확인하지 않는다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('확장 워크스페이스: 같은 판이어도 새로 들일 수 있게 된 구성요소가 있으면 그 수를 알리고 업데이트를 권한다', async () => {
  const u = ko.extensions.update;
  const row = (id: string, name: string) => ({ ...ext, id, name, manifest: { warnings: [] } });
  const v = await mount(<Providers path="/extensions?type=plugin" />, {
    ...extensionRoutes,
    [`GET ${EXT}`]: () => ok({ extensions: [row('a1', 'alpha'), row('b2', 'bravo')] }),
    [`POST ${EXT}/a1/update-check`]: () => ok({ updateAvailable: true, latestVersion: null, addedComponents: 2 }),
    [`POST ${EXT}/b2/update-check`]: () => ok({ updateAvailable: false, latestVersion: null, addedComponents: 0 }),
  });
  try {
    await v.click(v.button(u.checkAll));
    await v.until(() => rowText(v, 'alpha').includes(u.availableComponents.replace('{count}', '2')), '새 구성요소 수');
    assert.ok(!rowText(v, 'alpha').includes(u.availableNoVersion), '판이 같으면 "업데이트 가능" 대신 추가될 수를 보인다');
    assert.ok(inRow(v, 'alpha', u.apply), '그 줄에서 업데이트 화면을 연다');
    assert.ok(v.text().includes(u.applyAll.replace('{count}', '1')), '모두 업데이트에 든다');
    assert.ok(rowText(v, 'bravo').includes(u.latest));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('확장 워크스페이스: 사람이 알아볼 것이 없는 버전·리비전은 적지 않는다', async () => {
  const v = await extensionsTab('discover');
  try {
    const row = (name: string) => [...v.window.document.querySelectorAll('li')].find((el) => el.textContent?.includes(name))!.textContent!;
    assert.ok(row('team-kit').includes('v1.0.0') && row('team-kit').includes('@abcdef0'));
    assert.ok(!/v0\.0\.0|@/.test(row('remote-kit').replace(ADDRESS, '')), row('remote-kit'));
    assert.ok(row('package-kit').includes('v2.4.0') && !row('package-kit').includes('@2.4.0'), row('package-kit'));
  } finally { await v.cleanup(); }
});

test('확장 워크스페이스: 공개할 수 없는 원본에는 공유 버튼이 없고, 바꾸지 못하면 알린다', async () => {
  const extensions = [
    { ...ext, id: 'git', name: 'git-kit' },
    { ...ext, id: 'cfg', name: 'pasted-kit', source_url: 'config:pasted-kit' },
    { ...ext, id: 'url', name: 'keyed-kit', source_url: 'https://mcp.example.com/mcp?key=1' },
    { ...ext, id: 'old', name: 'public-kit', source_url: 'config:public-kit', visibility: 'shared' },
    { ...ext, id: 'up', name: 'uploaded-kit', source_url: 'upload:uploaded-kit', manifest: { sourceKind: 'upload' } },
  ];
  const v = await mount(<Providers path="/extensions?type=plugin" />, {
    ...extensionRoutes, [`GET ${EXT}`]: () => ok({ extensions }), [`PATCH ${EXT}/git/visibility`]: () => fail(400, 'BAD_REQUEST', 'x'),
  });
  try {
    const share = (name: string, peek = true) => inRowMenu(v, name, ko.extensions.share.toggleAria, { peek });
    const shared: boolean[] = [];
    for (const e of extensions) shared.push((await share(e.name)) !== undefined);
    assert.deepEqual(shared, [true, false, false, true, false]);
    assert.ok(await inRowMenu(v, 'uploaded-kit', ko.extensions.update.checkAria, { peek: true }) === undefined, '올린 파일은 다시 읽을 수 없다');
    assert.ok(await inRowMenu(v, 'git-kit', ko.extensions.update.checkAria, { peek: true }));
    await v.click((await share('git-kit', false))!);
    assert.equal(v.window.document.querySelector('[role="alert"]')!.textContent, ko.extensions.share.failed);
  } finally { await v.cleanup(); }
});

test('확장 워크스페이스: 줄마다 상태 배지는 하나, 동작은 ⋯ 메뉴 — 조직이 필수로 배포한 확장은 제거 항목이 막혀 있다', async () => {
  const locked = { ...ext, id: 'req', name: 'required-kit', org_deployment: { mode: 'required', removable: false } };
  const v = await mount(<Providers path="/extensions?type=plugin" />, {
    ...extensionRoutes,
    [`GET ${EXT}`]: () => ok({ extensions: [locked] }),
    [`POST ${EXT}/req/update-check`]: () => ok({ updateAvailable: true, latestVersion: '2.0.0' }),
  });
  try {
    const row = () => [...v.window.document.querySelectorAll('li')].find((el) => el.textContent?.includes('required-kit'))!;
    // 배지는 Instrument 색 계열(강조 1 + 상태 3)만 — 필수 배포는 주의 색
    assert.deepEqual([...row().querySelectorAll('[data-tone]')].map((b) => [b.textContent, b.getAttribute('data-tone')]), [[ko.extensions.deployment.required, 'warning']]);
    // 메뉴의 버튼만 보이고 확인·공유·제거 버튼은 줄에 없다
    assert.deepEqual([...row().querySelectorAll('button')].map((b) => b.getAttribute('aria-label')).filter(Boolean), [ko.extensions.rowMenuAria.replace('{name}', 'required-kit')]);
    const remove = (await inRowMenu(v, 'required-kit', ko.extensions.removeAria))!;
    assert.ok(remove.textContent?.includes(ko.extensions.deployment.removeLocked), '왜 지울 수 없는지 적는다');
    assert.ok(remove.getAttribute('aria-disabled') === 'true' || remove.hasAttribute('disabled'), '제거는 막혀 있다');
    await v.press(v.window.document.activeElement!, 'Escape');

    await v.click((await inRowMenu(v, 'required-kit', ko.extensions.update.checkAria))!);
    await v.until(() => row().textContent!.includes(ko.extensions.update.available.replace('{version}', '2.0.0')), '업데이트 확인 결과');
    const tones = [...row().querySelectorAll('[data-tone]')].map((b) => b.getAttribute('data-tone'));
    assert.deepEqual(tones, ['warning', 'accent'], '업데이트 상태 배지는 한 줄에 하나');
    assert.ok(inRow(v, 'required-kit', ko.extensions.update.apply), '업데이트는 그 줄에서 바로 연다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

/* ── 다른 화면 ───────────────────────────────────────── */

const SCREENS: { name: string; path: string; button: string; list: string; routes: Routes }[] = [
  {
    name: 'MCP', path: '/extensions?type=mcp', button: ko.extensions.installButton, list: '/api/mcp/servers',
    routes: { 'GET /api/mcp/servers': () => ok({ servers: [] }), [`GET ${EXT}`]: () => ok({ extensions: [] }) },
  },
  {
    name: '스킬', path: '/extensions?type=skill', button: ko.extensions.installButton, list: '/api/agents/skills',
    routes: { 'GET /api/agents/skills': () => ok({ skills: [], total: 0 }) },
  },
];

for (const s of SCREENS) {
  test(`${s.name}: 같은 설치 대화상자를 열고, 설치가 끝나면 목록을 다시 읽는다`, async () => {
    const v = await mount(<Providers path={s.path} />, { ...INSTALL, ...s.routes });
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

test('에이전트 주소 설치는 확장에서 검토하고 결과에서 커스텀 에이전트로 이동한다', async () => {
  const readyAgentPlan = readyPlan({ components: [{
    id: 'agent:reviewer', kind: 'agent', name: 'reviewer', description: '', selected: true, change: 'new', notes: [],
    path: 'agents/reviewer.md', storedName: 'reviewer', bytes: 20,
  }] });
  const applied = appliedPlan([]);
  applied.result.agents = [{ id: 'a1', name: 'reviewer', change: 'new' }];
  const v = await mount(<Providers path="/extensions" />, {
    ...extensionRoutes,
    [`POST ${PLANS}`]: () => ok({ plan: readyAgentPlan }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => ok({ plan: applied }),
  });
  try {
    await v.click(v.button(ko.extensions.installButton));
    await installByAddress(v);
    const resultLink = dialog(v)?.querySelector('a[href="/custom-agents?item=a1"]');
    assert.equal(resultLink?.textContent?.trim(), 'reviewer');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('커스텀 에이전트의 빈 목록에서는 만들기 버튼을 한 번만 보여 준다', async () => {
  const v = await mount(<Providers path="/custom-agents"><CustomAgentsPage /></Providers>, {
    'GET /api/users/me/agents': () => ok({ agents: [] }),
  });
  try {
    assert.ok(v.button(ko.customAgents.createNewAgent));
    assert.ok(v.byText('button', ko.customAgents.newAgent) === undefined);
    assert.ok(v.byText('button', ko.extensions.installButton) === undefined);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('확장 둘러보기: MCP 템플릿은 이름·인자로 계획을 만들고 공통 검토에서 비밀값을 입력한다', async () => {
  const servers = [{ id: 's1', name: 'docs', catalog_template_id: 'docs' }];
  const pending = readyPlan({ components: [
    mcp('Team_Docs', { inputs: [{ key: 'KEY', sensitive: true, required: true, satisfied: false }] }),
  ] });
  const v = await mount(<Providers path="/extensions?view=discover&source=templates" />, {
    'GET /api/addons': () => ok({ addons: [{ id: 'mcp-runtime', enabled: true }] }),
    'GET /api/mcp/servers': () => ok({ servers }),
    'GET /api/mcp/catalog': () => ok({ templates: [{
      id: 'docs', display_name: 'Docs', transport_type: 'stdio',
      args_schema: { required: ['limit'], properties: { limit: { type: 'number', title: 'Limit' } } },
    }] }),
    [`POST ${PLANS}`]: () => ok({ plan: pending }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => {
      servers.push({ id: 's2', name: 'Team_Docs', catalog_template_id: 'docs' });
      return ok({ plan: appliedPlan([]) });
    },
  });
  try {
    await v.click(v.button(ko.mcpCatalog.installAnother));
    const [name, limit] = [...dialog(v)!.querySelectorAll('input')];
    assert.equal(name.value, 'docs-2');
    assert.ok(inDialog(v, ko.mcpCatalog.install).disabled);
    assert.ok(dialog(v)!.querySelector('input[type="password"]') === null);
    await v.type(limit, '3');
    await v.type(name, '-bad');
    assert.ok(inDialog(v, ko.mcpCatalog.install).disabled);
    await v.type(name, 'Team_Docs');
    await v.click(inDialog(v, ko.mcpCatalog.install));
    assert.deepEqual(bodies(v), [{ template: { id: 'docs', name: 'Team_Docs', args: { limit: '3' } } }]);
    const key = dialog(v)!.querySelector<HTMLInputElement>('input[type="password"]')!;
    assert.ok(key, '공통 설치 검토가 필수 비밀값을 묻는다');
    await v.type(key, 'test-placeholder');
    await v.click(inDialog(v, m.apply.install));
    assert.deepEqual(bodies(v, `${PLANS}/${PLAN_ID}/apply`)[0]?.env, { 'mcp:Team_Docs': { KEY: 'test-placeholder' } });
    await v.click(inDialog(v, m.close));
    assert.ok(dialog(v) === null);
    assert.ok(v.button(ko.mcpCatalog.installAnother));
    assert.ok(!v.calls.some((call) => call.path.includes('from-catalog')));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('확장 만들기: 스킬 업로드가 파일을 공통 설치 검토로 넘긴다', async () => {
  const v = await mount(<Providers path="/extensions?view=create&type=skill" />, {
    ...INSTALL,
    'GET /api/addons': () => ok({ addons: [{ id: 'extension-curation', enabled: false }, { id: 'skill-runtime', enabled: true }] }),
    'GET /api/marketplace/publish/candidates': extensionRoutes['GET /api/marketplace/publish/candidates'],
  });
  try {
    const content = '---\nname: a\n---\n\n    본문  그대로\n';
    await v.click(v.button(ko.skillLibrary.uploadButton));
    const input = v.window.document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [{ name: 'a.SKILL', text: async () => content }] });
    input.dispatchEvent(new v.window.Event('change', { bubbles: true }));
    await v.settle();
    await v.click(v.button(ko.skillLibrary.upload.submit));
    assert.deepEqual(bodies(v), [{ file: { name: 'a.SKILL', content } }]);
    await v.click(inDialog(v, m.apply.install));
    await v.click(inDialog(v, m.close));
    assert.ok(dialog(v) === null);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('꺼진 확장의 선택된 뷰는 해당 API를 다시 부르지 않고 사용할 수 없다고 표시한다', async () => {
  const v = await mount(<Providers path="/extensions?type=skill" />, {
    'GET /api/addons': () => ok({ addons: [{ id: 'skill-runtime', enabled: false }] }),
  });
  try {
    await v.until(() => v.text().includes(ko.extensionWorkspace.unavailable), '꺼진 스킬 보기 안내');
    const before = reads(v, '/api/agents/skills');
    await v.settle();
    assert.equal(reads(v, '/api/agents/skills'), before);
    assert.ok(!v.text().includes(ko.skillLibrary.emptyTitle));
  } finally { await v.cleanup(); }
});

test('플러그인에서 연결되는 스킬 편집은 목록의 첫 페이지 밖에서도 열 수 있다', async () => {
  const first = { id: 'other', name: 'Other skill', description: 'An earlier result', createdBy: '7' };
  const target = { ...first, id: 'linked', name: 'Linked skill', content: '# Edit me' };
  const v = await mount(<Providers path="/extensions?type=skill&item=linked&action=edit" />, {
    'GET /api/addons': () => ok({ addons: [{ id: 'skill-runtime', enabled: true }] }),
    'GET /api/agents/skills?limit=200': () => ok({ skills: [first], total: 2 }),
    'GET /api/agents/skills?limit=200&offset=1': () => ok({ skills: [target], total: 2 }),
    'GET /api/agents/skills/user-assigned': () => ok([]),
  });
  try {
    await v.until(() => !!dialog(v), '스킬 편집');
    assert.equal(dialog(v)?.querySelector('input')?.value, 'Linked skill');
    assert.equal(v.calls.filter((call) => call.path.startsWith('/api/agents/skills?')).length, 2);
    assert.ok(!v.text().includes('Other skill'));
  } finally { await v.cleanup(); }
});
