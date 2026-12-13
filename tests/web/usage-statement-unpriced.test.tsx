/**
 * 사용량 화면의 월 명세서 — 단가 미등록 수량이 있는 라인만 "단가 미등록 N" 을 붙이고 표 아래에 뜻(무료 아님·소급 계산 없음)을 한 번 보인다.
 * 금액은 원장 그대로($0)라, 표시가 없으면 미등록과 명시적 0 을 가를 수 없었다(2026-12-13 운영 대조: HASA·Gemini 사용분 전부 미등록).
 */
import { fail, mount, ok, type Routes } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import { useAppStore } from '../../apps/web/lib/store';
import UsagePage from '../../apps/web/app/(workspace)/usage/page';

const u = ko.usage;

function Providers({ children }: { children?: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/usage">
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

const statement = (lines: Array<Record<string, unknown>>) => ({
  statement: { periodStart: '2026-12-01', periodEnd: '2027-01-01', totalUsdMicros: 0, materialized: false, lines },
});
const routes = (lines: Array<Record<string, unknown>>): Routes => ({
  'GET /api/usage/statements': () => ok(statement(lines)),
  // 가상 환산 섹션은 이 시험 대상이 아니다 — 실패 응답이면 그리지 않는다(page-frame 시험과 같다)
  'GET /api/usage/cost': () => fail(500, 'INTERNAL', 'x'),
});
const rowOf = (v: Awaited<ReturnType<typeof mount>>, rateKey: string) =>
  [...v.window.document.querySelectorAll('tr')].find((tr) => tr.textContent?.includes(rateKey))?.textContent ?? '';

test('미등록 수량이 있는 라인만 표시하고, 명시적 0·근거 미기록 라인은 금액만 — 뜻은 표 아래 한 번', async () => {
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'name@example.com', name: 'a', role: 'user' }, isGuestMode: false } as never });
  const v = await mount(<Providers><UsagePage /></Providers>, routes([
    { kind: 'llm.external', rateKey: 'hasa:qwen4-35b-a3b', unit: 'token_in', quantity: 98664, usdMicros: 0, unpricedQuantity: 98664 },
    { kind: 'llm.external', rateKey: 'free:model', unit: 'token_in', quantity: 50, usdMicros: 0, unpricedQuantity: 0 },
    { kind: 'llm.external', rateKey: 'old:model', unit: 'token_in', quantity: 5, usdMicros: 0, unpricedQuantity: null },
  ]));
  try {
    await v.until(() => v.text().includes('hasa:qwen4-35b-a3b'), '명세서 라인');
    const marker = u.statementUnpriced.replace('{qty}', (98664).toLocaleString('ko-KR'));
    assert.ok(rowOf(v, 'hasa:qwen4-35b-a3b').includes(marker), '미등록 라인 표시');
    const prefix = u.statementUnpriced.split('{qty}')[0].trim();
    assert.ok(!rowOf(v, 'free:model').includes(prefix), '명시적 0 라인은 표시 없음');
    assert.ok(!rowOf(v, 'old:model').includes(prefix), '근거 미기록 라인은 표시 없음');
    assert.equal(v.text().split(u.statementUnpricedHint).length - 1, 1, '뜻은 표 아래 한 번(라인 title 은 문서 글자가 아니다)');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('미등록 수량이 없으면 표시도 뜻도 없다', async () => {
  const v = await mount(<Providers><UsagePage /></Providers>, routes([
    { kind: 'llm.external', rateKey: 'priced:model', unit: 'token_in', quantity: 10, usdMicros: 900, unpricedQuantity: 0 },
  ]));
  try {
    await v.until(() => v.text().includes('priced:model'), '명세서 라인');
    assert.ok(!v.text().includes(u.statementUnpricedHint));
    // 머리말(statementSubtitle)에도 같은 낱말이 있어 표 행만 본다
    assert.ok(!rowOf(v, 'priced:model').includes(u.statementUnpriced.split('{qty}')[0].trim()));
    assert.equal(v.window.document.querySelectorAll(`span[title="${u.statementUnpricedHint}"]`).length, 0);
  } finally { await v.cleanup(); }
});
