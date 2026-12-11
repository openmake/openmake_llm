/**
 * 키보드 포커스 링(시안 v2 2 + 2, 토큰 --focus-ring) — globals.css 의 전역 `:focus-visible` 규칙.
 * - 제 포커스 표시가 있는 요소는 건너뛴다: 실제 Astryx 컴포넌트가 그리는 포커스 가능 요소 전부, 사이드바 행(FOCUS_RING),
 *   가상 요소 링 · 테두리 강조 유틸리티, 글자 입력, 메뉴 항목, tabindex=-1 — 겹친 링이 생기지 않는다.
 * - 평범한 단추 · 링크 · 체크박스 · summary · tabindex=0 영역은 링을 받는다.
 * - Astryx 는 같은 2 + 2 를 외곽선으로 그린다: 틈 2px, 색은 --focus-ring 의 링 색과 같다(라이트 · 다크).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Link } from '@astryxdesign/core/Link';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { TextInput } from '@astryxdesign/core/TextInput';
import { FOCUS_RING } from '../../apps/web/components/sidebar/styles';

const css = readFileSync(join(process.cwd(), 'apps/web/app/globals.css'), 'utf8');

/** `:focus-visible:not(:where(…))` 규칙의 제외 목록과 본문 */
function focusRule(): { exclude: string; body: string } {
  const start = css.indexOf('\n:focus-visible:not(');
  assert.ok(start >= 0, '전역 :focus-visible 규칙 없음');
  const open = css.indexOf(':where(', start) + ':where('.length;
  let depth = 1;
  let i = open;
  for (; depth > 0; i++) {
    if (css[i] === '(') depth++;
    else if (css[i] === ')') depth--;
  }
  const exclude = css.slice(open, i - 1).replace(/\s+/g, ' ').trim();
  const bodyStart = css.indexOf('{', i);
  return { exclude, body: css.slice(bodyStart + 1, css.indexOf('}', bodyStart)) };
}

const { exclude: EXCLUDE, body: BODY } = focusRule();
const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex], [role="combobox"]';

const dom = (html: string) => new JSDOM(`<body>${html}</body>`).window.document;

test('전역 규칙은 토큰 2 + 2 를 box-shadow 로, 강제 색상 모드용 투명 외곽선과 함께 그린다', () => {
  assert.match(BODY, /box-shadow:\s*var\(--focus-ring\)/);
  assert.match(BODY, /outline:\s*2px solid transparent/);
  assert.equal(/border-radius/.test(BODY), false, '반경은 요소의 것을 따른다');
});

test('Astryx 가 그리는 포커스 가능 요소는 전부 건너뛴다 — 링이 겹치지 않는다', () => {
  const noop = () => {};
  const items: [string, React.ReactElement][] = [
    ['Button', <Button label="버튼" />],
    ['Link', <Link href="/x">링크</Link>],
    ['Switch', <Switch label="스위치" value={false} onChange={noop} />],
    ['TextInput', <TextInput label="입력" value="" onChange={noop} />],
    ['Selector', <Selector label="선택" options={[{ value: 'a', label: 'A' }]} value="a" onChange={noop} />],
    ['SegmentedControl', (
      <SegmentedControl label="세그" value="a" onChange={noop}>
        <SegmentedControlItem value="a" label="A" />
        <SegmentedControlItem value="b" label="B" />
      </SegmentedControl>
    )],
    ['TabList', <TabList value="a" onChange={noop}><Tab value="a" label="A" /><Tab value="b" label="B" /></TabList>],
    ['DropdownMenu', <DropdownMenu button={{ label: '메뉴' }} items={[{ label: '항목', onClick: noop }]} />],
    ['MoreMenu', <MoreMenu label="더 보기" items={[{ label: '항목', onClick: noop }]} />],
  ];
  for (const [name, element] of items) {
    const doc = dom(renderToStaticMarkup(element));
    const focusables = [...doc.querySelectorAll(FOCUSABLE)].filter((el) => el.getAttribute('type') !== 'hidden');
    assert.ok(focusables.length > 0, `${name}: 포커스 가능 요소 없음`);
    for (const el of focusables) assert.ok(el.matches(EXCLUDE), `${name}: ${el.outerHTML.slice(0, 160)} 에 전역 링이 겹친다`);
  }
});

test('제 포커스 표시가 있는 앱 요소는 건너뛰고, 평범한 요소는 링을 받는다', () => {
  const doc = dom(`
    <a id="row" href="/" class="${FOCUS_RING}">행</a>
    <button id="after" class="after:absolute focus-visible:outline-none focus-visible:after:ring-2">가상 요소 링</button>
    <button id="ring" class="focus:ring-2 focus:ring-[var(--accent-ring)]">링 유틸리티</button>
    <input id="text" class="focus:border-accent" />
    <input id="search" type="search" />
    <textarea id="area"></textarea>
    <div id="menuitem" role="menuitem" tabindex="0" class="outline-none focus-visible:bg-surface-2">메뉴 항목</div>
    <div id="panel" role="dialog" tabindex="-1">패널</div>
    <button id="plain" class="rounded-md hover:bg-surface-2">평범한 단추</button>
    <button id="reveal" class="opacity-0 focus-visible:opacity-100">포커스에 보이는 단추</button>
    <a id="link" href="/x">링크</a>
    <input id="check" type="checkbox" />
    <details><summary id="summary">펼치기</summary></details>
    <pre id="scroll" tabindex="0">코드</pre>
  `);
  for (const id of ['row', 'after', 'ring', 'text', 'search', 'area', 'menuitem', 'panel']) {
    assert.ok(doc.getElementById(id)!.matches(EXCLUDE), `${id} 는 제 표시가 있다`);
  }
  for (const id of ['plain', 'reveal', 'link', 'check', 'summary', 'scroll']) {
    assert.equal(doc.getElementById(id)!.matches(EXCLUDE), false, `${id} 는 전역 링을 받는다`);
  }
});

test('Astryx 외곽선은 같은 2 + 2 — 틈 2px, 색은 --focus-ring 의 링 색(라이트 · 다크)', () => {
  const block = (selector: string) => {
    const at = css.indexOf(`\n${selector} {\n`);
    assert.ok(at >= 0, `${selector} 블록 없음`);
    return css.slice(at, css.indexOf('\n}', at));
  };
  const ringColor = (selector: string) => block(selector).match(/--focus-ring:[^;]*4px (rgba\([^)]*\))/)?.[1];
  const outline = (selector: string, name: string) => block(selector).match(new RegExp(`${name}:\\s*([^;]+);`))?.[1];
  const light = ringColor(':root');
  const darkColor = ringColor('[data-theme="dark"]');
  assert.ok(light && darkColor);
  assert.equal(outline('html[data-astryx-theme="neutral"]', '--focus-outline-offset'), '2px');
  assert.equal(outline('html[data-astryx-theme="neutral"]', '--focus-outline-color'), light);
  assert.equal(outline('html[data-astryx-theme="neutral"][data-theme="dark"]', '--focus-outline-color'), darkColor);
});
