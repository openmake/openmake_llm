/**
 * 확인 대화상자(ConfirmHost) 시험 도우미 — 떠 있는 물음을 찾아 읽고 답한다(이 파일은 .test 가 아니라 단독으로 돌지 않는다).
 * 화면은 `confirmDialog()`(lib/confirm-dialog)로 묻는다. 시험은 브라우저 확인창(window.confirm)을 바꿔 끼우지 않고
 * 화면과 함께 `<ConfirmHost />` 를 그린 뒤 실제 대화상자의 단추를 누른다.
 */
import { act } from 'react';

/** 시험의 창 — JSDOM 창이면 된다 */
export interface ConfirmWindow {
  document: Document;
  MouseEvent: typeof MouseEvent;
}

export interface ConfirmShown {
  message: string;
  title: string | null;
  confirmLabel: string;
  cancelLabel: string;
  tone: string | null;
}

/** 지금 떠 있는 확인 대화상자(없으면 null) */
export const confirmDialogOf = (win: ConfirmWindow): HTMLDialogElement | null =>
  win.document.querySelector<HTMLDialogElement>('dialog[role="alertdialog"]');

export const confirmButtonOf = (dialog: Element, answer: 'confirm' | 'cancel'): HTMLButtonElement => {
  const button = dialog.querySelector<HTMLButtonElement>(`[data-confirm-answer="${answer}"]`);
  if (!button) throw new Error(`확인 대화상자에 ${answer} 단추가 없다`);
  return button;
};

/** 대화상자에 보이는 것 — 물음·머리글·단추 글자·모양 */
export function readConfirm(dialog: HTMLDialogElement): ConfirmShown {
  return {
    message: dialog.querySelector('p')?.textContent ?? '',
    title: dialog.querySelector('h2')?.textContent ?? null,
    confirmLabel: confirmButtonOf(dialog, 'confirm').textContent ?? '',
    cancelLabel: confirmButtonOf(dialog, 'cancel').textContent ?? '',
    tone: dialog.getAttribute('data-confirm-tone'),
  };
}

const tick = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

/** 확인 대화상자가 뜰 때까지(최대 2초) */
export async function waitForConfirm(win: ConfirmWindow): Promise<HTMLDialogElement> {
  for (let i = 0; i < 200; i++) {
    const dialog = confirmDialogOf(win);
    if (dialog) return dialog;
    await tick(10);
  }
  throw new Error(`기다렸지만 확인 대화상자가 뜨지 않음 — ${win.document.body.textContent}`);
}

/** 떠 있는(또는 곧 뜰) 물음에 확인·취소로 답한다 — 본 물음을 돌려준다 */
export async function answerConfirm(win: ConfirmWindow, confirmed: boolean): Promise<ConfirmShown> {
  const dialog = await waitForConfirm(win);
  const shown = readConfirm(dialog);
  const button = confirmButtonOf(dialog, confirmed ? 'confirm' : 'cancel');
  await act(async () => { button.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true })); });
  await tick(0);
  return shown;
}
