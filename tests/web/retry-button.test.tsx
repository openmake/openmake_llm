/**
 * 꺼진 공용 단추와 "다시 시도" 단추 — 꺼진 것은 가리킬 수 있되 눌리지 않고, 다시 시도를 누르면 오류 안내와 함께 단추가 사라져도 초점이 읽던 자리에 남는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import React, { act, useState } from 'react';
import { mount, type View } from './install-harness';
import { Button } from '../../apps/web/components/ui/primitives';
import { RetryButton } from '../../apps/web/components/ui/retry-button';

const button = (v: View, id = 'b') => v.window.document.querySelector<HTMLButtonElement>(`#${id}`)!;
const press = (el: HTMLElement) => act(async () => { el.focus(); el.click(); });
const classes = (el: Element) => el.className.split(' ');
/** 화면 파일 모두 */
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (/^(?:node_modules|\.next)$/.test(e.name) ? [] : files(join(dir, e.name))) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []);

test('꺼진 공용 단추 — 가리킬 수 있고(cursor 가 보인다) 가리킬 때의 색은 없다. 켜지면 돌아온다', async () => {
  const at = (off: object) => <Button id="b" variant="outline" className="text-danger hover:bg-danger-soft" {...off}>글</Button>;
  const v = await mount(at({}));
  try {
    assert.ok(classes(button(v)).includes('hover:bg-danger-soft'));
    for (const off of [{ disabled: true }, { 'aria-disabled': true }, { 'aria-disabled': 'true' }]) {
      await v.rerender(at(off));
      assert.deepEqual(classes(button(v)).filter((c) => /pointer-events|^(?:hover|active):/.test(c)), [], JSON.stringify(off));
      assert.ok(classes(button(v)).includes('text-danger'));
    }
    await v.rerender(at({ 'aria-disabled': false }));
    assert.ok(classes(button(v)).includes('hover:bg-danger-soft'));
  } finally { await v.cleanup(); }
  const css = readFileSync(resolve(process.cwd(), 'apps/web/app/globals.css'), 'utf8');
  assert.match(css, /:disabled,\s*\[aria-disabled="true"\]\s*\{\s*cursor: not-allowed;/);
});

test('꺼진 공용 단추는 눌리지 않는다 — aria-disabled 는 폼도 보내지 않는다', async () => {
  let pressed = 0, sent = 0;
  const at = (off: object) => (
    <form onSubmit={(e) => { e.preventDefault(); sent++; }}>
      <Button id="b" type="submit" onClick={() => { pressed++; }} {...off}>보내기</Button>
    </form>
  );
  const v = await mount(at({ disabled: true }));
  try {
    await press(button(v));
    await v.rerender(at({ 'aria-disabled': true }));
    await press(button(v));
    assert.deepEqual([pressed, sent], [0, 0]);
    assert.ok(v.window.document.activeElement === button(v), 'aria-disabled 는 초점을 받는다');
    await v.rerender(at({}));
    await press(button(v));
    assert.deepEqual([pressed, sent], [1, 1]);
  } finally { await v.cleanup(); }
});

/** 오류 → (다시 시도) → 읽는 중 → 내용. 화면마다 있는 모양 그대로다 */
let finish: () => void = () => undefined;
function Screen({ plain }: { plain?: boolean }) {
  const [state, setState] = useState<'failed' | 'loading' | 'ready'>('failed');
  finish = () => setState('ready');
  return (
    <div id="page">
      <input id="other" />
      <div id="card">
        {state === 'failed' && <div role="alert" id="box"><p>못 읽었다 <RetryButton plain={plain} id="b" onClick={() => setState('loading')}>다시 시도</RetryButton></p></div>}
        {state === 'loading' && <p>읽는 중</p>}
        {state === 'ready' && <p>내용</p>}
      </div>
    </div>
  );
}

for (const plain of [false, true]) {
  test(`다시 시도를 누르면 단추가 사라져도 가장 가까운 남은 자리에 초점이 남는다 — ${plain ? '글 속의 단추' : '공용 단추'}`, async () => {
    const v = await mount(<Screen plain={plain} />);
    try {
      await press(button(v));
      assert.ok(button(v) === null);
      assert.equal(v.window.document.activeElement?.id, 'card');
      await act(async () => { finish(); });
      assert.equal(v.window.document.activeElement?.id, 'card');
    } finally { await v.cleanup(); }
  });
}

test('누르지 않았거나 초점을 다른 데로 옮겼으면 끌어오지 않는다', async () => {
  for (const setUp of [async () => undefined, async (v: View) => {
    await act(async () => { button(v).focus(); });
    await act(async () => { v.window.document.querySelector<HTMLElement>('#other')!.focus(); });
  }]) {
    const v = await mount(<Screen />);
    try {
      await setUp(v);
      const before = v.window.document.activeElement?.id;
      await act(async () => { finish(); });
      assert.ok(button(v) === null);
      assert.equal(v.window.document.activeElement?.id, before);
    } finally { await v.cleanup(); }
  }
});

test('다시 읽는 동안 꺼져도 초점이 단추에 남고, 그사이 눌러도 다시 보내지 않는다', async () => {
  for (const plain of [false, true]) {
    let sent = 0;
    const at = (busy: boolean) => <div><RetryButton plain={plain} id="b" disabled={busy} onClick={() => { sent++; }}>다시 시도</RetryButton></div>;
    const v = await mount(at(false));
    try {
      await press(button(v));
      await v.rerender(at(true));
      assert.deepEqual([button(v).disabled, button(v).getAttribute('aria-disabled')], [false, 'true']);
      assert.ok(v.window.document.activeElement === button(v));
      await press(button(v));
      assert.equal(sent, 1);
    } finally { await v.cleanup(); }
  }
});

test('모양을 직접 입힌 단추도 꺼지면 공용 단추처럼 가리킬 수 있고 가리킬 때의 색은 없다', async () => {
  const at = (off: object) => <div><RetryButton plain id="b" className="text-muted hover:text-accent aria-disabled:opacity-50" {...off}>다시 시도</RetryButton></div>;
  const v = await mount(at({}));
  try {
    assert.ok(classes(button(v)).includes('hover:text-accent'));
    for (const off of [{ disabled: true }, { 'aria-disabled': true }]) {
      await v.rerender(at(off));
      assert.deepEqual(classes(button(v)), ['text-muted', 'aria-disabled:opacity-50'], JSON.stringify(off));
    }
  } finally { await v.cleanup(); }
});

test('꺼진 단추를 가리킬 수 없게 하는 화면이 없다 — 가리킬 수 없으면 꺼진 커서가 보이지 않는다', () => {
  const web = resolve(process.cwd(), 'apps/web');
  assert.deepEqual(files(web).filter((f) => /(?:^|[\s"'`])(?:aria-)?disabled:pointer-events-none/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(web.length + 1)), []);
});

test('화면의 "다시 시도" 는 모두 이 단추를 쓴다', () => {
  const web = resolve(process.cwd(), 'apps/web');
  const plainRetry = /<(?:button|Button)\b(?:(?!<\/(?:button|Button)>)[\s\S])*?\{\w+\("(?:[\w.]+\.)?retry(?:Title)?"\)\}\s*<\/(?:button|Button)>/;
  assert.ok(plainRetry.test('<Button size="sm" onClick={() => void load()}>{t("retry")}</Button>'));
  assert.deepEqual(files(web).filter((f) => plainRetry.test(readFileSync(f, 'utf8'))), []);
});
