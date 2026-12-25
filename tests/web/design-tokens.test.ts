/**
 * 디자인 시안 v2 토큰이 globals.css 에 들어 있다 — Astryx 변수 덮어쓰기(12 → 약 40)와 새 토큰의 라이트·다크 짝.
 * - Astryx 덮어쓰기는 실제로 설치된 Astryx 가 정의하는 이름이어야 한다(오타·업그레이드로 이름이 바뀌면 조용히 무효).
 * - 색 리터럴로 덮어쓴 Astryx 값은 다크 짝이 있어야 한다(Instrument 변수를 가리키는 값은 그 변수가 다크를 따른다).
 * - Tailwind `@theme inline` 과 이름이 겹치는 Astryx 변수는 같은 Instrument 변수를 가리킨다.
 * - 로고 보조색은 `[data-brand="off"]` 로 Instrument 강조색 · 보조색으로 바뀐다.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const ROOT = process.cwd(); // run-tests.mjs 가 저장소 루트를 cwd 로 준다
const css = readFileSync(join(ROOT, 'apps/web/app/globals.css'), 'utf8');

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
const ASTRYX_DARK = 'html[data-astryx-theme="neutral"][data-theme="dark"]';
const root = vars(':root');
const dark = vars('[data-theme="dark"]');
const astryx = vars(ASTRYX);
const astryxDark = vars(ASTRYX_DARK);

/** 시안 "Astryx 변수 ↔ OpenMake 값" 표 — Instrument 변수(또는 값)로 잇는 덮어쓰기 */
const ASTRYX_MAP: Record<string, string> = {
  // 지금까지 덮어쓰던 12개
  '--color-accent': 'var(--accent)',
  '--color-accent-muted': 'var(--accent-soft)',
  '--color-text-accent': 'var(--accent)',
  '--color-icon-accent': 'var(--accent)',
  '--color-on-accent': 'var(--accent-fg)',
  '--color-background-body': 'var(--bg)',
  '--color-background-surface': 'var(--surface)',
  '--color-background-popover': 'var(--surface)',
  '--color-text-primary': 'var(--fg)',
  '--color-text-secondary': 'var(--muted)',
  '--font-family-body': 'var(--sans)',
  '--font-family-heading': 'var(--display)',
  // v2 에서 더한 덮어쓰기
  '--color-background-card': 'var(--surface)',
  '--color-background-muted': 'var(--surface-2)',
  '--color-border': 'var(--border)',
  '--color-border-emphasized': 'var(--border-strong)',
  '--color-border-control': 'var(--border-control)',
  '--color-text-disabled': 'var(--faint)',
  '--color-icon-primary': 'var(--fg)',
  '--color-icon-secondary': 'var(--muted)',
  '--color-success': 'var(--success)',
  '--color-warning': 'var(--warn)',
  '--color-error': 'var(--danger)',
  '--color-success-muted': 'var(--success-soft)',
  '--color-warning-muted': 'var(--warn-soft)',
  '--color-error-muted': 'var(--danger-soft)',
  '--font-family-code': 'var(--mono)',
  '--radius-inner': 'var(--r-sm)',
  '--radius-element': 'var(--r-md)',
  '--radius-container': 'var(--r-lg)',
  '--radius-page': 'var(--r-xl)',
  '--radius-chat': 'var(--r-2xl)',
  '--shadow-low': 'var(--sh-2)',
  '--shadow-med': 'var(--sh-float)',
  '--shadow-high': 'var(--sh-pop)',
  '--duration-fast': '150ms',
  '--duration-medium': '240ms',
  '--text-heading-1-size': '1.75rem',
  '--text-heading-2-size': '1.375rem',
  '--text-supporting-size': '0.8125rem',
  '--text-code-size': '0.8125rem',
};
/** 짝이 되는 Instrument 값이 없어 리터럴로 덮어쓰는 것 — 라이트·다크 값이 각각 있어야 한다 */
const ASTRYX_LITERALS = [
  '--color-text-success',
  '--color-text-warning',
  '--color-text-error',
  '--color-overlay-hover',
  '--color-overlay-pressed',
  '--shadow-inset-selected',
  '--shadow-inset-hover',
];

test('Astryx 변수 덮어쓰기 — 시안 표의 값과 같다(12 → 약 40)', () => {
  for (const [name, value] of Object.entries(ASTRYX_MAP)) assert.equal(astryx.get(name), value, name);
  for (const name of ASTRYX_LITERALS) assert.ok(astryx.has(name), `${name} 없음`);
  assert.ok(astryx.size >= 40, `덮어쓰기 ${astryx.size}개`);
});

test('색 리터럴로 덮어쓴 Astryx 값은 다크 짝이 있고, Instrument 변수 참조는 모두 정의돼 있다', () => {
  for (const [name, value] of astryx) {
    if (/#|rgba?\(/.test(value)) assert.ok(astryxDark.has(name), `${name} 다크 짝 없음`);
  }
  for (const name of astryxDark.keys()) assert.ok(astryx.has(name), `${name} 는 다크에만 있다`);
  for (const value of astryx.values()) {
    for (const [, ref] of value.matchAll(/var\((--[\w-]+)\)/g)) assert.ok(root.has(ref), `${ref} 가 :root 에 없다`);
  }
});

test('덮어쓰는 이름은 설치된 Astryx(core · theme-neutral)가 정의하는 변수다', () => {
  const find = (rel: string) => {
    const path = [join(ROOT, 'apps/web/node_modules', rel), join(ROOT, 'node_modules', rel)].find((p) => existsSync(p));
    assert.ok(path, `${rel} 없음`);
    return readFileSync(path, 'utf8');
  };
  const astryxCss = find('@astryxdesign/theme-neutral/dist/theme.css') + find('@astryxdesign/core/dist/astryx.css');
  for (const name of astryx.keys()) assert.ok(astryxCss.includes(`${name}:`), `Astryx 에 ${name} 없음`);
});

test('새 토큰은 라이트 · 다크 짝이 있다', () => {
  const themed = ['--canvas', '--sh-float', '--sh-pop', '--hl-top', '--border-control', '--aurora-1', '--aurora-2', '--aurora-3', '--mk-ring-hair'];
  for (const name of themed) {
    assert.ok(root.get(name), `:root ${name} 없음`);
    assert.ok(dark.get(name), `다크 ${name} 없음`);
    assert.notEqual(root.get(name), dark.get(name), `${name} 라이트 · 다크가 같다`);
  }
  assert.equal(root.get('--canvas'), 'var(--surface)');
  // 포커스 링은 틈 --canvas + 불투명 강조색(대비는 focus-ring.test.tsx). 글은 같아도 다크에서 다시 선언해야 다크 값으로 풀린다
  for (const map of [root, dark]) assert.equal(map.get('--focus-ring'), '0 0 0 2px var(--canvas), 0 0 0 4px var(--accent)');
  // 테마와 무관한 토큰
  assert.equal(root.get('--r-2xl'), '24px');
  for (const name of ['--mk-blue-a', '--mk-blue-b', '--mk-green-a', '--mk-green-b', '--brand-blue', '--brand-green', '--mk-ink-a', '--mk-ink-b', '--mk-ink', '--mk-eye', '--orbit-line']) {
    assert.ok(root.get(name), `:root ${name} 없음`);
  }
});

test('로고 보조색은 data-brand="off" 로 Instrument 강조색 · 보조색이 된다', () => {
  const off = vars('[data-brand="off"]');
  assert.equal(off.get('--mk-blue-a'), 'var(--accent)');
  assert.equal(off.get('--mk-blue-b'), 'var(--accent-hover)');
  assert.equal(off.get('--mk-green-a'), 'var(--second)');
  assert.equal(off.get('--mk-green-b'), 'var(--second)');
  assert.equal(off.get('--brand-blue'), 'var(--accent)');
  assert.equal(off.get('--brand-green'), 'var(--second)');
  // 다크 영역 블록(마지막 선택자 줄)은 같은 대응을 다시 선언한다 — var() 가 다크 --accent · --second 로 풀리게
  const offDark = vars('[data-brand="off"] [data-theme="dark"]');
  assert.match(css, /\[data-theme="dark"\]\[data-brand="off"\],\n\[data-theme="dark"\] \[data-brand="off"\],\n\[data-brand="off"\] \[data-theme="dark"\] \{/);
  for (const name of ['--mk-blue-a', '--mk-blue-b', '--mk-green-a', '--mk-green-b', '--brand-blue', '--brand-green']) {
    assert.equal(offDark.get(name), off.get(name), `다크 brand off ${name}`);
  }
  for (const name of ['--aurora-1', '--aurora-2', '--aurora-3']) {
    assert.ok(off.get(name), `brand off ${name} 없음`);
    assert.ok(offDark.get(name), `다크 brand off ${name} 없음`);
    assert.notEqual(off.get(name), offDark.get(name), `brand off ${name} 라이트 · 다크가 같다`);
  }
});

test('Tailwind @theme 과 이름이 겹치는 Astryx 변수는 같은 값을 가리킨다', () => {
  const tw = vars('@theme inline');
  const shared = [...tw.keys()].filter((name) => astryx.has(name));
  assert.ok(shared.includes('--color-accent') && shared.includes('--color-border'), `겹치는 이름: ${shared.join(', ')}`);
  for (const name of shared) assert.equal(tw.get(name), astryx.get(name), `${name}: Tailwind ${tw.get(name)} ≠ Astryx ${astryx.get(name)}`);
  // 새 유틸리티 bg-canvas · shadow-float · shadow-pop
  assert.equal(tw.get('--color-canvas'), 'var(--canvas)');
  assert.equal(tw.get('--shadow-float'), 'var(--sh-float)');
  assert.equal(tw.get('--shadow-pop'), 'var(--sh-pop)');
});

test('답 본문(.prose-chat)은 15.5px / 1.75', () => {
  assert.equal(root.get('--text-prose-size'), '0.96875rem');
  assert.equal(root.get('--text-prose-leading'), '1.75');
  assert.match(css, /\n\.prose-chat \{\n {2}font-size: var\(--text-prose-size\);\n {2}line-height: var\(--text-prose-leading\);/);
});

/** `#rrggbb` 나 `rgba(r, g, b, a)` 를 바탕 위에 칠한 색 */
function painted(value: string, under: number[] = [255, 255, 255]): number[] {
  if (value.startsWith('#')) return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
  const [r, g, b, a] = value.match(/[\d.]+/g)!.map(Number);
  return [r, g, b].map((v, i) => Math.ceil(v * a + under[i] * (1 - a)));
}
function contrast(a: number[], b: number[]): number {
  const luminance = (rgb: number[]) => {
    const [r, g, bl] = rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const SURFACES = ['--bg', '--surface', '--surface-2', '--surface-3'];
const THEMES = () => [['밝음', root], ['어둠', vars('[data-theme="dark"]')]] as const;

test('고른 글은 두 테마의 어느 바탕에서나 3 이상으로 갈리고, 링크까지 모든 글자가 4.5 이상으로 읽힌다', () => {
  // 글자색을 함께 정해야 강조색 링크가 강조색 채움에 묻히지 않는다
  assert.match(css, /::selection \{\s*background: var\(--accent\);\s*color: var\(--accent-fg\);\s*\}/);
  for (const [name, theme] of THEMES()) {
    const picked = painted(theme.get('--accent')!);
    for (const under of [...SURFACES, '--accent-soft']) {
      const fill = contrast(picked, painted(theme.get(under)!));
      assert.ok(fill >= 3, `${name} ${under} 위 선택 ${fill.toFixed(2)}`);
    }
    const read = contrast(painted(theme.get('--accent-fg')!), picked);
    assert.ok(read >= 4.5, `${name} 고른 글자 ${read.toFixed(2)}`);
  }
});

test('진하게 칠한 바탕의 글도 고르면 3 이상으로 갈린다 — 강조색으로 갈리지 않는 바탕은 두 색을 뒤집는다', () => {
  const solid = new Set<string>();
  for (const [, source] of screens) for (const [, classes] of source.matchAll(/["`]([^"`]*)["`]/g)) {
    const ground = /(?:^|\s)bg-([a-z0-9-]+)(?=\s|$)/.exec(classes!)?.[1];
    // 글자색을 함께 정한 바탕만 — 막대와 점에는 글이 없다
    if (ground && /(?:^|\s)text-(?:[a-z]+-fg|surface|bg|white)(?=\s|$)/.test(classes!) && root.has(`--${ground}`)) solid.add(ground);
  }
  assert.deepEqual(['accent', 'danger', 'fg'].filter((g) => !solid.has(g)), [], [...solid].join());
  for (const ground of solid) for (const [name, theme] of THEMES()) {
    const own = new RegExp(`\\.bg-${ground}::selection,\\s*\\.bg-${ground} \\*::selection \\{\\s*background: var\\((--[a-z-]+)\\);\\s*color: var\\((--[a-z0-9-]+)\\);`).exec(css);
    const color = (token: string) => painted(theme.get(token)!);
    const [fill, ink] = own ? [color(own[1]!), color(own[2]!)] : [color('--accent'), color('--accent-fg')];
    const split = contrast(fill, color(`--${ground}`)), read = contrast(ink, fill);
    assert.ok(split >= 3 && read >= 4.5, `${name} bg-${ground} 위 선택 ${split.toFixed(2)}, 글자 ${read.toFixed(2)}`);
  }
});

/** 화면 소스의 글 — [경로, 내용] */
const screens = execFileSync('git', ['ls-files', '--', 'apps/web/*.tsx'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n')
  .map((path) => [path, readFileSync(join(ROOT, path), 'utf8')] as const);

test('선택·눌림은 옅은 채움에만 기대지 않는다 — 어느 바탕에서나 3 이상으로 갈리는 강조색 테두리나 고리를 두른다', () => {
  // 옅은 채움은 바탕에 따라 1.02 까지 떨어진다. 조건에 따라 붙는 채움(`? "…"` · `&& "…"`)이 고른 상태다. 옅기를 낮춘 채움(/40)과 hover 는 아니다.
  // 테두리는 `!` 가 있어야 칠해진다: globals.css 의 레이어 밖 `* { border-color }` 가 레이어 안의 테두리 색 유틸리티를 모두 덮는다(고리는 그림자라 덮이지 않는다)
  assert.match(css, /\n\* \{\s*border-color: var\(--border\);\s*\}/);
  let states = 0;
  const alphas = new Set<number>();
  for (const [path, source] of screens) {
    for (const [, classes] of source.matchAll(/(?:\?|&&)\s*"([^"]*)"/g)) {
      if (!/(?:^|\s)(?:max-sm:)?bg-(?:accent-soft(?=\s|$)|\[[^\]]*--accent-soft)/.test(classes)) continue;
      states++;
      const line = /(?:^|\s)(?:max-sm:)?(?:border-accent!|ring-accent(?:\/(\d+))?)(?=\s|$)/.exec(classes);
      assert.ok(line, `${path}: ${classes}`);
      alphas.add(Number(line[1] ?? 100) / 100);
    }
  }
  // 상태가 아닌 배지·칩도 마찬가지다 — 옅은 채움 옆의 테두리가 덮이면 칠해지지 않는 선을 적어 둔 것이 된다
  for (const [path, source] of screens) for (const [, classes] of source.matchAll(/["`]([^"`]*)["`]/g)) {
    if (/(?:^|\s)bg-accent-soft(?=\s|$)/.test(classes)) assert.ok(!/(?:^|\s)border-accent(?=\s|$)/.test(classes), `${path}: ${classes}`);
  }
  assert.ok(states >= 18, `고른 상태를 ${states}곳만 찾았다`);
  for (const source of screens) for (const [, alpha] of source[1].matchAll(/rounded-t bg-accent\/(\d+)/g)) alphas.add(Number(alpha) / 100);
  for (const [name, theme] of THEMES()) for (const under of SURFACES) for (const alpha of alphas) {
    const base = painted(theme.get(under)!);
    const line = painted(theme.get('--accent')!).map((c, i) => c * alpha + base[i]! * (1 - alpha));
    assert.ok(contrast(line, base) >= 3, `${name} ${under} 위 강조 ${alpha} ${contrast(line, base).toFixed(2)}`);
  }
});

test('막대그래프는 옅은 채움으로 그리지 않는다', () => {
  for (const [path, source] of screens) assert.ok(!/rounded-t bg-accent-soft/.test(source), path);
});

test('누른 강조 단추의 글자는 4.5 이상으로 갈리고, 그 색은 글자에 쓰지 않는다 — 옅은 바탕 위에서는 3.74 다', () => {
  for (const [name, theme] of THEMES()) {
    const pressed = contrast(painted(theme.get('--accent-fg')!), painted(theme.get('--accent-press')!));
    assert.ok(pressed >= 4.5, `${name} ${pressed.toFixed(2)}`);
  }
  for (const [path, source] of screens) assert.ok(!/text-accent-press/.test(source), path);
});

test('위험 단추와 강조 배지의 글자는 두 테마 모두 바탕과 4.5 이상으로 갈린다', () => {
  for (const [name, theme] of [['밝음', root], ['어둠', vars('[data-theme="dark"]')]] as const) {
    const color = (token: string, under?: number[]) => painted(theme.get(token)!, under);
    const button = contrast(color('--danger-fg'), color('--danger'));
    assert.ok(button >= 4.5, `${name} 위험 단추 ${button.toFixed(2)}`);
    for (const under of ['--surface', '--surface-2', '--surface-3']) {
      const badge = contrast(color('--accent'), color('--accent-soft', color(under)));
      assert.ok(badge >= 4.5, `${name} ${under} 위 강조 배지 ${badge.toFixed(2)}`);
    }
  }
  assert.match(css, /--color-danger-fg: var\(--danger-fg\);/);
  assert.match(readFileSync(join(ROOT, 'apps/web/components/ui/primitives.tsx'), 'utf8'), /danger: "bg-danger text-danger-fg /);
});
