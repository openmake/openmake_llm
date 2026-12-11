/**
 * 키보드 포커스 링(시안 v2 2 + 2, 토큰 --focus-ring) — globals.css 의 전역 `:focus-visible` 규칙.
 * - 제 포커스 표시가 있는 요소는 건너뛴다: 실제 Astryx 컴포넌트가 그리는 포커스 가능 요소 전부, 사이드바 행(FOCUS_RING),
 *   가상 요소 링 · 테두리 강조 유틸리티, 글자 입력, 메뉴 항목, tabindex=-1 — 겹친 링이 생기지 않는다.
 * - 평범한 단추 · 링크 · 체크박스 · summary · tabindex=0 영역은 링을 받는다.
 * - Astryx 는 같은 2 + 2 를 외곽선으로 그린다: 틈 2px, 색은 --focus-ring 의 링 색과 같다(라이트 · 다크).
 * - 링 · Astryx 외곽선은 바탕 토큰(--bg · --surface · --surface-2 · --surface-3 · --canvas) 위에서 WCAG 1.4.11 의
 *   3:1 이상이다 — 반투명 색은 그 바탕에 겹친 색으로 잰다(브라우저처럼 sRGB 값으로 섞는다).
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

/** 줄 머리의 `selector {` 블록(같은 선택자가 여럿이면 합친다)의 사용자 정의 속성 */
function vars(selector: string): Map<string, string> {
  const out = new Map<string, string>();
  const head = `\n${selector} {\n`;
  let at = css.indexOf(head);
  assert.ok(at >= 0, `${selector} 블록 없음`);
  while (at >= 0) {
    const open = at + head.length - 1;
    const body = css.slice(open + 1, css.indexOf('\n}', open)).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const part of body.split(';')) {
      const m = part.match(/^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/);
      if (m) out.set(m[1], m[2].replace(/\s+/g, ' '));
    }
    at = css.indexOf(head, open);
  }
  return out;
}

const ASTRYX = 'html[data-astryx-theme="neutral"]';
/** 테마별 토큰 — 다크는 :root 위에 [data-theme="dark"] 를 덮는다(<html> 에 둘 다 걸린다) */
const THEMES = {
  라이트: { tokens: vars(':root'), astryx: vars(ASTRYX) },
  다크: {
    tokens: new Map([...vars(':root'), ...vars('[data-theme="dark"]')]),
    astryx: new Map([...vars(ASTRYX), ...vars(`${ASTRYX}[data-theme="dark"]`)]),
  },
};
/** 링이 놓일 수 있는 바탕 토큰 */
const BACKGROUNDS = ['--bg', '--surface', '--surface-2', '--surface-3', '--canvas'];
const MIN_NON_TEXT_CONTRAST = 3; // WCAG 1.4.11

type Rgba = [number, number, number, number];

/** `var(--x)` 를 그 테마의 토큰 값으로 끝까지 푼 뒤 색으로 읽는다(#rgb · #rrggbb · rgb() · rgba()) */
function color(value: string, tokens: Map<string, string>): Rgba {
  let v = value.trim();
  for (let ref = v.match(/^var\((--[\w-]+)\)$/); ref; ref = v.match(/^var\((--[\w-]+)\)$/)) {
    assert.ok(tokens.has(ref[1]), `${ref[1]} 토큰 없음`);
    v = tokens.get(ref[1])!.trim();
  }
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as Rgba;
  }
  const fn = v.match(/^rgba?\(([^)]*)\)$/);
  assert.ok(fn, `색으로 읽을 수 없다: ${value} → ${v}`);
  const [r, g, b, a = 1] = fn[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return [r, g, b, a];
}

/** box-shadow 값의 층(괄호 안 쉼표는 나누지 않는다)과 각 층의 색 */
function shadowColors(value: string): string[] {
  const layers: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') depth++;
    else if (value[i] === ')') depth--;
    else if (value[i] === ',' && depth === 0) {
      layers.push(value.slice(start, i));
      start = i + 1;
    }
  }
  layers.push(value.slice(start));
  return layers.map((layer) => layer.trim().replace(/^(?:-?[\d.]+(?:px)?\s+){4}/, ''));
}

/** 반투명 색을 불투명 바탕에 겹친 색(sRGB 값으로 섞는다 — 브라우저 합성과 같다) */
const over = ([r, g, b, a]: Rgba, bg: Rgba): Rgba => [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a), 1];
const luminance = ([r, g, b]: Rgba) => {
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const contrast = (x: Rgba, y: Rgba) => {
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
};

test('Astryx 외곽선은 같은 2 + 2 — 틈 2px, 색은 --focus-ring 의 링 색(라이트 · 다크)', () => {
  assert.equal(THEMES.라이트.astryx.get('--focus-outline-offset'), '2px');
  for (const [theme, { tokens, astryx }] of Object.entries(THEMES)) {
    const ring = color(shadowColors(tokens.get('--focus-ring')!).at(-1)!, tokens);
    assert.ok(astryx.has('--focus-outline-color'), `${theme}: --focus-outline-color 없음`);
    assert.deepEqual(color(astryx.get('--focus-outline-color')!, tokens), ring, `${theme}: Astryx 외곽선 색 ≠ 링 색`);
  }
});

test('포커스 링 · Astryx 외곽선은 바탕 토큰 위에서 3:1 이상이다(WCAG 1.4.11, 라이트 · 다크)', () => {
  // 공식 확인 — 검정 / 흰색 21:1
  assert.equal(contrast([0, 0, 0, 1], [255, 255, 255, 1]).toFixed(1), '21.0');
  const short: string[] = [];
  const check = (label: string, ratio: number) => {
    if (ratio < MIN_NON_TEXT_CONTRAST) short.push(`${label} ${ratio.toFixed(2)}:1`);
  };
  for (const [theme, { tokens, astryx }] of Object.entries(THEMES)) {
    const layers = shadowColors(tokens.get('--focus-ring')!);
    assert.equal(layers.length, 2, `${theme}: --focus-ring 은 틈 + 링 두 층`);
    const gap = color(layers[0], tokens);
    const ring = color(layers[1], tokens);
    const outline = color(astryx.get('--focus-outline-color')!, tokens);
    assert.equal(gap[3], 1, `${theme}: 틈은 불투명 바탕색`);
    for (const name of BACKGROUNDS) {
      const bg = color(tokens.get(name)!, tokens);
      assert.equal(bg[3], 1, `${theme} ${name} 는 불투명`);
      const ringOnBg = over(ring, bg);
      check(`${theme} 링 / ${name}`, contrast(ringOnBg, bg)); // 링 바깥 — 바탕
      check(`${theme} 링 / 틈(${name} 위)`, contrast(ringOnBg, gap)); // 링 안쪽 — 2px 틈
      check(`${theme} Astryx 외곽선 / ${name}`, contrast(over(outline, bg), bg)); // 외곽선의 틈은 투명 — 양쪽 모두 바탕
    }
  }
  assert.deepEqual(short, [], `3:1 미달: ${short.join(' · ')}`);
});
