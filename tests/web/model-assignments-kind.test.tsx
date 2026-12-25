/**
 * 모델 배정 — 자리에 맞지 않는 갈래의 서버 모델은 고를 수 없다(2026-12-25).
 * 규칙의 기준은 서버(`slotKindMismatch`)이고, 갈래를 모르는 모델(외부 모델·옛 서버)은 거르지 않는다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { MODEL_SLOTS, slotKindMismatch } from '../../apps/api/src/config/model-slots';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';
import { ModelAssignmentsSection } from '../../apps/web/components/settings/model-assignments-section';
import { fitsSlot } from '../../apps/web/components/settings/slot-model-kind';
import { useAppStore } from '../../apps/web/lib/store';

useAppStore.setState({ authResolved: true }); // 로그인 확인이 끝난 뒤에 읽는다(lib/use-viewer-known)

const BASE = '/api/users/me/model-assignments';
const CHAT = 'local-llm:talk';
const EMBED = 'local-llm:vectors';
const MUSIC = 'local-llm:tunes';
const UNKNOWN = 'local-llm:old-server';
const EXTERNAL = 'acme:big';
const models = [
  { modelId: CHAT, name: 'talk', provider: 'local-llm', kind: 'chat' },
  { modelId: EMBED, name: 'vectors', provider: 'local-llm', kind: 'embedding' },
  { modelId: MUSIC, name: 'tunes', provider: 'local-llm', kind: 'capability' },
  { modelId: UNKNOWN, name: 'old-server', provider: 'local-llm' },
  { modelId: EXTERNAL, name: 'big', provider: 'acme' },
];
const slot = (id: string, kind: 'text' | 'modality') => ({ id, group: kind === 'text' ? 'quality' : 'multimodal', kind, roles: [], capabilities: [], paramKeys: [], available: true });
const slots = [slot('code', 'text'), slot('text.embed', 'modality'), slot('image.generate', 'modality'), slot('vision.describe', 'modality')];

type Screen = {
  options: (id: string) => string[];
  choose: (id: string, value: string) => Promise<void>;
  text: () => string;
};

async function withSection(
  o: { messages?: typeof ko; locale?: string; assigned?: { slot: string; fullId: string }; put?: () => Response },
  run: (s: Screen) => Promise<void>,
) {
  const messages = o.messages ?? ko;
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/settings' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname === '/api/models') return Response.json({ success: true, data: { defaultModel: '', models } });
    if (pathname === BASE) {
      const assignments = o.assigned ? [{ ...o.assigned, params: {}, updatedAt: '2026-12-25T00:00:00.000Z' }] : [];
      return Response.json({ success: true, data: { slots, assignments, effective: [] } });
    }
    if (pathname.startsWith(`${BASE}/`) && init?.method === 'PUT' && o.put) return o.put();
    return Response.json({ success: true, data: {} });
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.getElementById('root')!);
  const flush = async () => { for (let i = 0; i < 20; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  const titles = messages.modelAssignments.slots as Record<string, { title: string }>;
  const select = (id: string) => {
    const el = document.querySelector<HTMLSelectElement>(`select[aria-label="${titles[id.replace('.', '_')]?.title}"]`);
    assert.ok(el, `select 없음: ${id}`);
    return el;
  };
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider locale={o.locale ?? 'ko'} messages={messages} timeZone="Asia/Seoul"><ModelAssignmentsSection scope="user" /></NextIntlClientProvider>
        </QueryClientProvider>,
      );
    });
    await flush();
    await run({
      options: (id) => [...select(id).options].map((x) => x.value).filter(Boolean),
      choose: async (id, value) => {
        const el = select(id);
        await act(async () => { el.value = value; el.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
        await flush();
      },
      text: () => document.body.textContent ?? '',
    });
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    globalThis.fetch = originalFetch;
    dom.window.close();
  }
}

test('화면의 규칙은 모든 자리와 갈래에서 서버와 같다', () => {
  for (const s of MODEL_SLOTS) {
    for (const kind of ['chat', 'embedding', 'capability', undefined] as const) {
      assert.equal(fitsSlot(s, { kind, provider: 'local-llm' }), slotKindMismatch(s, 'm', kind) === null, `${s.id} · ${kind}`);
    }
    // 외부 모델은 갈래를 알 수 없어 서버도 대조하지 않는다
    assert.equal(fitsSlot(s, { provider: 'acme' }), true, `${s.id} · 외부`);
  }
});

test('자리마다 맞는 갈래만 고를 수 있고, 갈래를 모르는 모델은 임베딩 자리에서만 서버 모델을 뺀다', async () => {
  await withSection({}, async (s) => {
    const seen = Object.fromEntries(slots.map(({ id }) => [id, s.options(id).filter((v) => models.some((m) => m.modelId === v)).sort()]));
    assert.deepEqual(seen, {
      code: [CHAT, UNKNOWN, EXTERNAL].sort(),
      'text.embed': [EMBED, EXTERNAL].sort(),
      'image.generate': [MUSIC, UNKNOWN, EXTERNAL].sort(),
      'vision.describe': [CHAT, MUSIC, UNKNOWN, EXTERNAL].sort(),
    });
  });
});

test('이미 배정된 값은 갈래가 맞지 않아도 사라지지 않는다', async () => {
  await withSection({ assigned: { slot: 'code', fullId: EMBED } }, async (s) => {
    assert.ok(s.options('code').includes(EMBED));
    assert.ok(s.text().includes(ko.modelAssignments.notInList.trim()));
  });
});

test('서버가 갈래 때문에 거절하면 화면 언어로, 무엇을 고를 수 있는지까지 알린다', async () => {
  const korean = "'talk' 는 임베딩 모델이 아니라 이 슬롯에 배정할 수 없습니다";
  const put = () => Response.json({ success: false, error: { code: 'MODEL_KIND_MISMATCH', message: korean, details: { modelKind: 'chat', acceptedKinds: ['embedding'] } } }, { status: 400 });
  for (const [locale, messages, expected] of [['ko', ko, korean], ['en', en as unknown as typeof ko, 'only accepts models for embeddings']] as const) {
    await withSection({ locale, messages, put }, async (s) => {
      await s.choose('code', UNKNOWN);
      assert.ok(s.text().includes(expected), locale);
      assert.equal(s.text().includes(korean), locale === 'ko');
    });
  }
});

test('다른 거절은 서버의 글을 그대로 보인다', async () => {
  const put = () => Response.json({ success: false, error: { code: 'ASSIGNMENT_INVALID', message: '다른 까닭' } }, { status: 400 });
  await withSection({ put }, async (s) => {
    await s.choose('code', UNKNOWN);
    assert.ok(s.text().includes('다른 까닭'));
  });
});
