/** 서버의 오류 글은 한국어뿐이다 — 코드를 알면 화면 언어로 옮기고, 한국어 화면이거나 모르는 코드면 서버의 글을 그대로 보인다. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError, responseError } from '@openmake/api-client';
import type { ModelAssignmentRefusalReason } from '@openmake/shared-types';

import { QUOTA_TYPES } from '../../apps/api/src/errors/quota-exceeded.error';
import { SWAGGER_API_ERROR_REASONS } from '../../apps/api/src/swagger/api-error-reasons';
import AdminAddonsPage from '../../apps/web/app/(workspace)/admin/addons/page';
import { GatewayModelsCard } from '../../apps/web/components/admin/gateway-models-card';
import { ModelMenuList } from '../../apps/web/components/chat/model-menu';
import { McpResourceCard } from '../../apps/web/components/chat/mcp-resource-card';
import { ModelPicker } from '../../apps/web/components/model-picker';
import { ModelAssignmentsSection } from '../../apps/web/components/settings/model-assignments-section';
import { ProviderKeysSection } from '../../apps/web/components/settings/provider-keys-section';
import { useErrorText } from '../../apps/web/lib/error-text';
import { useAppStore } from '../../apps/web/lib/store';

const WEB = join(process.cwd(), 'apps/web');
const LOCALES = ['ko', 'en', 'ja', 'zh', 'de'] as const;
type Locale = (typeof LOCALES)[number];
const messages = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(readFileSync(join(WEB, `messages/${l}.json`), 'utf8'))]));
const HANGUL = /[가-힣]/;

useAppStore.setState({ authResolved: true });

/** 화면을 그리고 글을 읽는다. 문구의 값이 빠지면 실패한다 */
async function show(locale: Locale, node: ReactNode, answers: Record<string, unknown> = {}, read = () => document.body.textContent ?? ''): Promise<string> {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => Response.json({ success: true, data: answers[new URL(String(input), 'http://localhost').pathname] ?? {} });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone="Asia/Seoul" onError={(e) => { throw e; }}>{node}</NextIntlClientProvider>
      </QueryClientProvider>,
    ));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    return read();
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    globalThis.fetch = originalFetch;
    dom.window.close();
  }
}

const refused = (code: string, message: string, details?: Record<string, unknown>, status = 400) =>
  new ApiError(status, message, { success: false, error: { code, message, details } });

function ErrorTexts({ errors }: { errors: unknown[] }) {
  const errorText = useErrorText();
  return errors.map((e, i) => <p key={i}>{errorText(e, '대체 글')}</p>);
}
const texts = async (locale: Locale, ...errors: unknown[]): Promise<string[]> =>
  JSON.parse(await show(locale, <ErrorTexts errors={errors} />, {}, () => JSON.stringify([...document.querySelectorAll('p')].map((p) => p.textContent))));

test('아는 코드는 화면 언어로 옮기고, 한국어 화면이거나 모르는 코드면 서버의 글을 보인다', async () => {
  const known = refused('FOLDER_NOT_FOUND', '폴더를 찾을 수 없습니다', undefined, 404);
  // 갈래만 말하는 코드를 옮기면 무엇이 잘못됐는지가 사라진다
  const general = refused('BAD_REQUEST', '이름은 50자까지 쓸 수 있습니다');
  const later = refused('SOMETHING_LATER', '나중에 생긴 까닭입니다');
  const plain = new ApiError(500, '서버 오류', null);
  // add-on 이 감싸며 코드만 옮겨 단 오류
  const wrapped = Object.assign(new Error('같은 문서가 있습니다'), { status: 409, code: 'DUPLICATE_DOCUMENT' });
  const errors = [known, general, later, plain, wrapped, new Error('화면이 던진 오류'), 'x'];

  assert.deepEqual(await texts('en', ...errors), [
    messages.en.serverErrors.codes.FOLDER_NOT_FOUND, general.message, later.message, '서버 오류', messages.en.serverErrors.codes.DUPLICATE_DOCUMENT, '화면이 던진 오류', '대체 글',
  ]);
  assert.deepEqual(await texts('ko', ...errors), [known.message, general.message, later.message, '서버 오류', wrapped.message, '화면이 던진 오류', '대체 글']);
  // 앞단 프록시의 오류 화면처럼 응답에 글이 없으면 웹이 지은 글이 나간다 — 어느 언어에서나 옮긴다
  for (const locale of LOCALES) {
    const [empty, legacy, absent] = await texts(locale, responseError(502, null), responseError(403, { message: '허용하지 않습니다' }), responseError(404, null));
    const said = messages[locale].serverErrors.codes.REQUEST_FAILED.split('{status}')[0];
    assert.ok(empty!.startsWith(`${said}502`) && absent!.startsWith(`${said}404`), `${empty} / ${absent}`);
    // 다시 해 보라는 말은 서버의 일(5xx)일 때만 한다
    assert.ok(empty!.length > absent!.length + 5, `${empty} / ${absent}`);
    assert.equal(legacy, '허용하지 않습니다');
  }
  // 옮길 수 없는 까닭이 함께 와도 코드의 글을 잃지 않는다
  assert.deepEqual(await texts('en', refused('FOLDER_NOT_FOUND', known.message, { reason: 'LATER_REASON' }, 404)), [messages.en.serverErrors.codes.FOLDER_NOT_FOUND]);
  // 한국어 화면이라도 외부 서비스의 영어 원문은 옮기고, 자리의 이름처럼 문구에 없는 값이 든 서버의 글은 조각이라도 그대로 보인다
  const slot = "배정할 수 없는 슬롯: 'x' (허용: chat, vision)";
  assert.deepEqual(await texts('ko', refused('AUTHENTICATION_ERROR', 'Unauthenticated', undefined, 401), refused('SLOT_NOT_ASSIGNABLE', slot)), [messages.ko.serverErrors.codes.AUTHENTICATION_ERROR, slot]);
  // 여러 한도가 함께 쓰는 코드는 옮기지 않는다 — 어느 한도인지가 서버의 글에만 있다
  const limits = [refused('RATE_LIMITED', '월간 스킬 생성 한도를 초과했습니다.', undefined, 429), refused('PAYLOAD_TOO_LARGE', '10MB 까지 올릴 수 있습니다', undefined, 413)];
  assert.deepEqual(await texts('en', ...limits), limits.map((e) => e.message));
});

test('모델을 배정하지 못한 까닭은 누가 고칠지에 따라 글이 다르다', async () => {
  const invalid = (reason: string, rest: Record<string, unknown> = {}, message = '배정할 수 없습니다') => refused('ASSIGNMENT_INVALID', message, { reason, ...rest });
  const [mine, servers, login, other, slow, failed, unnamed, unknown] = await texts('en',
    invalid('CAPABILITY_KEY_MISSING', { provider: 'openrouter', keyOwner: 'user' }),
    invalid('CAPABILITY_KEY_MISSING', { provider: 'openrouter', keyOwner: 'server' }),
    invalid('CAPABILITY_PROVIDER_NOT_GATEWAY', { provider: 'chatgpt', oauth: true }),
    invalid('CAPABILITY_PROVIDER_NOT_GATEWAY', { provider: 'openrouter' }),
    invalid('MODEL_TIMEOUT', { timeoutSeconds: 20 }),
    invalid('MODEL_CALL_FAILED', {}, 'model quota exceeded'),
    invalid('CAPABILITY_KEY_INACTIVE'),
    invalid('LATER_REASON', {}, '나중에 생긴 까닭입니다'),
  );
  assert.match(mine, /openrouter.*in Settings/);
  assert.match(servers, /openrouter.*administrator/);
  assert.match(login, /ChatGPT \(subscription sign-in\).*API key/);
  assert.doesNotMatch(other, /API key/);
  assert.match(slow, /within 20 seconds/);
  assert.match(failed, /model quota exceeded/);
  assert.match(unnamed, /this provider/);
  assert.equal(unknown, '나중에 생긴 까닭입니다');
});

test('갈래가 맞지 않으면 무엇을 받는 자리인지 알리고, 서버가 준 만큼만 적는다', async () => {
  const mismatch = (details?: Record<string, unknown>) => refused('MODEL_KIND_MISMATCH', '배정할 수 없습니다', details);
  // 옛 배정 길은 코드가 갈래만 말하고 까닭은 details.reason 에 있다
  const legacy = refused('BAD_REQUEST', '배정할 수 없습니다', { reason: 'MODEL_KIND_MISMATCH', modelKind: 'embedding', acceptedKinds: ['chat', 'capability'] });
  const [both, unnamed, none, later] = await texts('en', legacy, mismatch({ acceptedKinds: ['embedding'] }), mismatch(), mismatch({ modelKind: 'later', acceptedKinds: ['later'] }));
  assert.equal(both, 'The model you chose is for embeddings. This slot only accepts models for chat or specific features. Choose another one from the list.');
  assert.equal(unnamed, 'This slot only accepts models for embeddings. Choose another one from the list.');
  assert.equal(none, "This kind of model doesn't fit this slot. Choose another one from the list.");
  assert.equal(later, none);
});

test('걸린 시간을 모르면 0초라고 하지 않는다', async () => {
  const [known, unknown] = await texts('en', refused('MODEL_TIMEOUT', '원문', { timeoutSeconds: 20 }), refused('MODEL_TIMEOUT', '원문'));
  assert.ok(known!.startsWith("The model didn't respond within 20 seconds,") && unknown!.startsWith("The model didn't respond in time,"), `${known} / ${unknown}`);
});

test('다섯 언어의 문구는 어떤 값이 와도 그려지고, 다른 언어에 한국어가 섞이지 않는다', async () => {
  const reasons: Record<ModelAssignmentRefusalReason, true> = {
    CAPABILITY_UNASSIGNED: true, CAPABILITY_DISABLED: true, CAPABILITY_PROVIDER_UNKNOWN: true, CAPABILITY_PROVIDER_NOT_GATEWAY: true, CAPABILITY_KEY_MISSING: true,
    CAPABILITY_KEY_INACTIVE: true, CAPABILITY_KEY_BUDGET: true, CAPABILITY_LOOKUP_FAILED: true, CAPABILITY_UNSUPPORTED: true, CAPABILITY_CUSTOM_ENDPOINT: true,
    MODEL_ID_INVALID: true, MODEL_NOT_SERVED: true, MODEL_TIMEOUT: true, MODEL_CALL_FAILED: true, TOOLS_UNSUPPORTED: true, MODEL_KIND_MISMATCH: true,
  };
  const codes = Object.keys(messages.ko.serverErrors.codes);
  // 로그인·입력 형식·429 등의 까닭 — 서버가 계약 문서에 적는 목록(타입과 같은지는 서버의 시험이 본다)
  for (const reason of [...Object.keys(reasons), ...Object.keys(SWAGGER_API_ERROR_REASONS)]) assert.ok(codes.includes(reason), reason);
  const details = [{}, { provider: 'chatgpt', keyOwner: 'server', oauth: true, timeoutSeconds: 20, acceptedKinds: ['chat', 'capability'] }, { provider: 'openrouter', keyOwner: 'user', modelKind: 'capability', acceptedKinds: ['embedding'] }, ...QUOTA_TYPES.map((quotaType) => ({ quotaType, retryAfter: 90 })),
    { limit: 1, minAge: 14, minLength: 8, rules: ['length', 'uppercase', 'lowercase', 'digit', 'special'], retryAfter: 200_000 },
    { limit: 50, fields: [{ field: 'items.0.name', issue: 'too_small', minimum: 1 }, { field: 'maxTurns', issue: 'too_big', maximum: 50 }, { field: 'kind', issue: 'invalid_value' }] },
    { fields: 'not a list', rules: 'length', retryAfter: 'soon', limit: null, minAge: '14' },
    // 다른 까닭이 같은 이름으로 다른 모양의 값을 실어도 던지지 않는다
    { provider: { id: 'x' }, keyOwner: 1, acceptedKinds: 'chat', modelKind: ['chat'], timeoutSeconds: '20' }];
  for (const locale of LOCALES) {
    const shown = await texts(locale, ...codes.flatMap((code) => details.map((d) => refused(code, 'raw', d))));
    for (const [i, text] of shown.entries()) {
      const at = `${locale} ${codes[Math.floor(i / details.length)]}: ${text}`;
      assert.ok(text && text !== 'raw' && !text.includes('{'), at);
      assert.equal(HANGUL.test(text), locale === 'ko', at);
    }
  }
});

test('어느 화면에서든 틀린 값과 다 쓴 한도를 알린다', async () => {
  const fields = ['name', 'title', 'goal', 'tags', 'model', 'content'].map((field, i) => ({ field, issue: i === 0 ? 'too_small' : 'invalid_type', ...(i === 0 ? { minimum: 3 } : {}) }));
  assert.deepEqual(await texts('en',
    refused('BAD_REQUEST', '원문', { reason: 'INVALID_FIELDS', fields }),
    refused('BAD_REQUEST', '원문', { reason: 'INVALID_FIELDS', fields: [{ field: 'title', issue: 'too_big', maximum: 200 }, { field: 'goal', issue: 'too_big' }] }),
    refused('BAD_REQUEST', '원문', { reason: 'INVALID_FIELDS', fields: [{ field: '', issue: 'custom' }] }),
    refused('BAD_REQUEST', '원문', { reason: 'INVALID_FIELDS', fields: [{ field: 'items.0.name', issue: 'invalid_type' }, { field: 'maxTurns', issue: 'too_big', maximum: 50 }] }),
    refused('BAD_REQUEST', '원문', { reason: 'INVALID_FIELDS', fields: [{ field: '', issue: 'custom' }, { field: 'name', issue: 'custom' }] }),
    refused('RATE_LIMITED', 'API quota exceeded (org_monthly): 5/5 tokens used', { reason: 'QUOTA_EXCEEDED', quotaType: 'org_monthly', retryAfter: 86_400 * 3 }, 429),
    refused('RATE_LIMITED', '일일 채팅 제한을 초과했습니다', { reason: 'DAILY_CHAT_LIMIT', limit: 100, retryAfter: 5 * 3600 }, 429),
  ), [
    'Check these values: name (at least 3), title, goal, tags, model, and other values.',
    'Check these values: title (at most 200) and goal.',
    "Some of the values you entered aren't valid.",
    // 서버만 아는 이름은 적지 않는다
    "Some of the values you entered aren't valid.",
    'Check these values: name and other values.',
    "You've used up your organization's token budget for this month. (You can try again in about 3 days.)",
    "You've used all 100 of your chats for today. (You can try again in about 5 hours.)",
  ]);
  // 한도 초과의 글은 서버도 영어로 준다 — 한국어 화면은 웹의 문구다
  assert.deepEqual(await texts('ko', refused('RATE_LIMITED', 'API quota exceeded (weekly): 5/5 tokens used', { reason: 'QUOTA_EXCEEDED', quotaType: 'weekly' }, 429)), ['이번 주의 토큰 한도를 다 썼어요.']);
});

test('배정 자리에 실린 까닭과 쓸 수 없는 모델의 까닭도 옮긴다', async () => {
  const slots = [{ id: 'code', group: 'quality', kind: 'text', roles: [], capabilities: ['text.code'], paramKeys: [], available: true }];
  const model = (over: Record<string, unknown>) => ({ modelId: 'local-llm:m', name: 'm', provider: 'local-llm', ...over });
  const down = { available: false, unavailableReason: 'proxy 카탈로그 미등록' };
  const answers = (eff: Record<string, unknown>) => ({
    '/api/users/me/model-assignments': { slots, assignments: [], effective: [{ slot: 'code', fullId: null, source: 'user', error: '키가 없습니다', ...eff }] },
    '/api/models': { defaultModel: '', models: [model({ ...down, unavailableCode: 'not_served' })] },
  });
  const assignments = (locale: Locale, eff: Record<string, unknown>) => show(locale, <ModelAssignmentsSection scope="user" />, answers(eff));
  const params = { provider: 'openrouter', keyOwner: 'user' };
  const en = await assignments('en', { code: 'CAPABILITY_KEY_MISSING', errorParams: params });
  assert.ok(en.includes('No API key is registered for openrouter'));
  assert.ok(en.includes('m (Not on the server)'));
  assert.ok((await assignments('ko', { code: 'CAPABILITY_KEY_MISSING', errorParams: params })).includes('키가 없습니다'));
  // 코드를 주지 않는 서버
  assert.ok((await assignments('en', {})).includes('키가 없습니다'));

  const models = [
    model({ ...down, unavailableCode: 'unreachable' }), model({ modelId: 'local-llm:n', ...down, unavailableCode: 'later' }),
    model({ modelId: 'local-llm:o', ...down }), model({ modelId: 'local-llm:p', isFree: true, available: true, unavailableCode: 'disabled' }),
  ];
  const subs = () => JSON.stringify([...document.querySelectorAll('[data-model-option^="local-llm"] small')].map((e) => e.textContent));
  const menu = <ModelMenuList modelsData={{ defaultModel: '', models } as never} current="default" onChoose={() => {}} query="" onQueryChange={() => {}} />;
  assert.deepEqual(JSON.parse(await show('de', menu, {}, subs)), ['Keine Antwort', down.unavailableReason, down.unavailableReason, messages.de.composer.modelMenu.free]);
  const options = () => JSON.stringify([...document.querySelectorAll('option')].map((o) => o.textContent));
  const picker = await show('ja', <ModelPicker models={models as never} value="local-llm:m" onChange={() => {}} />, {}, options);
  assert.ok(picker.includes(`m (${messages.ja.modelUnavailable.unreachable})`), picker);
  const badge = () => [...document.querySelectorAll('[title]')].map((e) => e.getAttribute('title')).join();
  const gateway = { ok: true, defaultModel: '', models: [{ name: 'm', upstream: null, mode: null, local: true, isDefault: false, ...down, unavailableCode: 'license' }] };
  assert.equal(await show('zh', <GatewayModelsCard />, { '/api/admin/gateway/models': gateway }, badge), `${messages.zh.modelUnavailable.license} — proxy 카탈로그 미등록`);
  const later = { ...gateway, models: [{ ...gateway.models[0], unavailableCode: 'later' }] };
  assert.equal(await show('zh', <GatewayModelsCard />, { '/api/admin/gateway/models': later }, badge), 'proxy 카탈로그 미등록');
});

test('게이트웨이를 읽지 못한 까닭을 옮기되 서버의 진단을 뒤에 남기고, 모르는 코드면 서버의 글을 보인다', async () => {
  const card = (over: Record<string, unknown>) => show('de', <GatewayModelsCard />, { '/api/admin/gateway/models': { ok: false, defaultModel: '', models: [], reason: '연결 실패', ...over } });
  const { failure, unreachable } = messages.de.adminGatewayModels;
  assert.ok((await card({ reasonCode: 'http_error', httpStatus: 503 })).includes(`${failure.http_error.replace('{status}', '503')} (연결 실패)`));
  assert.ok((await card({ reasonCode: 'timeout' })).includes(`${failure.timeout} (연결 실패)`));
  for (const over of [{}, { reasonCode: 'later' }]) assert.ok((await card(over)).includes(unreachable.replace('{reason}', '연결 실패')));
});

test('서버가 한국어로 준 이름과 안내, 웹에 박혀 있던 글도 화면 언어로 보인다', async () => {
  const providers = [{ provider_id: 'chatgpt', display_name: 'ChatGPT (구독 로그인)', sdk_type: 'openai-compatible', default_base_url: null }, { provider_id: 'later', display_name: 'Later AI', sdk_type: 'openai-compatible', default_base_url: null }];
  const keys = await show('en', <ProviderKeysSection />, { '/api/external-keys': { providers } });
  assert.ok(keys.includes('ChatGPT (subscription sign-in)') && keys.includes('Later AI') && !HANGUL.test(keys), keys);

  const addons = [{ id: 'x', state: 'enabled', dependsOn: [], provides: [], permissions: [], tier: 'optional', version: '1.0.0' }];
  const page = await show('en', <AdminAddonsPage />, { '/api/admin/addons': { addons, restartNote: '재시작 후 반영됩니다.' } });
  assert.ok(page.includes(messages.en.adminAddons.restartNote) && !HANGUL.test(page), page);

  const card = (n: number) => <McpResourceCard payload={{ toolName: 'read', resources: Array.from({ length: n }, (_, i) => ({ uri: `file:///${i}` })) } as never} />;
  assert.match(await show('en', card(1)), /· 1 resource$/);
  assert.match(await show('en', card(2)), /· 2 resources$/);
});
