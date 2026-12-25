/**
 * 오류 안내의 "다른 모델로"(시안 v2 L14) — 실제 컴포저 + 메시지 목록 + 가짜 소켓.
 *  - 모델을 바꾸면 나아질 오류(제공자 · 키 · 접근 · 모델 상태)에만 "다시 시도" 옆에 있다. 사용량 한도 · 입력 초과 · 분류 없는 오류 · 손님에겐 없다.
 *  - 누르면 입력창 모델 팝오버와 같은 목록. 고르면 같은 질문을 그 모델로 이번 한 번만 다시 보낸다 —
 *    기본 모델 저장(PUT preferences)도 selectedModel 도 바뀌지 않고, 다음 질문은 원래 모델로 간다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { history, withComposer, type Harness } from './composer-socket-harness';
import { ok, type Routes } from './install-harness';
import { exposeMenuGlobals } from './sidebar-test-helpers';

const SAVED = 'local-llm:qwen3.8-flash-next';
const OTHER = 'openrouter:vendor/fast-1';
const QUESTION = '오늘 환율 알려줘';

const routes = (puts: unknown[]): Routes => ({
  'GET /api/models': () => ok({
    models: [
      { name: 'qwen3.8-flash-next', modelId: SAVED, provider: 'local-llm' },
      { name: 'fast-1', modelId: OTHER, provider: 'openrouter' },
    ],
    defaultModel: SAVED,
    defaultModelSelection: { saved: SAVED, effective: SAVED, status: 'ok' },
  }),
  'PUT /api/users/me/preferences': (call) => {
    puts.push(call.body);
    return ok({ preferences: call.body });
  },
});

const doc = (h: Harness) => h.view.window.document;
const otherButton = (h: Harness) => doc(h).querySelector<HTMLButtonElement>('button[data-retry-other-model]');
const retryButton = (h: Harness) => h.view.byText('button', ko.chat.activity.retry);
const chats = (h: Harness) => h.ws().chats();

async function signIn(h: Harness, signedIn = true) {
  exposeMenuGlobals(h.view);
  await act(async () => {
    useAppStore.setState({
      authResolved: true,
      auth: signedIn
        ? { currentUser: { id: 'u1', email: 'name@example.com', name: '시험', role: 'user' }, isGuestMode: false }
        : { currentUser: null, isGuestMode: true },
      ...(signedIn ? {} : { selectedModel: SAVED }),
    });
  });
  await act(async () => h.ws().open());
  await h.view.until(() => useAppStore.getState().selectedModel === SAVED, '저장한 기본 모델이 store 로');
}

/** 질문을 보내고 그 답이 이 오류로 끝난다 */
async function askAndFail(h: Harness, error: Record<string, unknown>, text = QUESTION) {
  const before = chats(h).length;
  await h.type(text);
  await h.send();
  await h.view.until(() => chats(h).length === before + 1, '전송');
  await h.serverSays({ type: 'error', message: '제공자 응답 없음', ...error });
  await h.view.until(() => !!doc(h).querySelector('[data-testid="answer-error"]'), '오류 안내');
}

function reset() {
  useAppStore.setState({ authResolved: false, auth: { currentUser: null, isGuestMode: true }, selectedModel: 'default', selectedModelOwner: null });
}

test('제공자 오류 — "다른 모델로" 에서 고른 모델로 같은 질문을 이번 한 번만 다시 보낸다(기본 모델은 그대로)', async () => {
  const puts: unknown[] = [];
  await withComposer(async (h) => {
    await signIn(h);
    await askAndFail(h, { errorType: 'upstream_timeout' });
    assert.equal(chats(h)[0].model, SAVED, '처음엔 저장한 모델로');
    const other = otherButton(h);
    assert.ok(other, '"다른 모델로" 가 있다');
    assert.equal(other.textContent, ko.chat.activity.otherModel);
    assert.ok(retryButton(h), '"다시 시도" 도 그대로');

    await h.view.click(other);
    await h.view.until(() => other.getAttribute('aria-expanded') === 'true', '팝오버 열림');
    const hint = doc(h).querySelector<HTMLElement>('[data-retry-model-hint]');
    assert.equal(hint?.textContent, ko.chat.activity.otherModelHint, '이번 한 번만 · 기본 모델은 그대로라는 안내');
    const menu = hint!.closest<HTMLElement>('[data-model-menu]')!;
    const options = [...menu.querySelectorAll<HTMLButtonElement>('button[data-model-option]')];
    assert.deepEqual(options.map((b) => b.getAttribute('data-model-option')), ['default', SAVED, OTHER], '입력창 팝오버와 같은 목록');
    assert.equal(options[1].getAttribute('aria-pressed'), 'true', '방금 실패한 모델에 표시');

    await h.view.click(options[2]);
    await h.view.until(() => chats(h).length === 2, '다시 보냄');
    assert.equal(chats(h)[1].model, OTHER, '고른 모델로');
    assert.equal(chats(h)[1].message, QUESTION, '같은 질문');
    assert.deepEqual(history().filter((m) => m.role === 'user').map((m) => m.content), [QUESTION], '실패한 턴을 걷고 다시 보낸다');
    assert.equal(useAppStore.getState().selectedModel, SAVED, 'selectedModel 은 그대로');
    assert.equal(puts.length, 0, '기본 모델을 저장하지 않는다');

    // 다음 질문은 원래 모델로
    await h.serverSays({ type: 'token', token: '답이에요.' });
    await h.serverSays({ type: 'done', messageId: 'm-2', metrics: { tokensPerSec: '1.00', tokenCount: 2 } });
    await h.type('다음 질문');
    await h.send();
    await h.view.until(() => chats(h).length === 3, '다음 전송');
    assert.equal(chats(h)[2].model, SAVED);
  }, routes(puts), { withMessages: true });
  reset();
});

test('모델과 무관한 오류(사용량 한도 · 입력 초과 · 분류 없음)에는 없다 — "다시 시도" 는 원래 모델로', async () => {
  const puts: unknown[] = [];
  await withComposer(async (h) => {
    await signIn(h);
    for (const error of [{ errorType: 'quota_exceeded', retryAfter: 30 }, { errorType: 'context_too_large' }, {}]) {
      await askAndFail(h, error, `질문 ${JSON.stringify(error)}`);
      assert.ok(otherButton(h) === null, `${JSON.stringify(error)} — "다른 모델로" 없음`);
      const before = chats(h).length;
      await h.view.click(retryButton(h)!);
      await h.view.until(() => chats(h).length === before + 1, '다시 시도');
      assert.equal(chats(h).at(-1)!.model, SAVED, '다시 시도는 원래 모델');
      await h.serverSays({ type: 'done', messageId: `m-${before}`, metrics: { tokensPerSec: '1.00', tokenCount: 0 } });
    }
    assert.equal(puts.length, 0);
  }, routes(puts), { withMessages: true });
  reset();
});

test('손님에게는 없다(입력창 모델 칩도 잠금)', async () => {
  await withComposer(async (h) => {
    await signIn(h, false);
    await askAndFail(h, { errorType: 'upstream_error' });
    assert.ok(retryButton(h), '"다시 시도" 는 있다');
    assert.ok(otherButton(h) === null);
  }, routes([]), { withMessages: true });
  reset();
});
