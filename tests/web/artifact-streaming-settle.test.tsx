/**
 * 끊긴 답의 아티팩트가 "생성 중…" 으로 남던 결함 — 운영 v1.173.6 라이브: 아티팩트가 쓰이는 도중 중지를 누르면 패널 머리의
 * "생성 중…" 이 그대로 남고, 코드 탭만 열리며 미리보기·내보내기·공유·댓글·버전이 막혔다(artifact-panel 이 streaming 으로 막는다).
 * 서버는 닫는 태그를 만났을 때와 정상 종료의 flush 에서만 artifact_end 를 보낸다 — 중지·오류는 보내지 않는다.
 * 웹은 답이 끝나는 모든 경로가 부르는 store 동작(setStreaming(false))에서 아직 생성 중인 아티팩트를 함께 멈춘다.
 * 소켓이 끊겨 멈춘 것은 이어받으면(stream_resume) 다시 생성 중이 된다(서버는 끊긴 사이의 artifact_* 를 재생한다).
 */
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WS_STREAM_ABORT_SUPERSEDED } from '@openmake/config';
import ko from '../../apps/web/messages/ko.json';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { useChatSocket } from '../../apps/web/lib/use-chat-socket';
import { useAppStore } from '../../apps/web/lib/store';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeWebSocket[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
}

const STREAM = 'stream-1';
const ART = { id: 'report', kind: 'html', title: '분기 보고서', lang: 'html' };
const PARTIAL = '<h1>분기 보고서</h1>\n<p>매출은';

async function mountSocket() {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  FakeWebSocket.all = [];
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document, location: dom.window.location,
    localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage, WebSocket: FakeWebSocket, IS_REACT_ACT_ENVIRONMENT: true,
  });
  useAppStore.getState().clearChat();
  function Probe() {
    useChatSocket();
    return null;
  }
  const root: Root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><Probe /></NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  await act(async () => FakeWebSocket.all[0].open());
  let seq = 0;
  const latest = () => FakeWebSocket.all[FakeWebSocket.all.length - 1];
  const h = {
    ws: latest,
    /** 서버 이벤트 — 스트림 순번을 붙인다(이어받기 커서와 같은 꼴) */
    send: async (ev: Record<string, unknown>) => {
      await act(async () => latest().onmessage?.({ data: JSON.stringify({ streamId: STREAM, seq: ++seq, ...ev }) }));
    },
    /** 보낸 채팅의 생성 시작(sendChat 의 setStreaming(true)) → 답 토큰 → 아티팩트 시작 · 일부 본문(닫는 태그 전) */
    startArtifactTurn: async () => {
      await act(async () => useAppStore.getState().setStreaming(true));
      await h.send({ type: 'token', token: '보고서를 만들게요.\n\n' });
      await h.send({ type: 'artifact_start', artifact: ART });
      await h.send({ type: 'artifact_chunk', id: ART.id, delta: PARTIAL });
      assert.equal(h.artifact().streaming, true, '전제 — 쓰이는 중');
    },
    artifact: () => useAppStore.getState().artifacts.find((a) => a.id === ART.id)!,
    /** 소켓이 끊긴다 → 재연결(백오프) → 새 소켓이 열린다 */
    dropAndReconnect: async () => {
      await act(async () => latest().close());
      await act(async () => { mock.timers.tick(CLIENT_TIMING.WS_RECONNECT_MAX_MS); });
      assert.ok(FakeWebSocket.all.length >= 2, '다시 연결했다');
      await act(async () => latest().open());
    },
    done: async () => {
      await act(async () => root.unmount());
      dom.window.close();
      mock.timers.reset();
    },
  };
  return h;
}

const ENDINGS: Array<[string, Record<string, unknown>]> = [
  ['사용자 중지(aborted)', { type: 'aborted', abortReason: 'user' }],
  ['다른 요청으로 대체(aborted · superseded)', { type: 'aborted', abortReason: WS_STREAM_ABORT_SUPERSEDED }],
  ['오류(error)', { type: 'error', message: 'upstream failed' }],
  ['정상 종료인데 artifact_end 가 없음(done)', { type: 'done' }],
];

for (const [name, ending] of ENDINGS) {
  test(`${name} — 닫는 태그 전에 끝난 아티팩트도 생성 중을 내리고, 받은 데까지의 본문을 남긴다`, async () => {
    const h = await mountSocket();
    try {
      await h.startArtifactTurn();
      await h.send(ending);
      const s = useAppStore.getState();
      assert.equal(s.isGenerating, false);
      assert.equal(h.artifact().streaming, false, '패널이 "생성 중…" 으로 남지 않는다');
      assert.equal(h.artifact().content, PARTIAL, '받은 데까지의 본문 — 미리보기·복사·파일 받기에 쓴다');
      assert.equal(s.activeArtifactId, ART.id, '열린 아티팩트는 그대로');
    } finally {
      await h.done();
    }
  });
}

test('정상 종료 — artifact_end 로 이미 끝난 아티팩트는 그대로 끝난 상태다', async () => {
  const h = await mountSocket();
  try {
    await h.startArtifactTurn();
    await h.send({ type: 'artifact_chunk', id: ART.id, delta: ' 늘었어요.</p>' });
    await h.send({ type: 'artifact_end', id: ART.id });
    await h.send({ type: 'done', messageId: 'm1' });
    assert.equal(h.artifact().streaming, false);
    assert.equal(h.artifact().content, `${PARTIAL} 늘었어요.</p>`);
  } finally {
    await h.done();
  }
});

test('소켓이 끊기면 생성 표시와 함께 내리고, 이어받으면(stream_resume) 다시 생성 중 — 재생된 artifact_end 가 끝낸다', async () => {
  const h = await mountSocket();
  try {
    await h.startArtifactTurn();
    await act(async () => h.ws().close());
    assert.equal(useAppStore.getState().isGenerating, false, '끊긴 동안 생성 표시는 내려간다(종전 그대로)');
    assert.equal(h.artifact().streaming, false, '아티팩트도 함께 — 답과 패널이 어긋나지 않게');
    await act(async () => { mock.timers.tick(CLIENT_TIMING.WS_RECONNECT_MAX_MS); });
    await act(async () => h.ws().open());
    assert.equal(h.ws().sent.find((m) => m.type === 'resume')?.type, 'resume', '재연결 직후 이어받기를 청한다');

    await h.send({ type: 'stream_resume', content: '보고서를 만들게요.\n\n', finished: false, lastSeq: 3 });
    assert.equal(useAppStore.getState().isGenerating, true);
    assert.equal(h.artifact().streaming, true, '이어받은 생성의 아티팩트는 다시 생성 중');
    await h.send({ type: 'artifact_chunk', id: ART.id, delta: ' 늘었어요.</p>' });
    assert.equal(h.artifact().streaming, true);
    await h.send({ type: 'artifact_end', id: ART.id });
    assert.equal(h.artifact().streaming, false);
    await h.send({ type: 'done', messageId: 'm1' });
    assert.equal(h.artifact().content, `${PARTIAL} 늘었어요.</p>`);
  } finally {
    await h.done();
  }
});

test('끊긴 뒤 이어받을 것이 없으면(resume_none) 멈춘 그대로 둔다', async () => {
  const h = await mountSocket();
  try {
    await h.startArtifactTurn();
    await h.dropAndReconnect();
    await h.send({ type: 'resume_none' });
    assert.equal(useAppStore.getState().isGenerating, false);
    assert.equal(h.artifact().streaming, false);
    assert.equal(h.artifact().content, PARTIAL);
  } finally {
    await h.done();
  }
});

test('중지로 멈춘 아티팩트는 다음 턴의 이어받기에 되살아나지 않는다 — 새 턴이 멈춘 목록을 비운다', async () => {
  const h = await mountSocket();
  try {
    await h.startArtifactTurn();
    await h.send({ type: 'aborted', abortReason: 'user' });
    assert.equal(h.artifact().streaming, false);
    // 다음 질문 — 생성 시작 뒤 끊겼다가 이어받는다(이 턴엔 아티팩트가 없다)
    await act(async () => useAppStore.getState().setStreaming(true));
    await h.send({ type: 'token', token: '다른 답' });
    await h.dropAndReconnect();
    await h.send({ type: 'stream_resume', content: '다른 답', finished: false, lastSeq: 99 });
    assert.equal(useAppStore.getState().isGenerating, true);
    assert.equal(h.artifact().streaming, false, '앞 턴에서 멈춘 아티팩트는 그대로 멈춰 있다');
  } finally {
    await h.done();
  }
});

test('생성 중이 아니던 아티팩트(저장본·작업 산출물)는 건드리지 않고, 대화를 바꾸면 멈춘 목록에서 빠진다', async () => {
  const h = await mountSocket();
  try {
    const saved = { id: 'saved', kind: 'code', title: '저장본', lang: 'ts', content: 'export {}', streaming: false };
    await act(async () => useAppStore.getState().registerArtifacts([saved]));
    await h.startArtifactTurn();
    await h.send({ type: 'aborted', abortReason: 'user' });
    const s = useAppStore.getState();
    assert.deepEqual(s.artifacts.find((a) => a.id === 'saved'), saved, '저장본은 그대로');
    assert.deepEqual(s.interruptedArtifactIds, [ART.id], '멈춘 것만 적는다');
    await act(async () => useAppStore.getState().setArtifacts([]));
    assert.deepEqual(useAppStore.getState().interruptedArtifactIds, [], '목록에 없는 id 는 남기지 않는다');
  } finally {
    await h.done();
  }
});
