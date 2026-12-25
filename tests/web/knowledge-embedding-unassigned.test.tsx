/**
 * 임베딩이 배정되지 않은 사용자의 지식 화면 — 누른 뒤 412 를 만나기 전에 막힌 까닭과 고칠 곳을 보이고, 그 단추를 막는다.
 * 색인이 이미 정해진 프로젝트는 내 배정과 상관없이 자료를 넣을 수 있으므로 막지 않는다.
 */
import { fail, mount, ok, type Routes, type View } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import type { KnowledgeEmbeddingState } from '@openmake/shared-types';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';
import { CreateSpaceDialog } from '../../apps/web/addons/knowledge/components/create-dialog';
import { SpaceDetail } from '../../apps/web/addons/knowledge/pages/space-detail';
import { SpaceListView } from '../../apps/web/addons/knowledge/pages/space-list';
import { ModelAssignmentsSection } from '../../apps/web/components/settings/model-assignments-section';

const LOCALES = { ko, en, ja, zh, de };
const k = ko.knowledge;
const TO_EMBEDDING = '/settings?tab=model#slot-text.embed';
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };

const caps = (...blockedReasons: string[]) => ok({
  ready: blockedReasons.length === 0, blockedReasons, supportedMimeTypes: ['text/plain'], maxFileBytes: 1000,
  embedding: blockedReasons.includes('EMBEDDING_UNASSIGNED') ? null : { providerRef: 'local-llm:fixture-embed', modelId: 'fixture-embed', source: 'global', status: 'ready', dimension: 4 },
});
// 캐시를 지우는 타이머(기본 5분)가 남으면 시험이 끝나지 않는다
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });

async function open(node: ReactNode, routes: Routes, locale: keyof typeof LOCALES = 'ko', client = newClient(), hash = '', beforeRender?: (window: View['window']) => void): Promise<View> {
  return mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/knowledge">
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <QueryClientProvider client={client}>{node}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    routes, { locale, messages: LOCALES[locale], url: `http://localhost/${hash}`, beforeRender },
  );
}
const using = async (view: Promise<View>, run: (v: View) => Promise<void>) => {
  const v = await view;
  try {
    await run(v);
    assert.deepEqual(v.intlErrors, []);
  } finally {
    await v.cleanup();
  }
};
const notice = (v: View, action: string) => v.window.document.querySelector<HTMLElement>(`[data-embedding-block="${action}"]`);
const buttons = (v: View, text: string) => [...v.window.document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text);
/** 누를 수 없는가 — 까닭이 있어 막은 단추는 초점을 받도록 aria-disabled 로 막는다 */
const blocked = (b: Element) => (b as HTMLButtonElement).disabled || b.getAttribute('aria-disabled') === 'true';
/** 막은 단추는 초점을 받고(disabled 가 아니다) 까닭을 적은 알림을 가리킨다 */
const explained = (v: View, button: Element, action: string) => {
  const why = notice(v, action);
  return why?.getAttribute('role') === 'status' && blocked(button) && !(button as HTMLButtonElement).disabled && button.getAttribute('aria-describedby') === why.id;
};
const posts = (v: View) => v.calls.filter((c) => c.method === 'POST').map((c) => c.path);

test('목록 — 누르기 전에 까닭과 고칠 곳을 다섯 언어로 보이고 만들기 단추를 모두 막는다', async () => {
  for (const [locale, { knowledge }] of Object.entries(LOCALES)) {
    await using(open(<SpaceListView />, { 'GET /api/knowledge/spaces': () => ok({ spaces: [] }), 'GET /api/knowledge/capabilities': () => caps('EMBEDDING_UNASSIGNED') }, locale as keyof typeof LOCALES), async (v) => {
      await v.until(() => !!notice(v, 'create') && buttons(v, knowledge.newSpace).length === 2, locale);
      const why = notice(v, 'create')!;
      assert.ok(why.textContent!.includes(knowledge.blocked.EMBEDDING_UNASSIGNED), `${locale}: ${why.textContent}`);
      assert.doesNotMatch(why.textContent!, /— \p{Lu}/u, `${locale}: 줄표 뒤에 대문자로 시작하지 않는다`);
      const link = why.querySelector('a')!;
      assert.equal(link.textContent, knowledge.embedding.openAssignment);
      assert.equal(link.getAttribute('href'), TO_EMBEDDING);
      for (const b of buttons(v, knowledge.newSpace)) assert.ok(explained(v, b, 'create'), `${locale}: 단추`);
    });
  }
});

test('목록 — 배정이 있거나, 플랫폼 까닭뿐이거나, 상태를 읽지 못하면 막지 않는다', async () => {
  for (const answer of [() => caps(), () => caps('NO_SUPPORTED_MIME_TYPES'), () => fail(404, 'NOT_FOUND', '없음')]) {
    await using(open(<SpaceListView />, { 'GET /api/knowledge/spaces': () => ok({ spaces: [] }), 'GET /api/knowledge/capabilities': answer }), async (v) => {
      await v.until(() => buttons(v, k.newSpace).length === 2 && v.calls.some((c) => c.path.endsWith('/capabilities')), '목록');
      await v.settle(20);
      assert.ok(notice(v, 'create') === null);
      assert.ok(buttons(v, k.newSpace).every((b) => !blocked(b)));
    });
  }
});

test('막혀 있는 동안에는 캐시를 믿지 않는다 — 배정하고 돌아오면 바로 풀린다', async () => {
  const client = newClient();
  const list = { 'GET /api/knowledge/spaces': () => ok({ spaces: [] }) };
  await using(open(<SpaceListView />, { ...list, 'GET /api/knowledge/capabilities': () => caps('EMBEDDING_UNASSIGNED') }, 'ko', client), (v) => v.until(() => !!notice(v, 'create'), '막힘'));
  await using(open(<SpaceListView />, { ...list, 'GET /api/knowledge/capabilities': () => caps() }, 'ko', client), async (v) => {
    await v.until(() => notice(v, 'create') === null, '풀림');
    assert.ok(buttons(v, k.newSpace).every((b) => !blocked(b)));
  });
  // 쓸 수 있을 때는 화면을 옮길 때마다 묻지 않는다
  await using(open(<SpaceListView />, { ...list, 'GET /api/knowledge/capabilities': () => caps() }, 'ko', client), async (v) => {
    await v.settle(20);
    assert.ok(!v.calls.some((c) => c.path.endsWith('/capabilities')));
  });
});

test('만들기 창 — 막혔으면 이름을 채워도 단추와 Enter 가 요청을 보내지 않는다', async () => {
  await using(open(<CreateSpaceDialog open onClose={() => {}} />, { 'GET /api/knowledge/capabilities': () => caps('EMBEDDING_UNASSIGNED') }), async (v) => {
    await v.until(() => !!notice(v, 'create'), '까닭');
    const input = v.window.document.querySelector<HTMLInputElement>(`input[placeholder="${k.create.namePlaceholder}"]`)!;
    assert.ok(notice(v, 'create')!.compareDocumentPosition(input) & v.window.Node.DOCUMENT_POSITION_FOLLOWING, '까닭은 채울 칸보다 앞에 있다');
    await v.type(input, '리서치');
    assert.ok(explained(v, v.button(k.create.submit), 'create'));
    await v.press(input, 'Enter');
    assert.deepEqual(posts(v), []);
  });
  // 사이드바의 창은 화면을 옮겨도 남아 설정을 덮는다 — 링크로 떠나면 닫는다
  let closed = 0;
  await using(open(<CreateSpaceDialog open onClose={() => { closed++; }} />, { 'GET /api/knowledge/capabilities': () => caps('EMBEDDING_UNASSIGNED') }), async (v) => {
    await v.until(() => !!notice(v, 'create'), '까닭');
    const link = notice(v, 'create')!.querySelector('a')!;
    link.addEventListener('click', (e) => e.preventDefault()); // 이동 자체는 Next 라우터가 한다
    await v.click(link);
    assert.equal(closed, 1);
  });
});

test('만들기 창 — 연 뒤에 막히면 412 를 받고 까닭으로 바뀐다', async () => {
  let assigned = true;
  await using(open(<CreateSpaceDialog open onClose={() => {}} />, {
    'GET /api/knowledge/capabilities': () => (assigned ? caps() : caps('EMBEDDING_UNASSIGNED')),
    'POST /api/knowledge/spaces': () => { assigned = false; return fail(412, 'EMBEDDING_UNASSIGNED', '임베딩 모델이 배정되어 있지 않습니다'); },
  }), async (v) => {
    await v.until(() => v.text().includes('fixture-embed'), '색인할 모델');
    await v.type(v.window.document.querySelector<HTMLInputElement>(`input[placeholder="${k.create.namePlaceholder}"]`)!, '리서치');
    await v.click(v.button(k.create.submit));
    await v.until(() => !!notice(v, 'create'), '까닭');
    assert.ok(!v.text().includes(k.embedding.error.unassigned), '같은 까닭을 두 번 적지 않는다');
    assert.ok(explained(v, v.button(k.create.submit), 'create'));
  });
});

const INDEX = { id: 'i1', providerRef: 'local-llm:fixture-embed', modelId: 'fixture-embed', dimension: 4, distanceMetric: 'cosine' };
const EFFECTIVE = { providerRef: 'local-llm:other', modelId: 'other', source: 'user' as const };
const space = (embedding: Partial<KnowledgeEmbeddingState>, canEdit = true) => ok({ space: {
  id: 's1', name: '리서치', description: null, icon: null, scopeType: 'user', instructions: null, canEdit, documentCount: 1, conversationCount: 0,
  processingCount: 0, failedCount: 1, lastUsedAt: null, updatedAt: '2026-12-25T00:00:00.000Z',
  embedding: { index: null, status: 'unpinned', effective: null, mismatch: false, ...embedding },
  documents: [{ id: 'd1', name: 'a.txt', mimeType: 'text/plain', sizeBytes: 3, status: 'failed', failureCode: 'FAILED_EMBEDDING', progress: 0, pageCount: null, createdAt: '2026-12-25T00:00:00.000Z' }],
  conversations: [],
} });
const detail = (embedding: Partial<KnowledgeEmbeddingState>, capabilities: Response, more: Routes = {}, canEdit = true) =>
  open(<SpaceDetail spaceId="s1" docId={null} chunkId={null} />, {
    'GET /api/knowledge/spaces/s1': () => space(embedding, canEdit), 'GET /api/knowledge/capabilities': () => capabilities.clone(),
    'GET /api/knowledge/spaces/s1/memories': () => ok({ memories: [] }), ...more,
  });
const shown = (v: View) => v.until(() => v.text().includes('a.txt') && v.calls.some((c) => c.path.endsWith('/capabilities')), '상세');
const retry = (v: View) => v.window.document.querySelector(`button[aria-label="${k.doc.retry}"]`)!;

test('상세 — 색인이 없는 프로젝트는 내 배정이 없으면 올리기와 다시 시도를 막는다', async () => {
  await using(detail({}, caps('EMBEDDING_UNASSIGNED')), async (v) => {
    await shown(v);
    await v.until(() => !!notice(v, 'upload'), '까닭');
    assert.equal(notice(v, 'upload')!.querySelector('a')!.getAttribute('href'), TO_EMBEDDING);
    assert.equal(buttons(v, k.upload.add).length, 2);
    for (const b of [...buttons(v, k.upload.add), retry(v)]) assert.ok(explained(v, b, 'upload'));
  });
  // 고칠 수 없는 사람에게는 올리는 단추가 없으니 까닭도 적지 않는다
  await using(detail({}, caps('EMBEDDING_UNASSIGNED'), {}, false), async (v) => {
    await shown(v);
    await v.settle(20);
    assert.ok(notice(v, 'upload') === null);
  });
});

test('상세 — 색인이 정해진 프로젝트는 내 배정이 없어도 막지 않고, 그 색인의 키가 문제면 막는다', async () => {
  await using(detail({ index: INDEX, status: 'unassigned' }, caps('EMBEDDING_UNASSIGNED')), async (v) => {
    await shown(v);
    await v.settle(20);
    assert.ok(notice(v, 'upload') === null);
    for (const b of [...buttons(v, k.upload.add), retry(v)]) assert.ok(!blocked(b));
  });
  for (const [status, reason] of [['key_missing', 'EMBEDDING_KEY_MISSING'], ['key_rejected', 'EMBEDDING_KEY_REJECTED']] as const) {
    await using(detail({ index: INDEX, status }, caps()), async (v) => {
      await v.until(() => !!notice(v, 'upload'), status);
      assert.ok(notice(v, 'upload')!.textContent!.includes(k.blocked[reason]));
      assert.equal(notice(v, 'upload')!.querySelector('a')!.getAttribute('href'), '/settings?tab=model');
      for (const b of buttons(v, k.upload.add)) assert.ok(explained(v, b, 'upload'));
    });
  }
  // 키가 아닌 까닭은 설정에서 고칠 수 없다 — 링크 없이 까닭만 보인다
  await using(detail({ index: INDEX, status: 'provider_unavailable' }, caps()), async (v) => {
    await v.until(() => !!notice(v, 'upload'), 'provider_unavailable');
    assert.ok(notice(v, 'upload')!.textContent!.includes(k.blocked.EMBEDDING_PROVIDER_UNAVAILABLE) && !notice(v, 'upload')!.querySelector('a'));
    for (const b of buttons(v, k.upload.add)) assert.ok(explained(v, b, 'upload'));
  });
});

test('상세 — 화면을 연 뒤에 막히면 올리기가 거절된 다음 까닭을 보이고 단추를 막는다', async () => {
  let assigned = true;
  await using(open(<SpaceDetail spaceId="s1" docId={null} chunkId={null} />, {
    'GET /api/knowledge/spaces/s1': () => space({}), 'GET /api/knowledge/spaces/s1/memories': () => ok({ memories: [] }),
    'GET /api/knowledge/capabilities': () => (assigned ? caps() : caps('EMBEDDING_UNASSIGNED')),
    'POST /api/knowledge/spaces/s1/documents': () => { assigned = false; return fail(412, 'EMBEDDING_UNASSIGNED', '임베딩 모델이 배정되어 있지 않습니다'); },
  }), async (v) => {
    await shown(v);
    const input = v.window.document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new File(['abc'], 'b.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new v.window.Event('change', { bubbles: true }));
    await v.until(() => !!notice(v, 'upload'), '까닭');
    assert.deepEqual(posts(v), ['/api/knowledge/spaces/s1/documents']);
    await v.until(() => buttons(v, k.upload.add).length === 2 && buttons(v, k.upload.add).every((b) => explained(v, b, 'upload')), '막힘');
    assert.ok(!v.text().includes(k.embedding.error.unassigned), '같은 까닭을 두 번 적지 않는다');
  });
});

test('상세 — 다시 색인은 지금 설정으로 하므로 그 설정이 막혔을 때만 막는다', async () => {
  await using(detail({ index: INDEX, status: 'ready', effective: EFFECTIVE, mismatch: true }, caps('EMBEDDING_KEY_MISSING')), async (v) => {
    await v.until(() => !!notice(v, 'reindex'), '까닭');
    assert.ok(explained(v, v.button(k.embedding.reindex), 'reindex'));
    assert.ok(notice(v, 'upload') === null, '올리기는 지금 색인으로 한다');
  });
  await using(detail({ index: INDEX, status: 'ready', effective: EFFECTIVE, mismatch: true }, caps()), async (v) => {
    await shown(v);
    assert.ok(!blocked(v.button(k.embedding.reindex)));
  });
});

test('모델 배정 — 링크로 온 사람을 임베딩 자리로 옮기고, 미배정은 화면 언어로 적는다', async () => {
  const slots = ['code', 'text.embed'].map((id) => ({ id, group: 'multimodal', kind: 'modality', roles: [], capabilities: [id], paramKeys: [], available: true }));
  const effective = [{ slot: 'text.embed', fullId: null, source: 'none', error: '서버가 한국어로 준 문구', code: 'CAPABILITY_UNASSIGNED' }, { slot: 'code', fullId: null, source: 'none', error: '다른 까닭', code: 'CAPABILITY_KEY_MISSING' }];
  const routes: Routes = { 'GET /api/users/me/model-assignments': () => ok({ slots, assignments: [], effective }), 'GET /api/models': () => ok({ defaultModel: '', models: [] }) };
  for (const [hash, expected] of [['settings?tab=model#slot-text.embed', ['slot-text.embed']], ['settings?tab=model', []], ['settings?tab=model#external-keys', []]] as const) {
    const moved: string[] = [];
    const observed: { run: () => void; on: boolean }[] = [];
    const beforeRender = (window: View['window']) => {
      window.Element.prototype.scrollIntoView = function (this: Element) { moved.push(this.id); };
      Object.assign(window, { ResizeObserver: class { o; constructor(run: () => void) { this.o = { run, on: true }; observed.push(this.o); } observe() {} disconnect() { this.o.on = false; } } });
    };
    await using(open(<><div id="external-keys" /><ModelAssignmentsSection scope="user" /></>, routes, 'de', newClient(), hash, beforeRender), async (v) => {
      await v.until(() => v.text().includes('다른 까닭'), '배정');
      assert.deepEqual(moved, expected);
      assert.equal(v.window.document.activeElement?.id ?? '', expected.length ? 'slot-text.embed-model' : '', '초점은 모델을 고르는 칸으로');
      assert.equal(observed.length, expected.length);
      assert.ok(v.text().includes(de.modelAssignments.unassigned));
      assert.ok(!v.text().includes('서버가 한국어로 준 문구'));
      if (!observed.length) return;
      // 위쪽 카드가 늦게 읽혀 높이가 바뀌면 다시 맞추고, 사용자가 움직이면 그만둔다
      observed[0].run();
      assert.equal(moved.length, 2);
      v.window.dispatchEvent(new v.window.Event('wheel'));
      assert.equal(observed[0].on, false);
    });
  }
});

test('모델 배정 — 읽는 동안 다른 칸에 적기 시작했으면 초점을 빼앗지 않는다', async () => {
  const slot = { id: 'text.embed', group: 'multimodal', kind: 'modality', roles: [], capabilities: ['text.embed'], paramKeys: [], available: true };
  let answer = () => {};
  await using(open(<><input id="typing" /><ModelAssignmentsSection scope="user" /></>, {
    'GET /api/users/me/model-assignments': () => new Promise((done) => { answer = () => done(ok({ slots: [slot], assignments: [], effective: [] })); }),
    'GET /api/models': () => ok({ defaultModel: '', models: [] }),
  }, 'ko', newClient(), 'settings?tab=model#slot-text.embed'), async (v) => {
    v.window.document.getElementById('typing')!.focus();
    answer();
    await v.until(() => !!v.window.document.getElementById('slot-text.embed-model'), '배정');
    assert.equal(v.window.document.activeElement?.id, 'typing');
  });
});
