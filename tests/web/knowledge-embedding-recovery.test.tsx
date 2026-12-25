/**
 * 임베딩 때문에 막힌 지식 화면 — 막은 단추를 눌러도 아무 일이 없고, 같은 까닭은 한 번만 적으며,
 * 고치고 돌아오면 옛 "막힘" 을 보이지 않는다. 상태를 읽지 못하면 막지 않고 서버의 판정에 맡긴다.
 */
import { fail, mount, ok, type Routes, type View } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import type { KnowledgeEmbeddingState } from '@openmake/shared-types';
import ko from '../../apps/web/messages/ko.json';
import { SpaceDetail } from '../../apps/web/addons/knowledge/pages/space-detail';
import { SpaceListView } from '../../apps/web/addons/knowledge/pages/space-list';
import { ModelAssignmentsSection } from '../../apps/web/components/settings/model-assignments-section';
import { ProviderKeysSection } from '../../apps/web/components/settings/provider-keys-section';
import { useAppStore } from '../../apps/web/lib/store';

const k = ko.knowledge;
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const INDEX = { id: 'i1', providerRef: 'local-llm:fixture-embed', modelId: 'fixture-embed', dimension: 4, distanceMetric: 'cosine' };
const EFFECTIVE = { providerRef: 'local-llm:other', modelId: 'other', source: 'user' as const };

const caps = (...blockedReasons: string[]) => ok({ ready: blockedReasons.length === 0, blockedReasons, supportedMimeTypes: ['text/plain'], maxFileBytes: 1000, embedding: null });
const space = (embedding: Partial<KnowledgeEmbeddingState>) => ok({ space: {
  id: 's1', name: '리서치', description: null, icon: null, scopeType: 'user', instructions: null, canEdit: true, documentCount: 1, conversationCount: 0,
  processingCount: 0, failedCount: 1, lastUsedAt: null, updatedAt: '2026-12-25T00:00:00.000Z',
  embedding: { index: null, status: 'unpinned', effective: null, mismatch: false, ...embedding },
  documents: [{ id: 'd1', name: 'a.txt', mimeType: 'text/plain', sizeBytes: 3, status: 'failed', failureCode: 'FAILED_EMBEDDING', progress: 0, pageCount: null, createdAt: '2026-12-25T00:00:00.000Z' }],
  conversations: [],
} });
const SLOT = { id: 'text.embed', group: 'multimodal', kind: 'modality', roles: [], capabilities: ['text.embed'], paramKeys: [], available: true };
const routes = (more: Routes): Routes => ({
  'GET /api/knowledge/spaces': () => ok({ spaces: [] }),
  'GET /api/knowledge/spaces/s1/memories': () => ok({ memories: [] }),
  'GET /api/users/me/model-assignments': () => ok({ slots: [SLOT], assignments: [], effective: [] }),
  'PUT /api/users/me/model-assignments/text.embed': () => ok({}),
  'GET /api/models': () => ok({ defaultModel: '', models: [{ name: 'e', modelId: 'local-llm:e', provider: 'local-llm', kind: 'embedding' }] }),
  'GET /api/external-keys': () => ok({ providers: [{ provider_id: 'hasa', display_name: 'Hasa', sdk_type: 'openai-compatible', default_base_url: null,
    user_key: { display_name: 'my key', key_prefix: 'sk-', base_url: null, last_validation_ok: true, last_used_at: null, created_at: '2026-12-25T00:00:00.000Z', enabled: true } }] }),
  'GET /api/external-keys/usage/summary': () => ok({ days: 30, totals_by_provider: [] }),
  'PATCH /api/external-keys/hasa': () => ok({ provider_id: 'hasa', enabled: false }),
  ...more,
});

// 캐시를 지우는 타이머(기본 5분)가 남으면 시험이 끝나지 않는다
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
async function using(node: ReactNode, more: Routes, run: (v: View) => Promise<void>, client = newClient()): Promise<void> {
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/knowledge">
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <QueryClientProvider client={client}>{node}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>, routes(more));
  try { await run(v); assert.deepEqual(v.intlErrors, []); } finally { await v.cleanup(); }
}
const detail = <SpaceDetail spaceId="s1" docId={null} chunkId={null} />;
const notices = (v: View) => [...v.window.document.querySelectorAll('[data-embedding-block]')];
const actions = (v: View) => notices(v).map((n) => n.getAttribute('data-embedding-block'));
const buttons = (v: View, text: string) => [...v.window.document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text);
const retry = (v: View) => v.window.document.querySelector(`button[aria-label="${k.doc.retry}"]`)!;
const free = (b: Element) => !(b as HTMLButtonElement).disabled && !b.hasAttribute('aria-disabled');
const assignEmbedding = (v: View) => act(async () => {
  const select = v.window.document.getElementById('slot-text.embed-model') as HTMLSelectElement;
  select.value = 'local-llm:e';
  select.dispatchEvent(new v.window.Event('change', { bubbles: true }));
});
const capsReads = (v: View) => v.calls.filter((c) => c.path.endsWith('/capabilities')).length;

test('막은 단추는 눌러도 아무 일도 하지 않는다', async () => {
  await using(<SpaceListView />, { 'GET /api/knowledge/capabilities': () => caps('EMBEDDING_UNASSIGNED') }, async (v) => {
    await v.until(() => notices(v).length === 1, '목록의 까닭');
    for (const b of buttons(v, k.newSpace)) await v.click(b);
    assert.ok(!v.window.document.querySelector('[role="dialog"]'), '만들기 창이 열리지 않는다');
  });
  await using(detail, {
    'GET /api/knowledge/spaces/s1': () => space({ effective: EFFECTIVE }), 'GET /api/knowledge/capabilities': () => caps('EMBEDDING_KEY_MISSING'),
  }, async (v) => {
    await v.until(() => notices(v).length === 1, '상세의 까닭');
    let picked = 0;
    v.window.document.querySelector<HTMLInputElement>('input[type="file"]')!.click = () => { picked++; };
    for (const b of [...buttons(v, k.upload.add), retry(v), v.button(k.embedding.reindex)]) await v.click(b);
    assert.equal(picked, 0, '파일 고르기가 열리지 않는다');
    assert.ok(!v.window.document.querySelector('[role="dialog"]'), '다시 색인 창이 열리지 않는다');
    assert.ok(v.calls.every((c) => c.method === 'GET'));
  });
});

test('상세 — 올리기와 다시 색인이 같은 까닭으로 막히면 알림 하나가 둘을 함께 말한다', async () => {
  await using(detail, {
    'GET /api/knowledge/spaces/s1': () => space({ effective: EFFECTIVE, status: 'key_missing' }), 'GET /api/knowledge/capabilities': () => caps('EMBEDDING_KEY_MISSING'),
  }, async (v) => {
    await v.until(() => notices(v).length > 0, '까닭');
    assert.deepEqual(actions(v), ['uploadReindex']);
    assert.ok(notices(v)[0].textContent!.includes(k.embedding.blocked.uploadReindex.replace('{reason}', k.blocked.EMBEDDING_KEY_MISSING)));
    for (const b of [...buttons(v, k.upload.add), retry(v), v.button(k.embedding.reindex)]) assert.equal(b.getAttribute('aria-describedby'), notices(v)[0].id);
  });
  // 까닭이 다르면 따로 적는다
  await using(detail, {
    'GET /api/knowledge/spaces/s1': () => space({ index: INDEX, effective: EFFECTIVE, status: 'key_missing' }), 'GET /api/knowledge/capabilities': () => caps('EMBEDDING_KEY_REJECTED'),
  }, async (v) => {
    await v.until(() => notices(v).length === 2, '까닭 둘');
    assert.deepEqual(actions(v), ['reindex', 'upload']);
    assert.equal(v.button(k.embedding.reindex).getAttribute('aria-describedby'), notices(v)[0].id);
  });
});

test('상세 — 상태를 읽지 못하면 막지 않고, 올리기가 거절되면 서버의 까닭과 고칠 곳을 보인다', async () => {
  await using(detail, {
    'GET /api/knowledge/spaces/s1': () => space({ effective: EFFECTIVE }), 'GET /api/knowledge/capabilities': () => fail(500, 'INTERNAL_ERROR', '실패'),
    'POST /api/knowledge/spaces/s1/documents': () => fail(412, 'EMBEDDING_UNASSIGNED', '임베딩 모델이 배정되어 있지 않습니다'),
  }, async (v) => {
    await v.until(() => v.text().includes('a.txt') && capsReads(v) === 1, '상세');
    await v.settle(20);
    assert.deepEqual(actions(v), []);
    for (const b of [...buttons(v, k.upload.add), retry(v), v.button(k.embedding.reindex)]) assert.ok(free(b));
    const input = v.window.document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['abc'], 'b.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new v.window.Event('change', { bubbles: true }));
    await v.until(() => v.text().includes(k.embedding.error.unassigned), '서버의 까닭');
    await v.until(() => capsReads(v) === 2, '다시 읽기');
    await v.until(() => buttons(v, k.upload.add).every(free), '다시 올릴 수 있다');
    assert.ok(!!v.window.document.querySelector('a[href="/settings?tab=model#slot-text.embed"]'));
  });
});

test('창으로 돌아오면 막혀 있을 때만 다시 읽어 푼다', async () => {
  let assigned = false;
  const back = (v: View) => act(async () => { v.window.document.dispatchEvent(new v.window.Event('visibilitychange', { bubbles: true })); });
  await using(detail, {
    'GET /api/knowledge/spaces/s1': () => space({}), 'GET /api/knowledge/capabilities': () => (assigned ? caps() : caps('EMBEDDING_UNASSIGNED')),
  }, async (v) => {
    await v.until(() => notices(v).length === 1, '까닭');
    assigned = true; // 다른 창에서 배정했다
    await back(v);
    await v.until(() => notices(v).length === 0 && buttons(v, k.upload.add).every(free), '풀림');
    const before = capsReads(v);
    await back(v);
    await v.settle(20);
    assert.equal(capsReads(v), before, '쓸 수 있을 때는 돌아올 때마다 묻지 않는다');
  });
});

test('로그인 확인이 끝난 뒤에 묻고, 사람이 바뀌면 앞사람의 막힘을 보이지 않는다', async () => {
  const signIn = (id: string) => act(async () => { useAppStore.getState().setAuth({ currentUser: { id, email: 'name@example.com', name: id, role: 'user' }, isGuestMode: false } as never); });
  let answer: () => Response | Promise<Response> = () => caps('EMBEDDING_UNASSIGNED');
  try {
    await using(<SpaceListView />, { 'GET /api/knowledge/capabilities': () => answer() }, async (v) => {
      await act(async () => { useAppStore.setState({ authResolved: false }); });
      const before = capsReads(v);
      await act(async () => { v.window.document.dispatchEvent(new v.window.Event('visibilitychange', { bubbles: true })); });
      await v.settle(20);
      assert.equal(capsReads(v), before, '누구인지 모르는 동안에는 묻지 않는다');
      await signIn('u1');
      await v.until(() => capsReads(v) === before + 1 && notices(v).length === 1, 'u1 의 막힘');
      answer = () => new Promise<Response>(() => {});
      await signIn('u2');
      await v.until(() => capsReads(v) === before + 2, 'u2 로 다시 묻기');
      assert.deepEqual(actions(v), []);
    });
  } finally { useAppStore.setState({ auth: { currentUser: null, isGuestMode: true } }); }
});

/** 고친 뒤 돌아간 화면 — 새 답이 오기 전에 옛 "막힘" 을 보이지 않는다 */
async function returnsClean(client: QueryClient): Promise<void> {
  const never = () => new Promise<Response>(() => {});
  await using(<><SpaceListView />{detail}</>, { 'GET /api/knowledge/spaces/s1': never, 'GET /api/knowledge/capabilities': never }, async (v) => {
    await v.settle(20);
    assert.equal(capsReads(v), 1);
    assert.deepEqual(actions(v), []);
  }, client);
}
const blockedVisit = async (client: QueryClient) => using(<><SpaceListView />{detail}</>, {
  'GET /api/knowledge/spaces/s1': () => space({ index: INDEX, status: 'key_missing' }), 'GET /api/knowledge/capabilities': () => caps('EMBEDDING_KEY_MISSING'),
}, (v) => v.until(() => notices(v).length === 2, '막힘'), client);

test('모델을 배정하고 돌아오면 고치기 전의 막힘이 잠깐도 보이지 않는다', async () => {
  const client = newClient();
  await blockedVisit(client);
  await using(<ModelAssignmentsSection scope="user" />, {}, async (v) => {
    await v.until(() => !!v.window.document.querySelector('option[value="local-llm:e"]'), '배정할 모델');
    await assignEmbedding(v);
    await v.until(() => v.calls.some((c) => c.method === 'PUT'), '저장');
    await v.settle(20);
  }, client);
  await returnsClean(client);
});

test('공급자 키를 바꾸고 돌아와도 같다', async () => {
  const client = newClient();
  await blockedVisit(client);
  await using(<ProviderKeysSection />, {}, async (v) => {
    await v.until(() => !!v.window.document.querySelector('[role="switch"]'), '키');
    await v.click(v.window.document.querySelector('[role="switch"]')!);
    await v.until(() => v.calls.some((c) => c.method === 'PATCH'), '저장');
    await v.settle(20);
  }, client);
  await returnsClean(client);
});

test('보고 있는 화면은 비우지 않고 다시 읽는다', async () => {
  let assigned = false;
  await using(<><SpaceListView /><ModelAssignmentsSection scope="user" /></>, {
    'GET /api/knowledge/capabilities': () => (assigned ? caps() : caps('EMBEDDING_UNASSIGNED')),
    'PUT /api/users/me/model-assignments/text.embed': () => { assigned = true; return ok({}); },
  }, async (v) => {
    await v.until(() => notices(v).length === 1 && !!v.window.document.querySelector('option[value="local-llm:e"]'), '막힘');
    await assignEmbedding(v);
    await v.until(() => notices(v).length === 0, '풀림');
  });
});
