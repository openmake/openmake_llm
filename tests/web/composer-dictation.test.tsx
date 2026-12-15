/**
 * 입력창 받아쓰기(E8) — 실제 컴포저에 가짜 SpeechRecognition 을 심고 본다.
 * - 지원하지 않는 브라우저 · 서버 그림(하이드레이션)에서는 단추가 없다
 * - 처음 켤 때 한 번 안내를 묻고(확인해야 시작) 브라우저에 기록한다 — 다음부터는 묻지 않는다
 * - 받은 글은 커서 자리에 넣고(고른 글을 지우지 않는다) 자동 전송하지 않는다 · 조합 입력 중이면 조합이 끝난 뒤에 넣는다
 * - 보내기 · 새 대화 · 다른 대화 열기 · 언마운트 · 탭 숨김에 멈춘다 — 새 대화의 첫 답변이 대화 id 를 만드는 것은 멈추지 않는다
 * - 오류는 토스트(우리가 멈춘 aborted 는 알리지 않는다) · 듣는 중은 aria-pressed 와 상태 낭독
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { act } from 'react';
import { renderToString } from 'react-dom/server';
import type { JSDOM } from 'jsdom';
import { DICTATION_NOTICE_KEY } from '../../apps/web/components/chat/composer-dictation';
import { insertTranscript, dictationErrorKind, useDictationSupported } from '../../apps/web/lib/speech-dictation';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { withComposer, type Harness } from './composer-socket-harness';

const D = ko.composer.dictation;

class FakeRecognition {
  static all: FakeRecognition[] = [];
  lang = '';
  continuous = false;
  interimResults = true;
  onstart: (() => void) | null = null;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = false;
  aborted = false;
  constructor() { FakeRecognition.all.push(this); }
  start() { this.started = true; this.onstart?.(); }
  stop() { this.stopped = true; }
  abort() { this.aborted = true; }
  static last() { return FakeRecognition.all[FakeRecognition.all.length - 1]; }
}

/** 지원하는 브라우저 — 처음 그리기 전에 생성자를 심는다(noticeSeen: 안내를 이미 봤다고 기록) */
const supported = (noticeSeen: boolean) => (w: JSDOM['window']) => {
  FakeRecognition.all = [];
  Object.assign(w, { webkitSpeechRecognition: FakeRecognition });
  if (noticeSeen) w.localStorage.setItem(DICTATION_NOTICE_KEY, '1');
  else w.localStorage.removeItem(DICTATION_NOTICE_KEY);
};

const micButton = (h: Harness) => h.view.window.document.querySelector<HTMLButtonElement>('button[data-dictation]');
const statusText = (h: Harness) => micButton(h)?.parentElement?.querySelector('[role="status"]')?.textContent ?? '';

async function say(transcript: string, isFinal = true) {
  await act(async () => {
    FakeRecognition.last().onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript }], { isFinal })] });
  });
}
async function end() {
  await act(async () => { FakeRecognition.last().onend?.(); });
}
async function startListening(h: Harness) {
  await h.view.click(micButton(h)!);
  await h.view.until(() => micButton(h)?.getAttribute('aria-pressed') === 'true', '듣는 중');
}

test('지원하지 않는 브라우저 — 단추가 없다 · 서버 그림은 늘 "지원 안 함"(하이드레이션 그림과 같다)', async () => {
  await withComposer(async (h) => {
    assert.ok(h.textarea(), '입력창');
    assert.equal(micButton(h), null);
  });
  // 서버 렌더는 창에 생성자가 있어도 false — 하이드레이션 그림과 같고, 그 뒤 클라이언트 값으로 다시 그린다
  const Probe = () => <i>{String(useDictationSupported())}</i>;
  Object.assign(globalThis.window, { webkitSpeechRecognition: FakeRecognition });
  try {
    assert.equal(renderToString(<Probe />), '<i>false</i>');
  } finally {
    Reflect.deleteProperty(globalThis.window, 'webkitSpeechRecognition');
  }
});

test('처음 켤 때 — 소리가 브라우저 회사 서버로 간다는 안내를 묻고, 확인해야 시작하며 브라우저에 기록한다', async () => {
  await withComposer(async (h) => {
    const mic = micButton(h)!;
    assert.equal(mic.getAttribute('aria-label'), D.label);
    assert.equal(mic.getAttribute('aria-pressed'), 'false');
    // 취소하면 시작하지 않고 기록하지 않는다
    await h.view.click(mic);
    await h.view.until(() => !!h.view.window.document.querySelector('[role="alertdialog"]'), '안내');
    const dialog = () => h.view.window.document.querySelector('[role="alertdialog"]');
    assert.ok(dialog()!.textContent!.includes(D.notice.title));
    assert.ok(dialog()!.textContent!.includes('Google'), '어느 회사로 가는지');
    await h.view.click(h.view.button(ko.confirmDialog.cancel)!);
    await h.view.until(() => !dialog(), '닫힘');
    assert.equal(FakeRecognition.all.length, 0);
    assert.equal(h.view.window.localStorage.getItem(DICTATION_NOTICE_KEY), null);
    // 확인하면 시작하고 기록한다 — 인식 언어는 UI 로케일
    await h.view.click(mic);
    await h.view.until(() => !!dialog(), '안내 다시');
    await h.view.click(h.view.button(D.notice.confirm)!);
    await h.view.until(() => mic.getAttribute('aria-pressed') === 'true', '듣는 중');
    assert.equal(FakeRecognition.last().lang, 'ko-KR');
    assert.equal(FakeRecognition.last().continuous, true);
    assert.equal(h.view.window.localStorage.getItem(DICTATION_NOTICE_KEY), '1');
    await h.view.click(mic);
    await end();
    // 다음부터는 묻지 않는다
    await h.view.click(mic);
    await h.view.until(() => mic.getAttribute('aria-pressed') === 'true', '다시 듣는 중');
    assert.equal(dialog(), null);
    assert.equal(FakeRecognition.all.length, 2);
  }, {}, { withHosts: true, beforeRender: supported(false) });
});

test('받은 글은 커서 자리에 — 고른 글을 지우지 않고 · 자동 전송하지 않고 · aria-pressed 와 낭독으로 상태를 알린다', async () => {
  await withComposer(async (h) => {
    await h.type('앞 뒤');
    h.textarea().setSelectionRange(2, 2);
    await startListening(h);
    assert.equal(statusText(h), D.listening);
    await say('중간', false); // 중간 결과는 넣지 않는다
    assert.equal(h.textarea().value, '앞 뒤');
    await say('중간');
    assert.equal(h.textarea().value, '앞 중간 뒤');
    assert.equal(h.textarea().selectionEnd, 4, '커서는 넣은 글 뒤');
    // "앞" 을 고른 채로 — 지우지 않고 그 뒤에 붙인다
    h.textarea().setSelectionRange(0, 1);
    await say('더');
    assert.equal(h.textarea().value, '앞 더 중간 뒤');
    // 보내지 않았다 — 보내기 단추가 살아 있고 대화는 비어 있다
    assert.equal(useAppStore.getState().chatHistory.length, 0);
    assert.equal(h.ws()?.chats().length ?? 0, 0);
    // 다시 누르면 멈춘다(말하던 끝은 받는다)
    await h.view.click(micButton(h)!);
    assert.equal(FakeRecognition.last().stopped, true);
    await say('끝');
    assert.equal(h.textarea().value, '앞 더 끝 중간 뒤');
    await end();
    assert.equal(micButton(h)!.getAttribute('aria-pressed'), 'false');
    assert.equal(statusText(h), D.stopped);
  }, {}, { beforeRender: supported(true) });
});

test('한글 조합 중에 온 글은 조합이 끝난 뒤에 넣는다', async () => {
  await withComposer(async (h) => {
    await startListening(h);
    const ta = h.textarea();
    ta.dispatchEvent(new h.view.window.CompositionEvent('compositionstart', { bubbles: true }));
    await say('회의록');
    assert.equal(ta.value, '', '조합 중에는 그대로');
    ta.dispatchEvent(new h.view.window.CompositionEvent('compositionend', { bubbles: true }));
    await h.view.until(() => ta.value === '회의록', '조합이 끝난 뒤 들어간다');
  }, {}, { beforeRender: supported(true) });
});

test('보내면 멈추고 늦게 온 결과는 버린다', async () => {
  await withComposer(async (h) => {
    h.ws().open();
    await h.type('질문');
    await startListening(h);
    const recognition = FakeRecognition.last();
    await h.send();
    assert.equal(recognition.aborted, true);
    assert.equal(micButton(h)!.getAttribute('aria-pressed'), 'false');
    await act(async () => {
      recognition.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: '늦은 글' }], { isFinal: true })] });
    });
    assert.equal(h.textarea().value, '', '보낸 뒤 빈 입력창 그대로');
    assert.equal(h.ws().chats().length, 1);
  }, {}, { beforeRender: supported(true) });
});

test('새 대화 · 다른 대화 열기 · 탭 숨김 · 언마운트에 멈춘다 — 첫 답변이 대화 id 를 만드는 것은 그대로', async () => {
  await withComposer(async (h) => {
    // 새 대화
    await startListening(h);
    await act(async () => { useAppStore.getState().clearChat(); });
    assert.equal(FakeRecognition.last().aborted, true, '새 대화');
    assert.equal(micButton(h)!.getAttribute('aria-pressed'), 'false');

    // 첫 답변 중에 대화 id 가 생긴다(소켓이 답변 스트림의 id 를 받아들임) — 같은 대화라 멈추지 않는다
    await startListening(h);
    await act(async () => { useAppStore.setState({ isGenerating: true, currentSessionId: 's-new' }); });
    assert.equal(FakeRecognition.last().aborted, false, '첫 답변이 만든 대화 id');
    // 다른 대화를 연다
    await act(async () => { useAppStore.setState({ isGenerating: false }); useAppStore.getState().setCurrentSessionId('s-other'); });
    assert.equal(FakeRecognition.last().aborted, true, '다른 대화');

    // 탭 숨김 — 부드럽게 멈춘다(말하던 끝은 받는다)
    await startListening(h);
    const doc = h.view.window.document;
    Object.defineProperty(doc, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => { doc.dispatchEvent(new h.view.window.Event('visibilitychange')); });
    assert.equal(FakeRecognition.last().stopped, true, '탭 숨김');
    Object.defineProperty(doc, 'visibilityState', { value: 'visible', configurable: true });
    await end();

    // 언마운트(화면 이동)
    await startListening(h);
    const last = FakeRecognition.last();
    await h.leave();
    assert.equal(last.aborted, true, '언마운트');
  }, {}, { beforeRender: supported(true) });
});

test('오류는 토스트로 — 마이크 거절은 남고, 우리가 멈춘 aborted 는 알리지 않는다', async () => {
  await withComposer(async (h) => {
    await startListening(h);
    await act(async () => {
      FakeRecognition.last().onerror?.({ error: 'aborted' });
      FakeRecognition.last().onend?.();
    });
    await h.view.settle(50);
    assert.ok(!h.view.text().includes(D.errors.failed.message));
    await startListening(h);
    await act(async () => {
      FakeRecognition.last().onerror?.({ error: 'not-allowed' });
      FakeRecognition.last().onend?.();
    });
    await h.view.until(() => h.view.text().includes(D.errors.denied.message), '거절 토스트');
    assert.ok(h.view.text().includes(D.errors.denied.detail));
    assert.equal(micButton(h)!.getAttribute('aria-pressed'), 'false');
    // 시작이 던지면(이미 듣는 중 등) — 듣지 않는 상태로 돌아오고 알린다
    FakeRecognition.prototype.start = function () { throw new Error('InvalidStateError'); };
    try {
      await h.view.click(micButton(h)!);
      await h.view.until(() => h.view.text().includes(D.errors.failed.message), '시작 실패 토스트');
      assert.equal(micButton(h)!.getAttribute('aria-pressed'), 'false');
    } finally {
      FakeRecognition.prototype.start = function (this: FakeRecognition) { this.started = true; this.onstart?.(); };
    }
  }, {}, { withHosts: true, beforeRender: supported(true) });
});

test('넣는 글 — 앞뒤 빈칸, 띄어 쓰지 않는 언어, 커서 범위, 빈 결과', () => {
  assert.deepEqual(insertTranscript('', 0, ' 안녕 ', 'ko-KR'), { value: '안녕', caret: 2 });
  assert.deepEqual(insertTranscript('가나', 1, '다', 'ko-KR'), { value: '가 다 나', caret: 3 });
  assert.deepEqual(insertTranscript('会議', 2, 'メモ', 'ja-JP'), { value: '会議メモ', caret: 4 });
  assert.deepEqual(insertTranscript('你好', 1, '们', 'zh-CN'), { value: '你们好', caret: 2 });
  assert.deepEqual(insertTranscript('abc', 99, 'd', 'en-US'), { value: 'abc d', caret: 5 });
  assert.deepEqual(insertTranscript('abc', 1, '   ', 'en-US'), { value: 'abc', caret: 1 });
  assert.equal(dictationErrorKind('aborted'), null);
  assert.equal(dictationErrorKind('service-not-allowed'), 'denied');
  assert.equal(dictationErrorKind('something-new'), 'failed');
});
