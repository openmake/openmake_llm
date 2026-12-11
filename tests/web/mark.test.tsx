/**
 * 브랜드 마크 `<Mark kind state once size />`(디자인 시안 v2 `assets/marks.js` 의 React 판)가 혼자 렌더된다.
 * - kind 4종 × state 4종이 각자의 클래스(`om-<kind>`·`st-<state>`)와 상태 모션 클래스를 가진다.
 * - 반복 모션은 생성 중(thinking)에만 — idle 은 기본으로 아무 모션도 없고 `blink` 를 줘야 깜빡인다.
 * - 한 화면에 여럿 그려도 그라디언트·마스크 id 가 겹치지 않고, `url(#…)` 참조는 자기 SVG 안의 id 를 가리킨다.
 * - 기본은 장식(aria-hidden), `label` 을 주면 role="img" + aria-label.
 * - 렌더에 쓰인 `om-*` 클래스는 모두 globals.css 에 규칙이 있다(색·모션이 CSS 에서 빠지지 않게).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { Mark, type MarkProps } from '../../apps/web/components/brand/mark';
import { MARK_KINDS, MARK_STATES, type MarkKind } from '../../apps/web/lib/brand-mark';

const render = (node: React.ReactElement) => new JSDOM(`<body>${renderToStaticMarkup(node)}</body>`).window.document;
const one = (props: MarkProps = {}) => render(<Mark {...props} />).querySelector('svg')!;
const has = (svg: Element, cls: string) => svg.querySelector(`.${cls}`) !== null;

/** 반복(무한) 모션 클래스 — once 를 주지 않은 완료·되묻기 모션도 반복이라 함께 센다 */
const LOOPING = ['om-spin', 'om-spin-fast', 'om-spin-rev', 'om-halo', 'om-breath', 'om-look', 'om-blink'];

test('kind 4종 × state 4종이 각자의 클래스 · viewBox · 크기로 렌더된다', () => {
  for (const kind of MARK_KINDS) {
    for (const state of MARK_STATES) {
      const svg = one({ kind, state, size: 40 });
      assert.ok(svg, `${kind}/${state} svg 없음`);
      for (const cls of ['om', `om-${kind}`, `st-${state}`]) assert.ok(svg.classList.contains(cls), `${kind}/${state}: ${cls} 없음`);
      assert.equal(svg.getAttribute('viewBox'), '0 0 100 100');
      assert.equal(svg.getAttribute('width'), '40');
      assert.equal(svg.getAttribute('height'), '40');
      assert.ok(svg.querySelectorAll('circle,path,rect,ellipse').length > 3, `${kind}/${state}: 도형이 비었다`);
    }
  }
});

test('기본값은 ① 코어 · idle · 28px', () => {
  const svg = one();
  assert.ok(svg.classList.contains('om-core'));
  assert.ok(svg.classList.contains('st-idle'));
  assert.equal(svg.getAttribute('width'), '28');
});

test('idle 은 기본으로 모션이 없고, blink 를 줘야 눈이 깜빡인다(눈이 없는 로고는 그대로)', () => {
  for (const kind of MARK_KINDS) {
    const idle = one({ kind });
    for (const cls of LOOPING) assert.equal(has(idle, cls), false, `${kind} idle 에 ${cls}`);
    assert.equal(has(one({ kind, blink: true }), 'om-blink'), kind !== 'logo', `${kind} blink`);
    // blink 는 idle 전용 — 생성 중에는 둘러보기(look)가 대신한다
    assert.equal(has(one({ kind, state: 'thinking', blink: true }), 'om-blink'), false, `${kind} thinking blink`);
  }
});

test('생성 중(thinking)에는 회전 · 숨/후광 모션이 붙는다', () => {
  const expected: Record<MarkKind, string[]> = {
    logo: ['om-spin', 'om-halo', 'om-breath'],
    core: ['om-spin', 'om-halo', 'om-breath', 'om-look'],
    gear: ['om-spin', 'om-halo', 'om-look'],
    orbit: ['om-spin-rev', 'om-spin-fast', 'om-breath', 'om-look'],
  };
  for (const kind of MARK_KINDS) {
    const svg = one({ kind, state: 'thinking' });
    for (const cls of expected[kind]) assert.ok(has(svg, cls), `${kind} thinking: ${cls} 없음`);
  }
});

test('완료(done)는 파동 · 튀기 · 링 닫힘이고, once 면 한 번만 재생한다', () => {
  const expected: Record<MarkKind, string[]> = {
    logo: ['om-ping'],
    core: ['om-ping'],
    gear: ['om-bounce'],
    orbit: ['om-ping', 'om-close'],
  };
  for (const kind of MARK_KINDS) {
    const loop = one({ kind, state: 'done' });
    const once = one({ kind, state: 'done', once: true });
    for (const cls of expected[kind]) {
      assert.ok(has(loop, cls), `${kind} done: ${cls} 없음`);
      assert.ok(once.querySelector(`.${cls}.om-once`), `${kind} done once: ${cls} 에 om-once 없음`);
    }
    assert.equal(has(loop, 'om-once'), false, `${kind} done: once 없이 om-once`);
    for (const cls of LOOPING) assert.equal(has(once, cls), false, `${kind} done 에 ${cls}`);
  }
});

test('still 이면 완료·되묻기 모션 없이 표정만 — 다시 연 대화처럼 이미 끝난 것을 보일 때(once 보다 우선)', () => {
  const MOTION = ['om-ping', 'om-bounce', 'om-close', 'om-wobble', 'om-once'];
  for (const kind of MARK_KINDS) {
    for (const state of ['done', 'ask'] as const) {
      for (const once of [false, true]) {
        const svg = one({ kind, state, once, still: true });
        assert.ok(svg.classList.contains(`st-${state}`));
        for (const cls of [...MOTION, ...LOOPING]) assert.equal(has(svg, cls), false, `${kind} ${state} still(once=${once}): ${cls}`);
      }
    }
  }
  // 표정은 그대로 — 완료 눈(곡선)과 닫힌 링
  assert.ok(one({ kind: 'core', state: 'done', still: true }).querySelector('.om-eye-line'));
  assert.equal(one({ kind: 'orbit', state: 'done', still: true }).querySelector('.om-orbit-ring')!.getAttribute('stroke-dasharray'), one({ kind: 'orbit', state: 'done' }).querySelector('.om-orbit-ring')!.getAttribute('stroke-dasharray'));
});

test('되묻기(ask)는 기울기 · 흔들림 · 코어 이동으로 구분된다', () => {
  assert.ok(has(one({ kind: 'core', state: 'ask' }), 'om-tilt'));
  assert.ok(has(one({ kind: 'gear', state: 'ask' }), 'om-tilt'));
  assert.ok(has(one({ kind: 'logo', state: 'ask' }), 'om-wobble'));
  assert.ok(one({ kind: 'logo', state: 'ask', once: true }).querySelector('.om-wobble.om-once'));
  const orbit = one({ kind: 'orbit', state: 'ask' });
  assert.ok(orbit.querySelector('g[transform^="translate("]'), 'orbit ask: 코어 이동 없음');
  assert.equal(orbit.querySelector('.om-orbit-ring')!.getAttribute('transform'), 'rotate(205 50 50)');
  for (const kind of MARK_KINDS) {
    for (const cls of LOOPING) assert.equal(has(one({ kind, state: 'ask' }), cls), false, `${kind} ask 에 ${cls}`);
  }
});

test('한 화면의 여러 마크도 id 가 겹치지 않고, url(#…) 참조는 자기 SVG 의 id 를 가리킨다', () => {
  const doc = render(
    <div>
      {MARK_KINDS.flatMap((kind) => MARK_STATES.map((state) => <Mark key={`${kind}-${state}`} kind={kind} state={state} />))}
      <Mark />
      <Mark />
    </div>,
  );
  const svgs = [...doc.querySelectorAll('svg')];
  assert.equal(svgs.length, MARK_KINDS.length * MARK_STATES.length + 2);
  const ids = [...doc.querySelectorAll('[id]')].map((el) => el.id);
  assert.equal(new Set(ids).size, ids.length, `겹치는 id: ${ids.filter((id, i) => ids.indexOf(id) !== i).join(', ')}`);
  for (const svg of svgs) {
    assert.ok(svg.querySelector(':scope > defs'), 'SVG 마다 자기 <defs> 가 있다');
    const own = new Set([...svg.querySelectorAll('[id]')].map((el) => el.id));
    for (const el of svg.querySelectorAll('*')) {
      for (const attr of ['fill', 'stroke', 'mask']) {
        const ref = el.getAttribute(attr)?.match(/^url\(#(.+)\)$/)?.[1];
        if (ref) assert.ok(own.has(ref), `${attr}="url(#${ref})" 가 다른 SVG 를 가리킨다`);
      }
    }
  }
});

test('기본은 장식(aria-hidden) · label 을 주면 이미지로 읽힌다', () => {
  const deco = one();
  assert.equal(deco.getAttribute('aria-hidden'), 'true');
  assert.equal(deco.getAttribute('focusable'), 'false');
  assert.equal(deco.hasAttribute('role'), false);
  assert.equal(deco.hasAttribute('aria-label'), false);

  const img = one({ label: 'OpenMake' });
  assert.equal(img.getAttribute('role'), 'img');
  assert.equal(img.getAttribute('aria-label'), 'OpenMake');
  assert.equal(img.hasAttribute('aria-hidden'), false);
});

test('className 은 기본 클래스 뒤에 붙는다', () => {
  const svg = one({ className: 'h-7 w-7' });
  assert.ok(svg.classList.contains('om'));
  assert.ok(svg.classList.contains('h-7'));
});

test('렌더에 쓰인 om-* 클래스는 모두 globals.css 에 규칙이 있다', () => {
  const css = readFileSync(join(process.cwd(), 'apps/web/app/globals.css'), 'utf8');
  const used = new Set<string>();
  for (const kind of MARK_KINDS) {
    for (const state of MARK_STATES) {
      for (const flags of [{}, { once: true }, { blink: true }]) {
        for (const el of one({ kind, state, ...flags }).querySelectorAll('[class]')) {
          for (const cls of el.getAttribute('class')!.split(/\s+/)) if (cls.startsWith('om-')) used.add(cls);
        }
      }
    }
  }
  assert.ok(used.size > 10);
  for (const cls of used) assert.match(css, new RegExp(`\\.om \\.${cls}\\b[^-]`), `${cls} 규칙 없음`);
  // 모션 클래스는 같은 이름의 키프레임을 쓴다(om-spin-fast·om-spin-rev 는 om-spin 을 다른 속도로)
  for (const name of ['om-spin', 'om-blink', 'om-look', 'om-halo', 'om-breath', 'om-ping', 'om-wobble', 'om-bounce', 'om-close']) {
    assert.match(css, new RegExp(`@keyframes ${name} \\{`), `@keyframes ${name} 없음`);
  }
});
