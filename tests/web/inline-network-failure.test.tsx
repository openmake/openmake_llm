/**
 * 서버에 닿지 못한 요청의 화면 안 오류 — 인라인 문구·폼 오류에도 브라우저 원문("Failed to fetch"·"Load failed"·
 * Firefox 의 "NetworkError …") 대신 화면 언어의 안내(`toast.networkFailure`)가 보인다. 토스트는 ToastHost 가 바꾸고,
 * 화면 안 오류는 `useErrorText()`(lib/error-text) 를 거친다 — 판별 규칙은 토스트와 같은 `localizeNetworkFailureText` 하나.
 * 서버가 준 문구(HTTP 상태를 단 예외)와 요청 중단(AbortError)의 원문은 그대로다.
 */
import { fail, mount, ok, type Routes, type View } from './install-harness';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { buildSync } from 'esbuild';
import React, { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';
import { ApiError } from '../../apps/web/lib/api-client';
import { errorText } from '../../apps/web/lib/error-text';
import { localizeNetworkFailureText } from '../../apps/web/lib/network-failure-text';
import { localizeNetworkFailure } from '../../apps/web/lib/toast';
import AdminQuotaRequestsPage from '../../apps/web/app/(workspace)/admin/quota-requests/page';
import { CreateSpaceDialog } from '../../apps/web/addons/knowledge/components/create-dialog';

/** 브라우저마다 다른 fetch 실패 원문 */
const BROWSER_RAW = ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'] as const;
/** 요청 중단(AbortError)의 원문 — 네트워크 실패가 아니다 */
const ABORT_RAW = ['The user aborted a request.', 'signal is aborted without reason', 'Fetch is aborted'] as const;
const NET = '연결 안내';

/* ── 공용 함수 ─────────────────────────────────────────── */

test('세 브라우저의 원문 — 글 전체든 구분 기호 뒤의 끝이든 화면 언어의 안내로 바뀐다', () => {
  for (const raw of BROWSER_RAW) {
    assert.equal(errorText(new TypeError(raw), '대체', NET), NET, raw);
    assert.equal(errorText(new Error(`업로드 실패: ${raw}`), '대체', NET), `업로드 실패: ${NET}`, raw);
  }
});

test('서버가 준 문구는 그대로 — HTTP 상태를 단 예외는 원문과 같은 글이어도 바꾸지 않는다', () => {
  assert.equal(errorText(new ApiError(502, 'Failed to fetch', null), '대체', NET), 'Failed to fetch');
  assert.equal(errorText(new ApiError(400, '이름이 너무 깁니다', null), '대체', NET), '이름이 너무 깁니다');
  // knowledge withCode 처럼 상태를 옮겨 단 래퍼도 서버의 말이다
  assert.equal(errorText(Object.assign(new Error('Load failed'), { status: 503, code: 'X' }), '대체', NET), 'Load failed');
  // 원문으로 시작하거나 낱말에 붙은 문장은 브라우저 원문이 아니다
  for (const text of ['Failed to fetch remote manifest', 'Upstream preloadFailed to fetch']) {
    assert.equal(errorText(new Error(text), '대체', NET), text);
  }
});

test('요청 중단(AbortError)의 원문은 종전대로', () => {
  for (const raw of ABORT_RAW) {
    assert.equal(errorText(Object.assign(new Error(raw), { name: 'AbortError' }), '대체', NET), raw);
    assert.equal(errorText(new DOMException(raw, 'AbortError'), '대체', NET), raw);
  }
});

test('종전 꼴(`e instanceof Error ? e.message : fallback`)과 같다 — Error 가 아니면 대체 문구, 빈 메시지는 빈 글', () => {
  assert.equal(errorText('Failed to fetch', '대체', NET), '대체');
  assert.equal(errorText(null, '대체', NET), '대체');
  assert.equal(errorText(undefined, '', NET), '');
  assert.equal(errorText(new Error(''), '대체', NET), '');
  assert.equal(errorText(new Error('예상하지 못한 값'), '대체', NET), '예상하지 못한 값');
});

test('토스트와 화면 안 오류가 같은 판별 규칙을 쓴다', () => {
  for (const text of [...BROWSER_RAW, ...BROWSER_RAW.map((r) => `실패: ${r}`), 'Failed to fetch remote manifest', ...ABORT_RAW]) {
    const viaToast = localizeNetworkFailure({ message: text, detail: text }, NET);
    assert.deepEqual([viaToast.message, viaToast.detail], [localizeNetworkFailureText(text, NET), localizeNetworkFailureText(text, NET)], text);
  }
});

test('토스트 모듈은 React·next-intl·api-client 를 끌어오지 않는다 — 판별 규칙은 순수 모듈(lib/network-failure-text)에서', () => {
  // 시험 러너(run-tests.mjs)와 같은 번들러·tsconfig 로 lib/toast.ts 의 import 그래프를 따라간다
  const root = process.cwd(); // run-tests.mjs 가 저장소 루트를 cwd 로 준다
  const { metafile } = buildSync({
    entryPoints: [resolve(root, 'apps/web/lib/toast.ts')],
    bundle: true, write: false, metafile: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent',
    tsconfig: resolve(root, 'apps/web/tsconfig.json'), absWorkingDir: root,
  });
  const inputs = Object.keys(metafile.inputs);
  const packages = [...new Set(Object.values(metafile.inputs).flatMap((i) => i.imports.filter((m) => m.external).map((m) => m.path)))];
  assert.deepEqual(packages.filter((p) => /^(react|react-dom|next|next-intl)(\/|$)/.test(p) || p.includes('api-client')), [], packages.join(', '));
  assert.deepEqual(inputs.filter((p) => /lib\/(error-text|api-client)\.ts$/.test(p)), [], inputs.join(', '));
  assert.ok(inputs.includes('apps/web/lib/network-failure-text.ts'), inputs.join(', '));
});

/* ── 실제 화면 ─────────────────────────────────────────── */

function Providers({ children, path }: { children: ReactNode; path: string }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const location = new URL(path, 'http://localhost');
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={location.pathname}>
        <SearchParamsContext.Provider value={location.searchParams as never}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

const offline = (raw: string) => () => { throw new TypeError(raw); };
const LOCALES = { ko, en } as const;

/** 쿼터 초과 승인함(Base) — 목록을 읽지 못하면 화면 위 오류 문구 */
async function quotaPage(locale: keyof typeof LOCALES, routes: Routes) {
  return mount(<Providers path="/admin/quota-requests"><AdminQuotaRequestsPage /></Providers>, routes, { locale, messages: LOCALES[locale] });
}
const alerts = (v: View) => [...v.window.document.querySelectorAll<HTMLElement>('[role="alert"]')].map((el) => el.textContent ?? '');

test('쿼터 초과 승인함(Base) — 목록을 읽지 못하면 "Failed to fetch" 대신 화면 언어의 안내', async () => {
  for (const [locale, raw] of [['ko', 'Failed to fetch'], ['en', 'Load failed']] as const) {
    const v = await quotaPage(locale, { 'GET /api/admin/quota-overage': offline(raw) });
    try {
      await v.until(() => alerts(v).length > 0, '오류 문구');
      assert.deepEqual(alerts(v), [LOCALES[locale].toast.networkFailure], locale);
      assert.ok(!v.text().includes(raw), `${locale}: 원문이 남았다`);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('쿼터 초과 승인함(Base) — 서버가 준 문구는 그대로', async () => {
  const v = await quotaPage('ko', { 'GET /api/admin/quota-overage': () => fail(500, 'INTERNAL', '쿼터 저장소가 응답하지 않습니다') });
  try {
    await v.until(() => alerts(v).length > 0, '오류 문구');
    assert.deepEqual(alerts(v), ['쿼터 저장소가 응답하지 않습니다']);
  } finally { await v.cleanup(); }
});

/** 지식 공간 만들기(add-on knowledge) — 공용 오류 문구(EmbeddingErrorText)가 toCodedError 를 거친 원인을 그린다 */
async function createSpace(routes: Routes): Promise<View> {
  const v = await mount(<Providers path="/knowledge"><CreateSpaceDialog open onClose={() => {}} /></Providers>, {
    'GET /api/knowledge/capabilities': () => ok({ embedding: { status: 'ready', modelId: 'embed-model' }, maxFileBytes: 0 }),
    ...routes,
  });
  const input = v.window.document.querySelector<HTMLInputElement>(`input[placeholder="${ko.knowledge.create.namePlaceholder}"]`);
  assert.ok(input, '이름 칸');
  await v.type(input, '리서치 자료');
  await v.click(v.button(ko.knowledge.create.submit));
  return v;
}

test('지식 공간 만들기(add-on) — 서버에 닿지 못하면 브라우저 원문 대신 화면 언어의 안내', async () => {
  for (const raw of BROWSER_RAW) {
    const v = await createSpace({ 'POST /api/knowledge/spaces': offline(raw) });
    try {
      await v.until(() => v.text().includes(ko.toast.networkFailure), '오류 문구');
      assert.ok(!v.text().includes(raw), `원문이 남았다: ${raw}`);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('지식 공간 만들기(add-on) — 서버 문구와 코드별 안내는 그대로', async () => {
  const v = await createSpace({ 'POST /api/knowledge/spaces': () => fail(502, 'UPSTREAM_DOWN', '임베딩 서버가 응답하지 않습니다') });
  try {
    await v.until(() => v.text().includes('임베딩 서버가 응답하지 않습니다'), '서버 문구');
    assert.ok(!v.text().includes(ko.toast.networkFailure));
  } finally { await v.cleanup(); }
  const coded = await createSpace({ 'POST /api/knowledge/spaces': () => fail(412, 'EMBEDDING_KEY_MISSING', 'missing key') });
  try {
    await coded.until(() => coded.text().includes(ko.knowledge.embedding.openSettings), '코드별 안내');
    assert.ok(!coded.text().includes('missing key'));
    assert.ok(!coded.text().includes(ko.toast.networkFailure));
  } finally { await coded.cleanup(); }
});
