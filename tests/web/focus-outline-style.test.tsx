/**
 * 키보드 포커스 외곽선이 실제로 그려지는가 — 시안 v2 는 모든 포커스에 2 + 2 링(`.x-app :focus-visible`, assets/v2/app.css)을 그린다.
 *
 * Tailwind v4 의 `outline-none` 은 `--tw-outline-style: none` 을 두고, `outline`·`outline-2` 는
 * `outline-style: var(--tw-outline-style)` 이라 같은 요소에 함께 쓰면 포커스 때도 선이 없다(모양 none).
 * 이런 요소는 전역 링(globals.css `:focus-visible:not(...)`)에서도 빠지므로 포커스가 아예 보이지 않았다 —
 * 사이드바의 모든 행(FOCUS_RING)과 토스트의 동작 단추(되돌리기).
 * 고침: 포커스 때 `outline-solid`(변수와 모양을 함께 solid 로)를 둔다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import React, { act } from 'react';
import { ToastHost } from '../../apps/web/components/toast-host';
import { FOCUS_RING } from '../../apps/web/components/sidebar/styles';
import { notify } from '../../apps/web/lib/toast';
import { mount } from './install-harness';

/** 포커스 외곽선을 바라는데(outline-2·색·offset) 바탕에 outline-none 이 있고, 모양을 되살리는 클래스가 없다 */
function hidesFocusOutline(classes: string): boolean {
  const tokens = classes.split(/\s+/).filter(Boolean);
  const resetsStyle = tokens.includes('outline-none');
  const wantsFocusOutline = tokens.some((t) => /^focus-visible:-?outline(?:-(?:\d+|accent|current|offset-\S+|\[.+\]))?$/.test(t));
  const restoresStyle = tokens.some((t) => /^focus-visible:outline-(?:solid|dashed|dotted|double)$/.test(t));
  return resetsStyle && wantsFocusOutline && !restoresStyle;
}

test('판정 — outline-none 위의 focus-visible:outline 은 선이 없고, outline-solid 를 더하면 그려진다', () => {
  assert.equal(hidesFocusOutline('outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent'), true);
  assert.equal(hidesFocusOutline('outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent'), false);
  // outline-none 이 없으면 --tw-outline-style 의 처음 값(solid)이라 그려진다
  assert.equal(hidesFocusOutline('focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent'), false);
  // 가상 요소에 링을 그리는 요소는 외곽선을 바라지 않는다
  assert.equal(hidesFocusOutline('after:absolute focus-visible:outline-none focus-visible:after:ring-2'), false);
});

test('사이드바 행(FOCUS_RING) — 포커스 외곽선이 그려진다', () => {
  assert.equal(hidesFocusOutline(FOCUS_RING), false, FOCUS_RING);
});

test('토스트 동작 단추(되돌리기) — 포커스 외곽선이 그려진다', async () => {
  const v = await mount(<ToastHost />);
  try {
    await act(async () => { notify({ message: '대화를 옮겼습니다', action: { label: '되돌리기', onAction() {} } }); });
    const find = () => [...v.window.document.querySelectorAll('button')].find((b) => b.textContent === '되돌리기');
    await v.until(() => !!find(), '되돌리기 단추');
    const button = find()!;
    assert.equal(hidesFocusOutline(button.className), false, button.className);
  } finally {
    await v.cleanup();
  }
});

test('웹 소스 전체 — 한 클래스 문자열 안에 outline-none 과 모양 없는 focus-visible:outline 을 함께 두지 않는다', () => {
  const root = join(process.cwd(), 'apps/web');
  const skip = new Set(['node_modules', '.next', 'public']);
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (skip.has(name)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(tsx?|jsx?)$/.test(name)) files.push(path);
    }
  };
  for (const dir of ['app', 'components', 'addons', 'lib']) walk(join(root, dir));
  assert.ok(files.length > 50, `소스를 못 찾음(${files.length})`);
  const offenders: string[] = [];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g)) {
      const literal = m[1] ?? m[2] ?? m[3] ?? '';
      if (literal.includes('outline-none') && hidesFocusOutline(literal)) offenders.push(`${relative(root, file)}: ${literal.trim().slice(0, 120)}`);
    }
  }
  assert.deepEqual(offenders, []);
});
