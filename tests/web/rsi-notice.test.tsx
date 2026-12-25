/**
 * 신호 수집의 고지 — 서버가 띄우라고 할 때만 한 번 뜨고, 단추를 눌러야 본 것으로 적는다. 전문은 설정 → 일반에서 다시 본다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { act } from 'react';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { frame } from './rsi-fixtures';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { RsiNotice } from '../../apps/web/components/rsi-notice';
import { RsiCanaryOptIn } from '../../apps/web/components/settings/rsi-canary-opt-in';
import { RsiCollectionSetting } from '../../apps/web/components/settings/rsi-collection';
import { confirmDialog } from '../../apps/web/lib/confirm-dialog';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { withDeadline } from '../../apps/web/lib/deadline';
import { RSI_NOTICE_VERSION } from '../../apps/web/lib/rsi-admin';
import { useAppStore } from '../../apps/web/lib/store';
import { connectToastHost } from '../../apps/web/lib/toast';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';

const t = ko.rsiNotice;
const PATH = '/api/rsi/collection';
const SEEN = `${PATH}/notice-seen`;
const DUE = { collecting: true, active: false, retention_days: 45, notice: { version: null, seen_at: null }, notice_enabled: true, current_notice_version: RSI_NOTICE_VERSION, notice_due: true };
const DONE = { ...DUE, notice: { version: RSI_NOTICE_VERSION, seen_at: '2026-12-25T01:00:00.000Z' }, notice_due: false };

const EARLY_BRIEF = t.early.brief.replace('{collection}', ko.settings.rsiCollection.title);

const signIn = (role: 'user' | 'admin' | null) => useAppStore.setState({
  authResolved: true, auth: { currentUser: role ? { id: '7', email: 'name@example.com', name: 'a', role } : null, isGuestMode: false },
} as never);
/** 서버처럼 본 것을 기억한다 — 다시 읽으면 바뀐 상태를 준다 */
const open = (state: object | null, over: Routes = {}, options = {}, ui = <RsiNotice />) => mount(frame(ui), {
  [`GET ${PATH}`]: () => (state ? ok(state) : fail(404, 'NOT_FOUND', 'x')),
  [`PUT ${PATH}`]: () => ok({ ...DUE, collecting: false, deleted: 3 }),
  [`POST ${SEEN}`]: () => ok(state = DONE),
  'GET /api/rsi/canary': () => fail(404, 'NOT_FOUND', 'x'),
  ...over,
}, options);
const dialog = (v: View) => v.window.document.querySelector<HTMLElement>('[role="dialog"]');
const button = (v: View, name: string) => [...(dialog(v)?.querySelectorAll('button') ?? [])].find((b) => b.textContent === name);
const writes = (v: View) => v.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path, c.body]);
const shown = (v: View) => v.until(() => dialog(v) !== null, '고지');

test('고지가 뜨면 모으는 것·모으지 않는 것·쓰는 곳·보관 기간·끄는 법을 보이고, "알겠습니다"는 이 글의 판을 본 것으로 적고 닫는다', async () => {
  signIn('user');
  const v = await open(DUE);
  try {
    await shown(v);
    const text = dialog(v)!.textContent!;
    for (const section of [t.collects, t.excludes, t.use, t.keep, t.off]) assert.ok(text.includes(section.title), section.title);
    assert.ok(text.includes('45일 뒤에 지웁니다') && text.includes(t.use.summary) && text.includes(t.start));
    assert.ok(text.includes(EARLY_BRIEF), '시험의 마지막 단계의 지침은 모두에게 적용된다');
    assert.ok(text.includes(`${ko.settings.pageTitle} → ${ko.settings.tabs.general}`) && text.includes(ko.settings.rsiCollection.title));
    assert.ok(!text.includes(t.admin), '관리자에게만 보이는 글');
    await v.click(button(v, t.ok)!);
    await v.until(() => dialog(v) === null, '닫힘');
    assert.deepEqual(writes(v), [['POST', SEEN, { version: RSI_NOTICE_VERSION }]]);
  } finally { await v.cleanup(); }
});

test('"수집 끄기"는 먼저 끄고 나서 본 것으로 적는다. 끄지 못하면 적지 않고 까닭을 보인 채 열려 있다', async () => {
  signIn('user');
  const toasts: string[] = [];
  const release = connectToastHost((toast) => { toasts.push(toast.message); });
  let broken = true;
  const v = await open(DUE, { [`PUT ${PATH}`]: () => (broken ? fail(500, 'INTERNAL', '서버 오류') : ok({ ...DUE, collecting: false, deleted: 1200 })) });
  try {
    await shown(v);
    await v.click(button(v, t.turnOff)!);
    await v.until(() => dialog(v)?.querySelector('[role="alert"]') !== null, '까닭');
    assert.deepEqual(writes(v), [['PUT', PATH, { collecting: false }]]);
    broken = false;
    await v.click(button(v, t.turnOff)!);
    await v.until(() => dialog(v) === null, '닫힘');
    assert.deepEqual(writes(v).slice(1), [['PUT', PATH, { collecting: false }], ['POST', SEEN, { version: RSI_NOTICE_VERSION }]]);
    assert.deepEqual(toasts, [ko.settings.rsiCollection.turnedOff.replace('{count}', '1,200')]);
  } finally { release(); await v.cleanup(); }
});

test('답을 적는 동안에도 초점이 창 안에 남고 다시 보내지 않는다', async () => {
  signIn('user');
  let answer = (_: Response) => {};
  const v = await open(DUE, { [`POST ${SEEN}`]: () => new Promise<Response>((resolve) => { answer = resolve; }) });
  try {
    await shown(v);
    button(v, t.ok)!.focus();
    await v.click(button(v, t.ok)!);
    // 끈 단추는 브라우저가 초점을 문서 맨 앞으로 떨어뜨린다
    assert.ok(v.window.document.activeElement === button(v, t.ok) && dialog(v)!.querySelector(':disabled') === null);
    for (const name of [t.turnOff, t.ok]) { assert.equal(button(v, name)!.getAttribute('aria-disabled'), 'true'); await v.click(button(v, name)!); }
    assert.equal(writes(v).length, 1);
    // 닫으면 실패한 까닭을 볼 창이 없어진다
    await v.press(button(v, t.ok)!, 'Escape');
    await v.click(dialog(v)!.parentElement!);
    assert.ok(dialog(v) !== null, '보내는 동안에는 닫히지 않는다');
    button(v, t.ok)!.focus();
    await act(async () => { answer(fail(500, 'INTERNAL', '서버 오류')); });
    await v.until(() => dialog(v)?.querySelector('[role="alert"]') !== null, '까닭');
    assert.ok(v.window.document.activeElement === button(v, t.ok) && !button(v, t.ok)!.hasAttribute('aria-disabled'));
    await v.press(button(v, t.ok)!, 'Escape');
    assert.ok(dialog(v) === null);
  } finally { await v.cleanup(); }
});

/** 저장을 기다리는 상한을 줄인다 — 되돌리는 함수를 돌려준다 */
function shortDeadline(): () => void {
  const timing = CLIENT_TIMING as { RSI_COLLECTION_SAVE_TIMEOUT_MS: number };
  const before = timing.RSI_COLLECTION_SAVE_TIMEOUT_MS;
  timing.RSI_COLLECTION_SAVE_TIMEOUT_MS = 30;
  return () => { timing.RSI_COLLECTION_SAVE_TIMEOUT_MS = before; };
}
const never = () => new Promise<Response>(() => {});

test('답이 오지 않으면 정한 시간 뒤에 요청을 끊고 다시 시도하라고 알린다 — 창을 닫을 수 있고, 다시 누를 수도 있다', async () => {
  const restore = shortDeadline();
  signIn('user');
  for (const [name, path] of [[t.ok, `POST ${SEEN}`], [t.turnOff, `PUT ${PATH}`]] as const) {
    let stuck = true;
    const v = await open(DUE, { [path]: () => (stuck ? never() : ok(path.startsWith('PUT') ? { ...DUE, collecting: false } : DONE)) });
    try {
      await shown(v);
      await v.click(button(v, name)!);
      await v.until(() => dialog(v)?.querySelector('[role="alert"]')?.textContent === t.failed, `${name} 까닭`);
      assert.ok(!button(v, name)!.hasAttribute('aria-disabled'));
      assert.equal(writes(v).length, 1, '저절로 다시 보내지 않는다');
      stuck = false;
      await v.click(button(v, name)!);
      await v.until(() => dialog(v) === null, `${name} 다시 눌러 닫힘`);
    } finally { await v.cleanup(); }
    const w = await open(DUE, { [path]: never });
    try {
      await shown(w);
      await w.click(button(w, name)!);
      await w.until(() => dialog(w)?.querySelector('[role="alert"]') !== null, `${name} 풀림`);
      await w.press(button(w, name)!, 'Escape');
      assert.ok(dialog(w) === null, `${name} Esc`);
    } finally { await w.cleanup(); }
  }
  restore();
});

test('답을 못 받은 저장이 서버에서는 끝났으면 화면도 그 상태로 맞춘다 — 닫아도 켜져 있다고 남지 않는다', async () => {
  const restore = shortDeadline();
  signIn('user');
  const reads = (v: View) => v.calls.filter((c) => c.method === 'GET' && c.path === PATH).length;
  const on = (v: View) => v.window.document.querySelector<HTMLInputElement>('[role="switch"]')?.checked;
  // 서버는 끄기를 마쳤지만 답이 오지 않는다. 본 것으로는 아직 적지 않아 고지는 남는다
  let server: object = DUE;
  const routes = { [`GET ${PATH}`]: () => ok(server), [`PUT ${PATH}`]: () => { server = { ...DUE, collecting: false }; return never(); } };
  const v = await open(DUE, routes, {}, <><RsiCollectionSetting /><RsiNotice /></>);
  try {
    await shown(v);
    assert.equal(on(v), true);
    await v.click(button(v, t.turnOff)!);
    await v.until(() => dialog(v)?.querySelector('[role="alert"]')?.textContent === t.failed, '까닭');
    await v.press(button(v, t.ok)!, 'Escape');
    assert.ok(dialog(v) === null);
    await v.until(() => on(v) === false, '설정의 스위치가 꺼짐');
  } finally { await v.cleanup(); }
  // 설정의 스위치도 같다
  server = DONE;
  const w = await open(DONE, { ...routes, [`PUT ${PATH}`]: () => { server = { ...DONE, collecting: false }; return never(); } }, {}, <><RsiCollectionSetting /><ConfirmHost /></>);
  try {
    await w.until(() => on(w) === true, '켜짐');
    await w.click(w.window.document.querySelector('[role="switch"]')!);
    const confirm = () => [...w.window.document.querySelectorAll('button')].find((b) => b.textContent === ko.settings.rsiCollection.turnOff);
    await w.until(() => confirm() !== undefined, '확인');
    await w.click(confirm()!);
    await w.until(() => reads(w) >= 2 && on(w) === false, '다시 읽어 꺼짐');
    // 꺼졌는데 바꾸지 못했다고 하지 않는다
    assert.ok(w.text().includes(ko.settings.rsiCollection.offAfterAll) && !w.text().includes(ko.settings.rsiCollection.failed), w.text());
  } finally { await w.cleanup(); }
  // 앞의 다시 읽기가 늦게 와도 그사이 저장한 값을 덮지 않는다
  let old: (r: Response) => void = () => {}, gets = 0;
  const y = await open(DONE, {
    [`GET ${PATH}`]: () => (gets++ === 0 ? ok({ ...DONE, collecting: false }) : new Promise<Response>((r) => { old = r; })),
    [`PUT ${PATH}`]: () => (gets === 1 ? fail(500, 'INTERNAL', 'x') : ok(DONE)),
  }, {}, <RsiCollectionSetting />);
  try {
    await y.until(() => on(y) === false, '꺼짐');
    await y.click(y.window.document.querySelector('[role="switch"]')!);
    await y.until(() => gets === 2 && y.window.document.querySelector('[role="switch"]:not(:disabled, [aria-disabled="true"])') !== null, '다시 읽는 중');
    await y.click(y.window.document.querySelector('[role="switch"]')!);
    await y.until(() => on(y) === true, '켜짐');
    await act(async () => { old(ok({ ...DONE, collecting: false })); await new Promise((r) => setTimeout(r, 30)); });
    assert.equal(on(y), true, '늦은 옛 값');
  } finally { await y.cleanup(); }
  // 판이 바뀌었다는 거절에는 다시 읽지 않는다: 안내가 창과 함께 사라진다
  const x = await open(DUE, { [`POST ${SEEN}`]: () => fail(409, 'RSI_NOTICE_OUTDATED', 'x') });
  try {
    await shown(x);
    const before = reads(x);
    await x.click(button(x, t.ok)!);
    await x.until(() => dialog(x)?.querySelector('[role="alert"]') !== null, '안내');
    assert.equal(reads(x), before);
  } finally { await x.cleanup(); restore(); }
});

test('저장을 마치면 카나리를 다시 읽는 것이 멎어도 설정에서 연 창이 닫히고 스위치도 풀린다', async () => {
  signIn('user');
  let reads = 0;
  const canary = { 'GET /api/rsi/canary': () => (reads++ === 0 ? ok({ opted_in: false, available: true }) : never()) };
  const card = <><RsiCollectionSetting /><RsiCanaryOptIn /></>;
  // 자동으로 뜬 고지는 상태가 바뀌면 사라지지만, 설정에서 연 창은 스스로 닫아야 한다
  const v = await open({ ...DUE, notice_due: false }, canary, {}, card);
  try {
    await v.until(() => v.text().includes(ko.settings.rsiCanary.title), '카나리');
    await readFromSettings(v);
    await v.click(button(v, t.ok)!);
    await v.until(() => dialog(v) === null, '닫힘');
    assert.ok(reads >= 2, '다시 읽기는 했다');
  } finally { await v.cleanup(); }
  reads = 0;
  const w = await open(DONE, { ...canary, [`PUT ${PATH}`]: () => ok({ ...DONE, collecting: true }), [`GET ${PATH}`]: () => ok({ ...DONE, collecting: false }) }, {}, card);
  const collect = () => w.window.document.querySelector<HTMLInputElement>('[role="switch"]')!;
  try {
    await w.until(() => collect() !== null && w.text().includes(ko.settings.rsiCanary.title), '스위치');
    await w.click(collect());
    await w.until(() => reads >= 2 && !collect().matches(':disabled, [aria-disabled="true"]'), '스위치가 풀림');
  } finally { await w.cleanup(); }
});

test('기다리는 상한은 신호를 보지 않는 단계에도 걸리고, 제때 온 답과 오류는 그대로 준다', async () => {
  let signal: AbortSignal | undefined;
  const late = withDeadline(5, (s) => { signal = s; return new Promise(() => {}); });
  await assert.rejects(Promise.race([late, new Promise((_, no) => setTimeout(() => no(new Error('풀리지 않음')), 500))]), /no response/);
  assert.equal(signal!.aborted, true);
  assert.equal(await withDeadline(1000, async (s) => { signal = s; return 7; }), 7);
  await assert.rejects(withDeadline(1000, async () => { throw new Error('거절'); }), /거절/);
  assert.equal(signal!.aborted, false);
});

test('Esc 와 바깥 누르기는 닫기만 하고 적지 않는다 — 다음에 열면 다시 뜬다', async () => {
  signIn('user');
  for (const close of [(v: View) => v.press(dialog(v)!, 'Escape'), (v: View) => v.click(dialog(v)!.parentElement!)]) {
    const v = await open(DUE);
    try {
      await shown(v);
      await close(v);
      assert.ok(dialog(v) === null);
      assert.deepEqual(writes(v), []);
    } finally { await v.cleanup(); }
  }
});

test('초점은 대화상자 안의 글에서 시작한다 — 입력하던 Enter 가 단추를 누르지 않는다. Tab 은 밖으로 나가지 않는다', async () => {
  signIn('user');
  // JSDOM 은 크기를 재지 않아 모든 요소가 보이지 않는 것이 된다 — 보이는 것으로 답한다
  const v = await open(DUE, {}, { beforeRender: (window: View['window']) => { window.Element.prototype.getClientRects = () => [{}] as never; } });
  try {
    await shown(v);
    const doc = v.window.document;
    assert.equal(dialog(v)!.getAttribute('aria-modal'), 'true');
    assert.equal(doc.activeElement?.getAttribute('role'), 'region');
    button(v, t.ok)!.focus();
    await v.press(button(v, t.ok)!, 'Tab');
    assert.ok(dialog(v)!.contains(doc.activeElement) && doc.activeElement !== button(v, t.ok));
  } finally { await v.cleanup(); }
});

test('띄우라고 하지 않거나, 이 화면의 글이 지금 판이 아니거나, 경로가 없으면 뜨지 않는다. 로그인하지 않았으면 묻지도 않는다', async () => {
  signIn('user');
  for (const state of [DONE, { ...DUE, notice_due: false }, { ...DUE, current_notice_version: RSI_NOTICE_VERSION + 1 }, { collecting: true, active: true }, null]) {
    const v = await open(state);
    try {
      await v.settle(30);
      assert.ok(v.calls.some((c) => c.path === PATH) && dialog(v) === null, JSON.stringify(state));
    } finally { await v.cleanup(); }
  }
  signIn(null);
  const v = await open(DUE);
  try {
    await v.settle(30);
    assert.equal(v.calls.length, 0);
    assert.ok(dialog(v) === null);
  } finally { await v.cleanup(); }
});

test('판이 바뀐 뒤에 누르면 새로 고치라고 알리고 열려 있다. 이미 꺼 두었으면 끄는 단추가 없다', async () => {
  signIn('admin');
  const v = await open({ ...DUE, collecting: false }, { [`POST ${SEEN}`]: () => fail(409, 'RSI_NOTICE_OUTDATED', '서버의 말') });
  try {
    await shown(v);
    assert.ok(button(v, t.turnOff) === undefined);
    assert.ok(dialog(v)!.textContent!.includes(t.alreadyOff.replace('{collection}', ko.settings.rsiCollection.title)) && !dialog(v)!.textContent!.includes(t.start));
    assert.ok(dialog(v)!.textContent!.includes(t.admin));
    await v.click(button(v, t.ok)!);
    await v.until(() => dialog(v)!.textContent!.includes(t.outdated), '새로 고치라는 글');
  } finally { await v.cleanup(); }
});

const readFromSettings = async (v: View) => {
  const link = () => [...v.window.document.querySelectorAll('button')].find((b) => b.textContent === ko.settings.rsiCollection.readNotice);
  await v.until(() => link() !== undefined, '전문 단추');
  await v.click(link()!);
  await shown(v);
};

test('서버가 고지를 띄우고 있지 않으면 설정에서 읽기만 한다 — 닫기만 있고, 확인하지 않았다고 알리지 않는다', async () => {
  signIn('user');
  const v = await open({ ...DUE, notice_enabled: false, notice_due: false }, {}, {}, <RsiCollectionSetting />);
  try {
    await readFromSettings(v);
    assert.ok(!v.text().includes(ko.settings.rsiCollection.noticeUnseen));
    assert.deepEqual([...dialog(v)!.querySelectorAll('button')].map((b) => b.textContent), [t.showSummary, t.close]);
    const text = dialog(v)!.textContent!;
    assert.ok(text.includes(t.off.effect) && !text.includes(t.start) && !text.includes(t.off.summary.split('{')[0]!), '없는 단추를 가리키지 않는다');
    await v.click(button(v, t.close)!);
    assert.ok(dialog(v) === null);
    assert.deepEqual(writes(v), []);
  } finally { await v.cleanup(); }
});

test('읽는 사이에 관리자가 고지를 끄면 오류 없이 닫는다 — 끄기는 그대로 된다', async () => {
  signIn('user');
  const toasts: string[] = [];
  const release = connectToastHost((toast) => { toasts.push(String(toast.message)); });
  for (const [name, expected] of [[t.ok, ['POST']], [t.turnOff, ['PUT', 'POST']]] as const) {
    const v = await open(DUE, { [`POST ${SEEN}`]: () => fail(409, 'RSI_NOTICE_OFF', '서버의 말') }, {}, <><RsiCollectionSetting /><RsiNotice /></>);
    try {
      await shown(v);
      await v.click(button(v, name)!);
      await v.until(() => dialog(v) === null, '닫힘');
      assert.ok(!v.text().includes('서버의 말') && !v.text().includes(ko.settings.rsiCollection.noticeUnseen) && v.window.document.querySelector('[role="alert"]') === null);
      assert.deepEqual(writes(v).map(([method]) => method), expected);
      assert.equal(v.window.document.querySelector('[role="switch"]')?.getAttribute('aria-checked') ?? String(v.window.document.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked), String(name === t.ok));
    } finally { await v.cleanup(); }
  }
  release();
  assert.deepEqual(toasts, [ko.settings.rsiCollection.turnedOff.replace('{count}', '3')]);
});

test('고지 위에 다른 대화상자가 열리면 초점은 그쪽에만 갇힌다 — Esc 는 위의 것만 닫고 초점을 고지로 돌려준다', async () => {
  signIn('user');
  const v = await open(DUE, {}, { beforeRender: (window: View['window']) => { window.Element.prototype.getClientRects = () => [{}] as never; } }, <><RsiNotice /><ConfirmHost /></>);
  try {
    await shown(v);
    const doc = v.window.document;
    const dialogs = () => [...doc.querySelectorAll<HTMLElement>('[aria-modal="true"]')];
    let answer: boolean | undefined;
    void confirmDialog({ message: '지울까요?', confirmLabel: '지우기' }).then((yes) => { answer = yes; });
    await v.until(() => dialogs().length === 2, '확인 대화상자');
    const [notice, above] = dialogs() as [HTMLElement, HTMLElement];
    assert.ok(above.contains(doc.activeElement));
    const buttons = [...above.querySelectorAll('button')];
    buttons.at(-1)!.focus();
    await v.press(buttons.at(-1)!, 'Tab');
    assert.ok(above.contains(doc.activeElement) && doc.activeElement !== buttons.at(-1), 'Tab 은 위의 것 안에서 돈다');
    await v.press(doc.activeElement as HTMLElement, 'Escape');
    await v.until(() => dialogs().length === 1, '위의 것만 닫힘');
    assert.equal(answer, false);
    assert.ok(dialogs()[0] === notice && notice.contains(doc.activeElement));
    assert.deepEqual(writes(v), []);
  } finally { await v.cleanup(); }
});

test('설정에서 전문을 다시 본다 — 보기 전에는 모으지 않는다고 알리고, 본 뒤에는 닫기만 있다', async () => {
  signIn('user');
  const c = ko.settings.rsiCollection;
  const card = <><RsiCollectionSetting /><RsiCanaryOptIn /></>;
  const v = await open({ ...DUE, notice_due: false }, { 'GET /api/rsi/canary': () => ok({ opted_in: false, available: false, blocked_by: 'notice_unseen' }) }, {}, card);
  try {
    await readFromSettings(v);
    assert.ok(v.text().includes(c.noticeUnseen));
    await v.until(() => v.text().includes(ko.settings.rsiCanary.noticeUnseen), '참여할 수 없는 까닭');
    const text = () => dialog(v)!.textContent!;
    for (const more of [t.collects.coding, t.excludes.names, t.keep.own, t.keep.shared, t.off.effect, t.early.title]) assert.ok(text().includes(more), more);
    assert.ok(!text().includes(EARLY_BRIEF), '전문에는 더 자세한 글이 있다');
    await v.click(button(v, t.showSummary)!);
    assert.ok(!text().includes(t.keep.own) && text().includes(t.keep.title) && text().includes(EARLY_BRIEF));
    await v.click(button(v, t.ok)!);
    await v.until(() => dialog(v) === null && !v.text().includes(c.noticeUnseen), '본 뒤');
    await readFromSettings(v);
    assert.ok(button(v, t.ok) === undefined && button(v, t.turnOff) === undefined);
    await v.click(button(v, t.close)!);
    assert.ok(dialog(v) === null);
    assert.equal(writes(v).length, 1);
  } finally { await v.cleanup(); }

  const old = await open({ collecting: true, active: true, retention_days: 90 }, {}, {}, card);
  try {
    await old.until(() => old.text().includes(c.title), '설정');
    assert.ok(!old.text().includes(c.readNotice) && !old.text().includes(c.noticeUnseen), '고지를 모르는 서버');
  } finally { await old.cleanup(); }
});

test('다섯 언어 모두 전문까지 빠진 문구나 채우지 못한 자리 없이 그린다', async () => {
  signIn('admin');
  for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de })) {
    const v = await open(DUE, {}, { locale, messages });
    try {
      await shown(v);
      await v.click(button(v, messages.rsiNotice.showFull)!);
      const text = dialog(v)!.textContent!;
      assert.ok(text.includes('45') && text.includes(messages.settings.rsiCanary.title) && text.includes(messages.rsiNotice.admin), locale);
      assert.ok(!/[{}]|rsiNotice\./.test(text), `${locale}: ${/.{20}([{}]|rsiNotice\.).{20}/.exec(text)?.[0]}`);
      // 반응은 화면의 단추 이름으로 부른다
      assert.ok(text.includes(messages.chat.feedbackUp) && text.includes(messages.chat.feedbackDown), locale);
    } finally { await v.cleanup(); }
  }
});

test('글을 쓰는 중이거나 다른 대화상자가 떠 있으면 끝날 때까지 미룬다 — 초점을 빼앗지 않는다. 빈 입력란의 초점은 막지 않는다', async () => {
  signIn('user');
  const v = await open(DUE, {}, {}, <><textarea defaultValue="쓰던 글" autoFocus /><div id="other" /><RsiNotice /></>);
  try {
    const input = v.window.document.querySelector('textarea')!;
    const other = v.window.document.getElementById('other')!;
    const waits = async (why: string) => {
      await v.settle(1100);
      assert.ok(v.calls.some((c) => c.path === PATH) && dialog(v) === null && v.window.document.activeElement === input, why);
    };
    input.focus();
    await waits('글을 쓰는 중');
    other.setAttribute('aria-modal', 'true');
    input.value = '';
    await waits('다른 대화상자');
    other.removeAttribute('aria-modal');
    await shown(v);
    // 뜬 뒤에는 다른 대화상자가 열려도 그대로 있다
    other.setAttribute('aria-modal', 'true');
    await v.settle(1100);
    assert.ok(dialog(v) !== null);
  } finally { await v.cleanup(); }
});

test('고지는 워크스페이스에 걸려 있고, 이 화면의 글의 판은 서버의 지금 판과 같다', () => {
  const source = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
  // 같은 높이의 대화상자는 뒤에 있는 것이 위에 그려진다 — 고지가 떠 있는 동안 열리는 것이 그 아래에 깔리지 않게 맨 앞에 둔다
  assert.match(source('apps/web/app/(workspace)/layout.tsx'), /<RsiNotice \/>[\s\S]*<WorkspaceMain>[\s\S]*<ConfirmHost \/>/);
  assert.equal(Number(/export const RSI_NOTICE_VERSION = (\d+);/.exec(source('apps/api/src/config/rsi.ts'))?.[1]), RSI_NOTICE_VERSION);
});
