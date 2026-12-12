/**
 * 좁은 폭(390px 모바일)의 확장 목록 — 이름이 버전·배지·단추에 밀려 글자 몇 개만 남지 않는다.
 * 운영 v1.170.2 에서 플러그인 이름이 한 줄 말줄임에 묶여 "stitch-u…" 처럼 54~70px 만 보였다.
 * JSDOM 은 배치를 계산하지 않으므로, 폭마다 실제로 걸리는 클래스(접두 없음 + 그 폭의 반응형 접두)를 모아 구조를 본다:
 * 좁은 폭에서는 이름 줄이 줄바꿈되고 이름·설명은 두 줄까지, 넓은 폭(sm 이상)은 종전 한 줄 말줄임 그대로.
 * 둘러보기·만들기 탭도 같다 — 공유 갤러리는 설치 단추에 밀려 이름이 11px 까지 줄었다(설치 단추는 좁은 폭에서 아래 줄로).
 */
import { mount, ok, type Routes } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ExtensionsWorkspace } from '../../apps/web/components/extensions/extensions-workspace';
import { readExtensionLocation } from '../../apps/web/lib/extensions-workspace';
import { useAppStore } from '../../apps/web/lib/store';

/** 그 폭에서 걸리는 클래스 — 접두 없는 것 + 그 폭에 맞는 반응형 접두(나머지 상태 접두는 뺀다) */
const NARROW = ['max-sm', 'max-md', 'max-lg', 'max-xl'];
const WIDE = ['sm', 'md', 'lg', 'xl'];
function effective(el: Element, width: 'narrow' | 'wide'): Set<string> {
  const variants = width === 'narrow' ? NARROW : WIDE;
  const out = new Set<string>();
  for (const token of el.classList) {
    const parts = token.split(':');
    if (parts.length === 1) out.add(token);
    else if (parts.length === 2 && variants.includes(parts[0])) out.add(parts[1]);
  }
  return out;
}
/** 한 줄로 못 박는 클래스 — 이게 걸리면 넘치는 이름은 말줄임으로 잘린다 */
const ONE_LINE = ['truncate', 'whitespace-nowrap', 'line-clamp-1'];
const isOneLine = (classes: Set<string>) => ONE_LINE.some((c) => classes.has(c));

const LONG = 'enterprise-knowledge-base-connector-suite';
const plugin = (id: string, name: string, version: string) => ({
  id, name, version, description: `${name} — a description long enough to need more than one line on a phone.`,
  source_url: `https://github.com/example/${name}`, source_ref: 'abcdef0', visibility: 'private',
  permission_state: 'reviewed', permissions_requested: ['network:internet'], permissions_granted: ['network:internet'], manifest: {},
});
const routes: Routes = {
  'GET /api/addons': () => ok({ addons: [
    { id: 'extension-curation', enabled: true }, { id: 'mcp-runtime', enabled: true }, { id: 'skill-runtime', enabled: true },
  ] }),
  'GET /api/users/me/extensions': () => ok({ extensions: [plugin('e1', 'design-utilities', '1.0.0'), plugin('e2', LONG, '12.4.0')] }),
  'GET /api/mcp/servers': () => ok({ servers: [{
    id: 's1', name: 'google-drive-workspace-connector', transport_type: 'stdio', connectionStatus: 'connected', toolCount: 3,
    enabled: true, auto_spawn: true, visibility: 'user_private', user_id: '7',
  }] }),
  'GET /api/agents/skills': () => ok({ skills: [{ id: 'k1', name: 'postgres-query-tuning-checklist', description: 'd', category: 'data' }], total: 1, limit: 50, offset: 0 }),
  'GET /api/agents/skills/user-assigned': () => ok([]),
  'GET /api/users/me/extensions/gallery': () => ok({
    extensions: [{ ...plugin('g1', LONG, '12.4.0'), owned: true }],
    catalog: [
      { id: 'c1', url: 'https://github.com/example/plugins', name: 'example-official-plugins-marketplace', description: null, plugins: [{ name: 'alpha' }, { name: 'beta' }] },
      { id: 'c2', url: 'https://github.com/example/data', name: 'data-tools', description: null, plugins: [{ name: 'postgres-query-tuning-assistant', version: '3.2.1', hasMcp: true }] },
    ],
  }),
  'GET /api/mcp/catalog': () => ok({ templates: [{ id: 'drive', display_name: 'Google Drive Workspace Connector', description: 'd', transport_type: 'stdio' }] }),
  'GET /api/marketplace/publish/candidates': () => ok({
    skills: [{ id: 'k1', name: 'postgres-query-tuning-checklist-extended', category: 'data' }], agents: [],
    mcpServers: [{ id: 'm1', name: 'google-drive-workspace-connector', env_keys: ['TOKEN'], transport_type: 'stdio' }],
  }),
};

/** 글자가 꼭 그 이름인 가장 안쪽 요소 */
function named(doc: Document, text: string): Element {
  const el = [...doc.body.querySelectorAll('*')].find((e) => e.textContent === text && ![...e.children].some((c) => c.textContent === text));
  if (!el) throw new Error(`이름 없음: ${text}`);
  return el;
}
/** 좁은 폭에서 이름을 두 줄까지 보이고 넓은 폭은 한 줄 말줄임인가 — 넓은 폭의 말줄임은 이름 요소나 그것을 감싼 줄에 있다 */
function assertNameWraps(name: Element, label: string) {
  assert.ok(!isOneLine(effective(name, 'narrow')) && !isOneLine(effective(name.parentElement!, 'narrow')), `${label}: 좁은 폭에서 한 줄 말줄임에 묶지 않는다`);
  assert.ok(effective(name, 'narrow').has('line-clamp-2'), `${label}: 좁은 폭에서 두 줄까지`);
  assert.ok(effective(name, 'wide').has('truncate') || effective(name.parentElement!, 'wide').has('truncate'), `${label}: 넓은 폭은 한 줄 말줄임 그대로`);
}

// gcTime 0 — 기본값(5분)이면 그 타이머 때문에 테스트 프로세스가 끝나지 않는다
const queryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
function Providers({ path }: { path: string; children?: ReactNode }) {
  const [target, navigate] = useState(path);
  const [client] = useState(queryClient);
  const router = { push: navigate, replace: navigate, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const location = new URL(target, 'http://localhost');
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

test.beforeEach(() => {
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'name@example.com', name: 'n', role: 'user' }, isGuestMode: false } });
});

test('플러그인 줄 — 좁은 폭에서는 이름 줄이 줄바꿈되고 이름·설명은 두 줄까지, 넓은 폭은 한 줄 말줄임 그대로', async () => {
  const v = await mount(<Providers path="/extensions" />, routes);
  try {
    await v.until(() => v.window.document.querySelectorAll('[data-testid="ext-name"]').length === 2, '플러그인 두 줄');
    for (const name of v.window.document.querySelectorAll('[data-testid="ext-name"]')) {
      const label = name.textContent!;
      const line = name.parentElement!;
      const description = name.closest('li')!.querySelector('[data-testid="ext-description"]')!;
      // 버전·권한 배지는 이름과 같은 줄 안의 형제 — 좁은 폭에서 그 줄이 줄바꿈돼야 이름이 밀리지 않는다
      assert.ok(line.querySelector('[data-testid="ext-permission-badge"]'), `${label}: 배지가 이름 줄에 있다`);
      assert.ok(effective(line, 'narrow').has('flex-wrap'), `${label}: 좁은 폭에서 이름 줄이 줄바꿈된다`);
      assert.ok(!isOneLine(effective(name, 'narrow')), `${label}: 좁은 폭에서 이름을 한 줄 말줄임에 묶지 않는다`);
      assert.ok(effective(name, 'narrow').has('line-clamp-2'), `${label}: 아주 긴 이름은 두 줄까지`);
      assert.ok(!isOneLine(effective(description, 'narrow')) && effective(description, 'narrow').has('line-clamp-2'), `${label}: 설명도 두 줄까지(시안 모바일)`);
      // 데스크톱 모습은 바꾸지 않는다
      assert.ok(!effective(line, 'wide').has('flex-wrap'), `${label}: 넓은 폭의 이름 줄은 한 줄`);
      assert.ok(effective(name, 'wide').has('truncate'), `${label}: 넓은 폭의 이름은 한 줄 말줄임`);
      assert.ok(effective(description, 'wide').has('truncate'), `${label}: 넓은 폭의 설명은 한 줄 말줄임`);
    }
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('MCP 서버 표 — 이름 열은 최소 폭을 지키고 아이콘이 찌그러지지 않는다', async () => {
  const v = await mount(<Providers path="/extensions" />, routes);
  try {
    await v.until(() => !!v.window.document.querySelector('[data-testid="mcp-server-name"]'), 'MCP 서버 줄');
    const cell = v.window.document.querySelector('[data-testid="mcp-server-name"]')!;
    assert.match(cell.textContent!, /google-drive-workspace-connector/);
    // 표는 좁은 폭에서 가로로 넘치며 열을 최소 폭까지 줄인다 — 이름 열이 최소 폭을 갖지 않으면 하이픈마다 꺾인다
    assert.ok([...effective(cell, 'narrow')].some((c) => /^min-w-/.test(c)), '이름 열 최소 폭');
    assert.ok(!isOneLine(effective(cell, 'narrow')), '이름은 잘리지 않고 필요하면 줄바꿈');
    assert.ok(effective(cell.querySelector('svg')!, 'narrow').has('shrink-0'), '아이콘은 줄지 않는다');
  } finally { await v.cleanup(); }
});

test('둘러보기 — 공유 갤러리·카탈로그 줄은 좁은 폭에서 이름 두 줄, 설치·보기 단추는 아래 줄', async () => {
  const v = await mount(<Providers path="/extensions?view=discover" />, routes);
  try {
    const doc = v.window.document;
    await v.until(() => doc.body.textContent!.includes('postgres-query-tuning-assistant') && doc.body.textContent!.includes(LONG), '갤러리·카탈로그');
    // 공유 갤러리 — 아이콘 | 본문 격자로 바뀌고 설치 단추는 본문 열의 다음 줄
    const shared = named(doc, LONG);
    assertNameWraps(shared, '공유 갤러리');
    assert.ok(effective(shared.parentElement!, 'narrow').has('flex-wrap'), '공유 갤러리: 이름 줄(버전·내 공유)이 줄바꿈된다');
    const sharedRow = shared.closest('li')!;
    assert.ok(effective(sharedRow, 'narrow').has('grid') && !effective(sharedRow, 'wide').has('grid'), '공유 갤러리: 좁은 폭만 격자');
    const install = sharedRow.querySelector('button')!;
    assert.ok(effective(install, 'narrow').has('col-start-2'), '공유 갤러리: 설치 단추는 본문 열 아래 줄');
    // 카탈로그 묶음(출처) 줄 — 본문이 한 줄을 다 차지해 단추가 다음 줄로 간다
    for (const name of ['example-official-plugins-marketplace']) {
      const el = named(doc, name);
      assertNameWraps(el, name);
      const row = el.closest('li')!;
      const body = [...row.children].find((c) => c.contains(el))!;
      assert.ok(effective(row, 'narrow').has('flex-wrap') && effective(body, 'narrow').has('basis-full'), `${name}: 좁은 폭에서 단추가 아래 줄`);
      assert.ok(!effective(row, 'wide').has('flex-wrap') && !effective(body, 'wide').has('basis-full'), `${name}: 넓은 폭은 한 줄`);
    }
    // 출처 안쪽 항목은 시안 카드(X7) — 카드 폭이 좁아 어느 폭에서나 이름은 두 줄까지, 설치 단추는 카드 아래 배지 줄
    const item = named(doc, 'postgres-query-tuning-assistant');
    for (const width of ['narrow', 'wide'] as const) {
      assert.ok(effective(item, width).has('line-clamp-2') && !isOneLine(effective(item, width)), `카탈로그 카드(${width}): 이름 두 줄까지`);
    }
    const catalogCard = item.closest('li[data-catalog-card]')!;
    assert.ok(catalogCard.querySelector('button')!.closest('div.flex-wrap'), '카탈로그 카드: 설치 단추는 줄바꿈되는 배지 줄 안');
    // 카드 격자 — 넓은 폭 3열(시안 .x-ext-g), 좁은 폭 1열 · 아이콘 칸 40(.x-ext grid 40px 1fr)
    const grid = catalogCard.parentElement!;
    assert.ok(effective(grid, 'wide').has('grid-cols-3') && !effective(grid, 'narrow').has('grid-cols-3'), '카드 격자: 넓은 폭 3열');
    assert.ok(catalogCard.classList.contains('grid-cols-[40px_1fr]'), '카드: 아이콘 40 | 본문');
    // MCP 템플릿 카드 — 긴 이름 옆의 종류 배지가 눌려 글자가 꺾이지 않는다
    const card = named(doc, 'Google Drive Workspace Connector').closest('div.flex.items-start')!;
    const kind = [...card.children].at(-1)!;
    assert.ok(effective(kind, 'narrow').has('shrink-0'), 'MCP 템플릿: 종류 배지는 줄지 않는다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('만들기 — 게시 후보 목록은 좁은 폭에서 카드 안에 들고 이름은 두 줄까지', async () => {
  const v = await mount(<Providers path="/extensions?view=create&type=plugin" />, routes);
  try {
    const doc = v.window.document;
    await v.until(() => doc.body.textContent!.includes('google-drive-workspace-connector'), '게시 후보');
    for (const text of ['postgres-query-tuning-checklist-extended', 'google-drive-workspace-connector']) {
      const name = named(doc, text);
      assertNameWraps(name, text);
      // 이름·부가 정보만 한 덩어리로 줄바꿈 — 이름이 체크 상자 아래로 떨어지지 않는다
      const group = name.parentElement!;
      assert.ok(effective(group, 'narrow').has('flex-wrap') && group.parentElement!.querySelector(':scope > input[type="checkbox"]'), `${text}: 체크 상자 옆 덩어리 안에서만 줄바꿈`);
    }
    // 후보 목록 격자는 명시 열(minmax(0,1fr)) — 암묵 열이면 가장 긴 이름 폭만큼 커져 카드 밖으로 넘쳤다
    const grid = named(doc, 'postgres-query-tuning-checklist-extended').closest('div.grid')!;
    assert.ok(effective(grid, 'narrow').has('grid-cols-1'), '좁은 폭 후보 격자는 grid-cols-1');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
