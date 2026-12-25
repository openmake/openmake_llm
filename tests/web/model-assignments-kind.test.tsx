/**
 * 모델 배정 — 자리에 맞지 않는 갈래의 서버 모델은 고를 수 없다(2026-12-25).
 * 규칙의 기준은 서버(`slotKindMismatch`)이고, 갈래를 모르는 모델(외부 모델·옛 서버)은 거르지 않는다.
 * 서버가 모르는 갈래라고 알린 모델(`unsupported_kind`)은 까닭과 함께 보이되 고를 수 없다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { LocalModelRole } from '../../apps/api/src/config/local-models';
import { MODEL_SLOTS, slotKindMismatch } from '../../apps/api/src/config/model-slots';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';
import { ModelAssignmentsSection } from '../../apps/web/components/settings/model-assignments-section';
import { fitsSlot, isUnassignable } from '../../apps/web/components/settings/slot-model-kind';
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
/** 서버가 `LLM_LOCAL_MODELS_JSON` 의 모르는 role 을 알리는 모양 — 갈래를 싣지 않고 까닭의 코드를 준다 */
const ODD = { modelId: 'local-llm:ranker', name: 'ranker', provider: 'local-llm', available: false, unavailableCode: 'unsupported_kind', unavailableReason: '배정할 수 없음' };
const OFF = { modelId: 'local-llm:parked', name: 'parked', provider: 'local-llm', kind: 'capability', available: false, unavailableCode: 'unreachable', unavailableReason: 'x' };
const slot = (id: string, kind: 'text' | 'modality') => ({ id, group: kind === 'text' ? 'quality' : 'multimodal', kind, roles: [], capabilities: [], paramKeys: [], available: true });
const slots = [slot('code', 'text'), slot('text.embed', 'modality'), slot('image.generate', 'modality'), slot('vision.describe', 'modality')];

type Screen = {
  options: (id: string) => string[];
  option: (id: string, value: string) => HTMLOptionElement | undefined;
  value: (id: string) => string;
  choose: (id: string, value: string) => Promise<void>;
  text: () => string;
};

async function withSection(
  o: { messages?: typeof ko; locale?: string; more?: object[]; only?: object[]; assigned?: { slot: string; fullId: string }; put?: (path: string, body: unknown) => Response },
  run: (s: Screen) => Promise<void>,
) {
  const messages = o.messages ?? ko;
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/settings' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname === '/api/models') return Response.json({ success: true, data: { defaultModel: '', models: o.only ?? [...models, ...(o.more ?? [])] } });
    if (pathname === BASE) {
      const assignments = o.assigned ? [{ ...o.assigned, params: {}, updatedAt: '2026-12-25T00:00:00.000Z' }] : [];
      return Response.json({ success: true, data: { slots, assignments, effective: [] } });
    }
    if (pathname.startsWith(`${BASE}/`) && init?.method === 'PUT' && o.put) return o.put(pathname.slice(BASE.length + 1), JSON.parse(String(init.body)));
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
      option: (id, value) => [...select(id).options].find((x) => x.value === value),
      value: (id) => select(id).value,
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

test('서버가 모르는 갈래는 어느 자리에서도 저장이 거절된다 — 그 까닭만 막고, 서버가 저장을 받는 다른 까닭은 막지 않는다', () => {
  for (const s of MODEL_SLOTS) assert.notEqual(slotKindMismatch(s, 'ranker', 'rerank' as LocalModelRole), null, s.id);
  assert.equal(isUnassignable(ODD), true);
  // 까닭의 코드가 없는 서버: 표시(roleAssignable)는 주면서 갈래만 비웠다. 이름만 보고 정한 표시라 참일 수도 있고, 다른 까닭이 붙거나 아무 까닭이 없을 수도 있다
  for (const roleAssignable of [true, false]) for (const rest of [{}, { available: false, unavailableCode: 'not_served' }]) assert.equal(isUnassignable({ provider: 'local-llm', roleAssignable, ...rest }), true);
  // 기능 모델은 대화형 자리에 맞지 않을 뿐이고, 외부 모델에는 갈래가 없다
  assert.equal(isUnassignable({ provider: 'local-llm', kind: 'capability', roleAssignable: false }), false);
  assert.equal(isUnassignable({ provider: 'acme', roleAssignable: false }), false);
  for (const unavailableCode of ['disabled', 'license', 'not_served', 'unreachable', 'later_code', undefined]) assert.equal(isUnassignable({ provider: 'local-llm', available: false, unavailableCode }), false, unavailableCode);
  // 쓸 수 있다고 한 모델과, 가용성을 주지 않는 옛 서버
  for (const available of [true, undefined]) assert.equal(isUnassignable({ provider: 'local-llm', available, unavailableCode: 'unsupported_kind' }), false, String(available));
});

test('모르는 갈래의 모델은 다섯 언어의 까닭과 함께 꺼진 항목으로 보인다', async () => {
  for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de }) as Array<[string, typeof ko]>) {
    await withSection({ locale, messages, more: [ODD, OFF] }, async (s) => {
      const reason = messages.modelUnavailable.unsupported_kind;
      for (const id of ['code', 'image.generate', 'vision.describe']) {
        const odd = s.option(id, ODD.modelId);
        assert.equal(odd?.disabled, true, `${locale} ${id}`);
        assert.equal(odd?.textContent, `ranker (${reason})`, locale);
        assert.equal(s.option(id, UNKNOWN)?.disabled, false, `${locale} ${id}`);
        if (id !== 'code') assert.equal(s.option(id, OFF.modelId)?.disabled, false, `${locale} ${id}`);
      }
      assert.ok(!s.options('text.embed').includes(ODD.modelId), locale);
    });
  }
});

test('서버의 roleAssignable 은 이름만 보고 정해져 모르는 갈래에도 참일 수 있다 — 대화형 자리에서도 고를 수 없다', async () => {
  const chat = { modelId: 'local-llm:chatty', name: 'chatty', provider: 'local-llm', kind: 'chat', chatCapable: true, roleAssignable: true };
  for (const roleAssignable of [true, false]) {
    await withSection({ only: [chat, { ...ODD, chatCapable: roleAssignable, roleAssignable }] }, async (s) => {
      const selectable = s.options('code').filter((id) => !s.option('code', id)!.disabled);
      assert.deepEqual(selectable, [chat.modelId], String(roleAssignable));
      assert.equal(s.options('code').includes(ODD.modelId), roleAssignable);
      assert.equal(s.option('image.generate', ODD.modelId)?.disabled, true);
    });
  }
});

test('까닭의 코드가 없는 서버에서도 막고, 서버가 준 다른 까닭 대신 배정할 수 없다고 알린다', async () => {
  const chat = { modelId: 'local-llm:chatty', name: 'chatty', provider: 'local-llm', kind: 'chat', chatCapable: true, roleAssignable: true };
  const plain = { modelId: ODD.modelId, name: 'ranker', provider: 'local-llm', chatCapable: true, roleAssignable: true };
  const drawing = { modelId: 'acme:image-1', name: 'image-1', provider: 'acme', chatCapable: false, roleAssignable: false };
  for (const rest of [{}, { available: false, unavailableCode: 'not_served', unavailableReason: 'x' }]) {
    await withSection({ only: [chat, { ...plain, ...rest }, drawing] }, async (s) => {
      for (const id of ['code', 'image.generate', 'vision.describe']) {
        assert.equal(s.option(id, ODD.modelId)?.disabled, true, id);
        assert.equal(s.option(id, ODD.modelId)?.textContent, `ranker (${ko.modelUnavailable.unsupported_kind})`, id);
      }
      assert.equal(s.option('image.generate', drawing.modelId)?.disabled, false, '기능 자리의 외부 이미지 모델');
    });
  }
});

test('배정할 수 없는 모델이 배정된 자리도 다른 모델로 바꿀 수 있다 — 저장은 새 모델로 가고, 거절되면 앞의 값이 남는다', async () => {
  const sent: unknown[] = [];
  const row = (fullId: string) => ({ slot: 'image.generate', fullId, params: {}, updatedAt: '2026-12-26T00:00:00.000Z' });
  await withSection({ more: [ODD], assigned: { slot: 'image.generate', fullId: ODD.modelId }, put: (path, body) => { sent.push([path, body]); return Response.json({ success: true, data: row(MUSIC) }); } }, async (s) => {
    await s.choose('image.generate', MUSIC);
    assert.equal(sent.length, 1);
    assert.deepEqual([(sent[0] as [string, { model: string }])[0], (sent[0] as [string, { model: string }])[1].model], ['image.generate', MUSIC]);
  });
  const refuse = () => Response.json({ success: false, error: { code: 'ASSIGNMENT_INVALID', message: '다른 까닭' } }, { status: 400 });
  await withSection({ more: [ODD], assigned: { slot: 'image.generate', fullId: ODD.modelId }, put: refuse }, async (s) => {
    await s.choose('image.generate', MUSIC);
    assert.ok(s.text().includes('다른 까닭'));
    assert.equal(s.value('image.generate'), ODD.modelId);
  });
});

test('이미 그 모델로 배정돼 있으면 값과 까닭이 그대로 보인다', async () => {
  await withSection({ more: [ODD], assigned: { slot: 'image.generate', fullId: ODD.modelId } }, async (s) => {
    assert.equal(s.value('image.generate'), ODD.modelId);
    assert.ok(s.option('image.generate', ODD.modelId)?.textContent?.includes(ko.modelUnavailable.unsupported_kind));
    assert.equal(s.options('image.generate').filter((v) => v === ODD.modelId).length, 1);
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
