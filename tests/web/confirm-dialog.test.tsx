/**
 * 확인 대화상자 — 브라우저 확인창(window.confirm) 대신 `confirmDialog()`(lib/confirm-dialog)를 워크스페이스의
 * `ConfirmHost` 가 앱 대화상자로 묻는다. 확인은 true, 취소·Esc·바깥 클릭·브라우저 닫기 요청·화면 이동은 false.
 * 여러 번 부르면 차례로 하나씩, 호스트가 없으면 브라우저 확인창으로 묻는다(조용히 true/false 가 되지 않게).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { confirmDialog, type ConfirmRequest } from '../../apps/web/lib/confirm-dialog';
import ko from '../../apps/web/messages/ko.json';
import { answerConfirm, confirmButtonOf, confirmDialogOf, readConfirm, waitForConfirm } from './confirm-test-helpers';
import { mount, type View } from './install-harness';

/** 누르면 묻고 답을 results 에 쌓는 단추 */
function Asker({ request, results }: { request: ConfirmRequest; results: boolean[] }) {
  return (
    <button type="button" onClick={() => void confirmDialog(request).then((confirmed) => results.push(confirmed))}>
      묻기
    </button>
  );
}

/** 답이 정해진 물음의 답 — 1초 안에 정해지지 않으면 실패(기다리기만 하다 시험이 멈추지 않게) */
function answered<T>(promise: Promise<T>): Promise<T> {
  return Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('물음의 답이 정해지지 않았다')), 1000))]);
}

async function ask(v: View): Promise<HTMLDialogElement> {
  await v.click(v.button('묻기'));
  return waitForConfirm(v.window);
}

test('확인을 누르면 true — 물음(줄바꿈 그대로)·공용 단추 글자, 머리글이 없으면 물음이 대화상자의 이름', async () => {
  const results: boolean[] = [];
  const v = await mount(<><Asker request={{ message: '첫 줄\n둘째 줄' }} results={results} /><ConfirmHost /></>);
  try {
    assert.equal(confirmDialogOf(v.window), null, '부르기 전에는 없다');
    const dialog = await ask(v);
    assert.deepEqual(readConfirm(dialog), {
      message: '첫 줄\n둘째 줄', title: null, confirmLabel: ko.confirmDialog.confirm, cancelLabel: ko.confirmDialog.cancel, tone: 'default',
    });
    assert.equal(dialog.open, true, 'showModal 로 연다(최상위 층)');
    assert.equal(dialog.getAttribute('aria-modal'), 'true');
    assert.equal(v.window.document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent, '첫 줄\n둘째 줄');
    assert.equal(dialog.getAttribute('aria-describedby'), null);
    assert.deepEqual(results, [], '답하기 전에는 기다린다');

    await v.click(confirmButtonOf(dialog, 'confirm'));
    assert.deepEqual(results, [true]);
    assert.equal(confirmDialogOf(v.window), null, '답하면 닫힌다');
    assert.deepEqual(v.intlErrors, []);
  } finally {
    await v.cleanup();
  }
});

test('취소 단추·Esc·바깥(배경) 클릭·브라우저 닫기 요청은 false — 대화상자 안을 눌러서는 닫히지 않는다', async () => {
  const results: boolean[] = [];
  const v = await mount(<><Asker request={{ message: '지울까요?' }} results={results} /><ConfirmHost /></>);
  try {
    let dialog = await ask(v);
    await v.click(confirmButtonOf(dialog, 'cancel'));
    assert.deepEqual(results, [false], '취소 단추');

    dialog = await ask(v);
    await v.press(v.window.document.activeElement!, 'Escape');
    assert.deepEqual(results, [false, false], 'Esc');
    assert.equal(confirmDialogOf(v.window), null);

    dialog = await ask(v);
    await v.click(dialog.querySelector('p')!);
    assert.deepEqual(results, [false, false], '대화상자 안(물음)을 눌러서는 답하지 않는다');
    await v.click(dialog.querySelector('[role="presentation"]')!);
    assert.deepEqual(results, [false, false, false], '바깥(배경) 클릭');

    dialog = await ask(v);
    const request = new v.window.Event('cancel', { cancelable: true });
    await act(async () => { dialog.dispatchEvent(request); });
    await v.settle();
    assert.equal(request.defaultPrevented, true, '브라우저가 닫지 않게 막고 React 가 닫는다');
    assert.deepEqual(results, [false, false, false, false], '브라우저 닫기 요청(Esc·안드로이드 뒤로)');
    assert.equal(confirmDialogOf(v.window), null);
  } finally {
    await v.cleanup();
  }
});

test('파괴적 동작은 위험 색 확인 단추에 처음 포커스는 취소, 아니면 확인에 포커스 — 닫으면 누른 단추로 포커스가 돌아간다', async () => {
  const results: boolean[] = [];
  const danger: ConfirmRequest = { title: '대화 삭제', message: '"보고서" 대화를 삭제할까요?', confirmLabel: '삭제', tone: 'danger' };
  const v = await mount(<><Asker request={danger} results={results} /><ConfirmHost /></>);
  try {
    const asker = v.button('묻기');
    let dialog = await ask(v);
    assert.deepEqual(readConfirm(dialog), {
      message: danger.message, title: '대화 삭제', confirmLabel: '삭제', cancelLabel: ko.confirmDialog.cancel, tone: 'danger',
    });
    assert.match(confirmButtonOf(dialog, 'confirm').className, /\bbg-danger\b/, '위험 색 단추');
    assert.equal(v.window.document.activeElement, confirmButtonOf(dialog, 'cancel'), 'Enter 를 그대로 눌러도 지우지 않게');
    assert.equal(v.window.document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent, '대화 삭제', '머리글이 이름');
    assert.equal(v.window.document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent, danger.message, '물음이 설명');
    await v.press(v.window.document.activeElement!, 'Escape');
    assert.deepEqual(results, [false]);
    assert.equal(v.window.document.activeElement, asker, '포커스 복귀');

    await v.rerender(<><Asker request={{ message: '이 판으로 복원할까요?' }} results={results} /><ConfirmHost /></>);
    dialog = await ask(v);
    assert.doesNotMatch(confirmButtonOf(dialog, 'confirm').className, /\bbg-danger\b/);
    assert.equal(v.window.document.activeElement, confirmButtonOf(dialog, 'confirm'), '파괴적이지 않으면 확인에 포커스(브라우저 확인창처럼)');
    await v.click(confirmButtonOf(dialog, 'confirm'));
    assert.deepEqual(results, [false, true]);
  } finally {
    await v.cleanup();
  }
});

test('여러 번 부르면 부른 차례로 하나씩 — 앞 물음에 답해야 다음 물음이 뜨고, 답은 부른 쪽마다 따로', async () => {
  const v = await mount(<ConfirmHost />);
  try {
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    let third!: Promise<boolean>;
    await act(async () => {
      first = confirmDialog({ message: '하나' });
      second = confirmDialog({ message: '둘', tone: 'danger' });
      third = confirmDialog({ message: '셋' });
    });
    await waitForConfirm(v.window);
    assert.equal(v.window.document.querySelectorAll('dialog').length, 1, '한 번에 하나');
    assert.equal((await answerConfirm(v.window, true)).message, '하나');
    const next = await answerConfirm(v.window, false);
    assert.deepEqual([next.message, next.tone], ['둘', 'danger'], '부른 차례대로');
    assert.equal((await answerConfirm(v.window, true)).message, '셋');
    assert.deepEqual([await answered(first), await answered(second), await answered(third)], [true, false, true]);
    assert.equal(confirmDialogOf(v.window), null);
  } finally {
    await v.cleanup();
  }
});

test('화면을 옮기면 떠 있는 물음과 기다리던 물음은 모두 false — 떠난 화면의 지우기가 뒤늦게 실행되지 않는다', async () => {
  const at = (path: string) => <PathnameContext.Provider value={path}><ConfirmHost /></PathnameContext.Provider>;
  const v = await mount(at('/history'));
  try {
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    await act(async () => {
      first = confirmDialog({ message: '하나' });
      second = confirmDialog({ message: '둘' });
    });
    await waitForConfirm(v.window);
    await v.rerender(at('/settings'));
    assert.deepEqual([await answered(first), await answered(second)], [false, false]);
    assert.equal(confirmDialogOf(v.window), null);

    let again!: Promise<boolean>;
    await act(async () => { again = confirmDialog({ message: '셋' }); });
    assert.equal((await answerConfirm(v.window, true)).message, '셋', '옮긴 화면에서 새로 물으면 뜬다');
    assert.equal(await answered(again), true);
  } finally {
    await v.cleanup();
  }
});

test('호스트가 없으면 브라우저 확인창으로 묻고 그 답을 돌려준다(머리글은 물음 앞에) — 호스트가 사라지면 남은 물음은 false', async () => {
  const v = await mount(<ConfirmHost />);
  const asked: string[] = [];
  v.window.confirm = (message?: string) => { asked.push(String(message)); return asked.length === 1; };
  try {
    let pending!: Promise<boolean>;
    await act(async () => { pending = confirmDialog({ message: '지울까요?' }); });
    await waitForConfirm(v.window);
    await v.rerender(<div />);
    assert.equal(await answered(pending), false, '호스트가 사라지면 떠 있던 물음은 취소');
    assert.deepEqual(asked, [], '호스트가 있는 동안은 브라우저 확인창을 띄우지 않았다');

    assert.equal(await confirmDialog({ message: '지울까요?' }), true);
    assert.equal(await confirmDialog({ title: '대화 삭제', message: '지울까요?' }), false);
    assert.deepEqual(asked, ['지울까요?', '대화 삭제\n\n지울까요?']);
    assert.equal(confirmDialogOf(v.window), null);
  } finally {
    await v.cleanup();
  }
});
