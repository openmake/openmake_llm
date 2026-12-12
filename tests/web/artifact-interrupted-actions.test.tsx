/**
 * 끊긴(저장되지 않은) 아티팩트 — 서버는 답을 끝낼 때(done 직전) 아티팩트를 저장한다. done 없이 끝난 답(중지 · 오류 · 끊긴 채
 * 이어받지 못함)의 아티팩트는 서버에 없어, 내보내기 변환 · 공유 · 댓글 · 버전이 404 로 실패했다(로컬 실측 2026-12-12).
 * 패널은 그 동작을 감추고 한 줄 안내를 두고, 대화 속 카드는 "저장 안 됨" 을 작게 보인다. 판정은 아티팩트의 unsaved 표식이라
 * 다음 메시지를 보낸 뒤에도 남고, 이어받아 그 답이 done 으로 끝나거나 같은 id 를 다시 받아 끝나면 지워진다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import ko from '../../apps/web/messages/ko.json';
import { isArtifactInterrupted, useAppStore, type Artifact } from '../../apps/web/lib/store';
import { mountChatSocket } from './artifact-socket-harness';

const ART = { id: 'report', kind: 'html', title: '분기 보고서', lang: 'html' };
const PARTIAL = '<h1>분기 보고서</h1>\n<p>매출은';
const NOTICE = ko.artifacts.panel.unsavedNotice;
const UNSAVED = ko.artifacts.panel.unsaved;
const SESSION = 's-artcut';

type H = Awaited<ReturnType<typeof mountChatSocket>>;

async function mount() {
  return mountChatSocket({ ui: true, sessionId: SESSION });
}

async function startArtifactTurn(h: H, { tokenFirst = true } = {}) {
  await h.beginTurn();
  if (tokenFirst) await h.send({ type: 'token', token: '보고서를 만들게요.\n\n' });
  await h.send({ type: 'artifact_start', artifact: ART });
  await h.send({ type: 'artifact_chunk', id: ART.id, delta: PARTIAL });
}

/** 끝까지 받은 답 — 서버처럼 정리된 본문(자리표시)과 함께 done */
async function finishTurn(h: H, messageId = 'm-done') {
  await h.send({ type: 'artifact_chunk', id: ART.id, delta: ' 늘었어요.</p>' });
  await h.send({ type: 'artifact_end', id: ART.id });
  await h.send({ type: 'done', messageId, cleanedContent: `보고서를 만들게요.\n\n[[artifact:${ART.id}]]` });
}

const interrupted = (id = ART.id) => {
  const s = useAppStore.getState();
  return isArtifactInterrupted(s, s.artifacts.find((a) => a.id === id));
};

/** 패널 · 카드에서 보이는 것 */
function view(h: H) {
  const doc = h.dom.window.document;
  const aside = doc.querySelector('aside');
  const panelButtons = aside ? [...aside.querySelectorAll('button')] : [];
  const chips = [...doc.querySelectorAll('[data-chip-title]')].map((el) => ({
    title: el.textContent ?? '',
    meta: el.nextElementSibling?.textContent ?? '',
  }));
  return {
    panelOpen: !!aside,
    notice: doc.querySelector('[data-testid="artifact-unsaved-notice"]')?.textContent ?? null,
    share: panelButtons.some((b) => b.getAttribute('aria-label') === ko.artifacts.shareLabel),
    comments: panelButtons.some((b) => (b.textContent ?? '').startsWith(ko.artifacts.comments.toggle)),
    previewTabDisabled: [...(aside?.querySelectorAll<HTMLButtonElement>('[role=tab]') ?? [])].find((b) => b.textContent?.includes(ko.artifacts.panel.tabPreview))?.disabled ?? null,
    chips,
  };
}

async function exportItems(h: H): Promise<string[]> {
  const trigger = h.dom.window.document.querySelector<HTMLButtonElement>('[data-testid="artifact-export-menu"]')!;
  await h.run(() => trigger.click());
  const items = [...h.dom.window.document.querySelectorAll('[role=menu] [role=menuitem]')].map((el) => el.textContent?.trim() ?? '');
  await h.run(() => trigger.click());
  return items;
}

test('중지한 아티팩트 — 패널은 서버가 필요한 동작을 감추고 한 줄 안내, 대화 카드는 "저장 안 됨". 다음 턴이 끝나도 그대로다', async () => {
  const h = await mount();
  try {
    await startArtifactTurn(h);
    await h.send({ type: 'aborted', abortReason: 'user' });
    assert.equal(h.artifact(ART.id).unsaved, true);
    assert.equal(interrupted(), true);

    let v = view(h);
    assert.equal(v.panelOpen, true);
    assert.equal(v.notice, NOTICE, '왜 단추가 없는지 알린다');
    assert.equal(v.share, false, '공유를 감춘다');
    assert.equal(v.comments, false, '댓글을 감춘다');
    assert.equal(v.previewTabDisabled, false, '미리보기는 받은 데까지로 열린다');
    const items = await exportItems(h);
    assert.ok(!items.some((t) => t.includes(ko.artifacts.exportPdf)), `서버 변환을 감춘다: ${items.join(' / ')}`);
    assert.ok(items.some((t) => t.includes('.html')), '원본 내려받기는 남는다');
    assert.ok(items.some((t) => t.includes(ko.artifacts.panel.copyContent)), '내용 복사는 남는다');
    assert.deepEqual(v.chips.map((c) => c.title), [ART.title], '끊긴 답에도 카드가 남는다(본문에 자리표시가 없다)');
    assert.ok(v.chips[0].meta.includes(UNSAVED), `카드에 작은 표시: ${v.chips[0].meta}`);

    // 다음 메시지 — 아티팩트 없이 끝까지 받는다
    await h.beginTurn();
    assert.equal(interrupted(), true, '다음 턴이 흐르는 동안에도 앞 턴의 것은 끊긴 그대로');
    await h.send({ type: 'token', token: '다른 답이에요.' });
    await h.send({ type: 'done', messageId: 'm2' });
    assert.equal(h.artifact(ART.id).unsaved, true, '다음 턴이 끝나도 저장되지 않은 그대로');
    v = view(h);
    assert.equal(v.notice, NOTICE);
    assert.equal(v.share, false, '단추가 되살아나지 않는다');
    assert.equal(v.comments, false);
    assert.ok(v.chips[0].meta.includes(UNSAVED));
  } finally {
    await h.done();
  }
});

test('끊긴 뒤 이어받아 그 답이 끝나면(재생된 artifact_end → done) 표식이 지워지고 단추가 돌아온다', async () => {
  const h = await mount();
  try {
    await startArtifactTurn(h);
    await h.drop();
    assert.equal(interrupted(), true, '끊긴 동안은 끊긴 것으로 보인다');
    assert.equal(view(h).notice, NOTICE);
    await h.reconnect();
    await h.send({ type: 'stream_resume', content: '보고서를 만들게요.\n\n', finished: false, lastSeq: 3 });
    assert.equal(h.artifact(ART.id).streaming, true, '이어받으면 다시 생성 중');
    assert.equal(interrupted(), false);
    assert.equal(view(h).notice, null, '받는 중에는 안내하지 않는다');

    await h.send({ type: 'artifact_chunk', id: ART.id, delta: ' 늘었어요.</p>' });
    await h.send({ type: 'artifact_end', id: ART.id });
    assert.equal(h.artifact(ART.id).unsaved, true, 'artifact_end 만으로는 아직 서버에 없다(답이 끝날 때 저장)');
    let v = view(h);
    assert.equal(v.notice, null, '아직 흐르는 답의 것이라 끊긴 것으로 알리지 않는다');
    assert.equal(v.share, false, '저장 전이라 공유는 아직 없다');

    await h.send({ type: 'done', messageId: 'm1', cleanedContent: `보고서를 만들게요.\n\n[[artifact:${ART.id}]]` });
    assert.equal(h.artifact(ART.id).unsaved, undefined, 'done — 서버가 저장했다');
    v = view(h);
    assert.equal(v.notice, null);
    assert.equal(v.share, true, '공유가 돌아온다');
    assert.equal(v.comments, true, '댓글이 돌아온다');
    assert.ok((await exportItems(h)).some((t) => t.includes(ko.artifacts.exportPdf)), '서버 변환이 돌아온다');
    assert.equal(v.chips.length, 1, '카드는 본문 자리표시 하나 — 겹치지 않는다');
    assert.ok(!v.chips[0].meta.includes(UNSAVED));
  } finally {
    await h.done();
  }
});

test('같은 id 를 다시 받아 그 답이 끝나면 표식이 지워진다', async () => {
  const h = await mount();
  try {
    await startArtifactTurn(h);
    await h.send({ type: 'error', message: 'upstream failed' });
    assert.equal(interrupted(), true);
    await startArtifactTurn(h);
    assert.equal(h.artifact(ART.id).content, PARTIAL, '같은 id 는 비우고 처음부터 받는다');
    assert.equal(interrupted(), false, '다시 받는 중');
    await finishTurn(h);
    assert.equal(h.artifact(ART.id).unsaved, undefined);
    const v = view(h);
    assert.equal(v.notice, null);
    assert.equal(v.share, true);
    assert.ok(v.chips.every((c) => !c.meta.includes(UNSAVED)), '앞 답의 카드도 같은 아티팩트(새 판)를 가리킨다');
  } finally {
    await h.done();
  }
});

test('끝까지 받은 아티팩트는 그대로 — 단추 · 카드 모두 종전과 같다', async () => {
  const h = await mount();
  try {
    await startArtifactTurn(h);
    await finishTurn(h);
    const a = h.artifact(ART.id);
    assert.equal(a.streaming, false);
    assert.equal(a.unsaved, undefined);
    const v = view(h);
    assert.equal(v.notice, null);
    assert.equal(v.share, true);
    assert.equal(v.comments, true);
    assert.deepEqual(v.chips.map((c) => c.title), [ART.title]);
    assert.ok(!v.chips[0].meta.includes(UNSAVED));
  } finally {
    await h.done();
  }
});

test('저장본 · 작업 산출물은 끊긴 턴과 상관없이 단추가 그대로다', async () => {
  const h = await mount();
  try {
    const saved: Artifact = { id: 'saved', kind: 'code', title: '저장본', lang: 'ts', content: 'export {}', streaming: false };
    const task: Artifact = { id: 'task-out', kind: 'markdown', title: '작업 산출물', lang: null, content: '# 결과', streaming: false, taskId: 't1' };
    await h.run(() => useAppStore.getState().registerArtifacts([saved, task]));
    await startArtifactTurn(h);
    await h.send({ type: 'aborted', abortReason: 'user' });
    assert.deepEqual(h.artifact('saved'), saved);
    assert.deepEqual(h.artifact('task-out'), task);
    await h.run(() => useAppStore.getState().setActiveArtifact('saved'));
    const v = view(h);
    assert.equal(v.notice, null);
    assert.equal(v.share, true, '저장본은 공유된다');
    assert.equal(v.comments, true);
  } finally {
    await h.done();
  }
});

test('아티팩트가 답 글보다 먼저 와도 끊긴 답에 카드가 남는다', async () => {
  const h = await mount();
  try {
    await startArtifactTurn(h, { tokenFirst: false });
    await h.send({ type: 'aborted', abortReason: 'user' });
    const answer = useAppStore.getState().chatHistory.filter((m) => m.role === 'assistant');
    assert.equal(answer.length, 1);
    assert.deepEqual(answer[0].artifactIds, [ART.id]);
    const v = view(h);
    assert.deepEqual(v.chips.map((c) => c.title), [ART.title]);
    assert.ok(v.chips[0].meta.includes(UNSAVED));
  } finally {
    await h.done();
  }
});
