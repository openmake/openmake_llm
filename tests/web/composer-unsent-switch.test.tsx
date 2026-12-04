/**
 * 소켓이 열리기를 기다리는 중에 다른 대화로 전환할 때 — 실제 컴포저로 본다.
 *  - 보내지 않는다. 보내지 않은 말풍선은 이전 대화에서 걷는다(새로 연 대화에 섞이지 않게, 조회에 실패해 이전 대화로 돌아가도 남지 않게).
 *  - 본문·첨부는 중단과 같은 병합 규칙으로 입력창에 되돌린다 — 전환은 입력창을 비우지 않으니, 되돌린 입력은 지금 연 대화로 보낸다.
 *  새 대화(지우기)는 되돌리지 않는다 — composer-unsent-restore.test.tsx·ws-send-before-open.test.tsx 가 본다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { openChatSession } from '../../apps/web/lib/open-chat-session';
import { useAppStore } from '../../apps/web/lib/store';
import { history, notices, removeLabel, withComposer } from './composer-socket-harness';
import { fail, ok } from './install-harness';

/** 기다리는 중에 열어 볼 다른 대화 — 하나는 열리고 하나는 조회에 실패한다 */
const sessions = {
  'GET /api/chat/sessions/other/messages': () => ok({ messages: [{ role: 'user', content: '다른 대화 질문' }, { role: 'assistant', content: '다른 대화 답' }] }),
  'GET /api/chat/sessions/broken/messages': () => fail(500, 'INTERNAL_ERROR', 'offline'),
};

test('기다리는 중에 다른 대화로 전환하면 보내지 않고, 말풍선은 이전 대화에서 걷고 본문·첨부를 입력창에 되돌린다', async () => {
  await withComposer(async (h) => {
    await act(async () => useAppStore.getState().setCurrentSessionId('previous'));
    await h.attach(h.file('notes.txt', '첨부 본문', 'text/plain'), h.file('photo.png', 'png-bytes', 'image/png'));
    await h.type('전환 전 질문');
    await h.send();
    await h.type('쓰던 글');

    let result = '';
    await act(async () => { result = await openChatSession('other'); });
    await h.view.settle();
    assert.equal(result, 'opened');
    assert.deepEqual(history().map((m) => m.content), ['다른 대화 질문', '다른 대화 답'], '새로 연 대화에 보내지 않은 말풍선이 섞이지 않는다');
    assert.equal(useAppStore.getState().isGenerating, false);
    assert.equal(h.textarea().value, '전환 전 질문\n\n쓰던 글', '중단과 같은 병합 규칙으로 되돌린다');
    assert.deepEqual(h.chips(), [removeLabel('photo.png'), removeLabel('notes.txt')]);
    assert.equal(useAppStore.getState().inputDraft, '');
    assert.equal(notices().length, 0, '새로 연 대화에 끊김 안내를 붙이지 않는다');

    // 기다림 시간이 지나도 다시 되돌리지 않고, 그 뒤 열려도 보내지 않는다
    await h.waitPastSendWait();
    assert.equal(h.chips().length, 2);
    await act(async () => h.ws().open());
    assert.equal(h.ws().chats().length, 0);

    // 되돌아온 입력은 지금 연 대화로 보낸다
    await h.send();
    const [chat] = h.ws().chats();
    assert.equal(chat.message, '전환 전 질문\n\n쓰던 글');
    assert.equal(chat.sessionId, 'other');
    assert.deepEqual((chat.files as Array<{ name: string }>).map((f) => f.name), ['notes.txt']);
    assert.equal((chat.images as string[]).length, 1);
  }, sessions);
});

test('기다리는 중에 연 대화의 조회가 실패해 이전 대화로 돌아가도 그 대화에 보내지 않은 말풍선이 남지 않는다', async () => {
  await withComposer(async (h) => {
    await act(async () => {
      useAppStore.getState().setCurrentSessionId('previous');
      useAppStore.getState().setChatHistory(() => [{ role: 'user', content: '이전 질문' }, { role: 'assistant', content: '이전 답' }]);
    });
    await h.type('전환 전 질문');
    await h.send();

    let result = '';
    await act(async () => { result = await openChatSession('broken'); });
    await h.view.settle();
    assert.equal(result, 'failed');
    assert.equal(useAppStore.getState().currentSessionId, 'previous');
    assert.deepEqual(history().map((m) => m.content), ['이전 질문', '이전 답']);
    assert.equal(h.textarea().value, '전환 전 질문');
    assert.equal(useAppStore.getState().isGenerating, false);
  }, sessions);
});
