/**
 * 스크롤바(시안 v2 `.x-app .scroll`) — globals.css 의 전역 규칙.
 * - 모든 요소에 가는 막대(scrollbar-width: thin) · 손잡이 토큰 --border-strong · 투명 트랙. 손잡이 토큰은 라이트 · 다크 짝이 있다.
 * - 규칙은 base 층 안에 있다 — 층 밖 규칙은 모든 층을 이기므로, 막대를 숨기는 유틸리티([scrollbar-width:none])와
 *   Astryx(astryx-base 층)의 스크롤바 규칙이 이기려면 base 가 그 층들보다 앞서야 한다.
 * - 강제 색상 모드에서는 시스템 색(auto)으로 되돌린다. ::-webkit-scrollbar 는 두지 않는다(표준 속성이 있으면 무시된다).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const css = readFileSync(join(process.cwd(), 'apps/web/app/globals.css'), 'utf8');
const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** `head` 로 시작하는 블록의 본문(짝 맞는 닫는 괄호까지) */
function block(source: string, head: string): string {
  const start = source.indexOf(head);
  assert.ok(start >= 0, `${head.trim()} 블록 없음`);
  const open = source.indexOf('{', start);
  let depth = 1;
  let i = open + 1;
  for (; depth > 0; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') depth--;
  }
  return source.slice(open + 1, i - 1);
}

/** 줄 머리의 `selector {` 블록 안 사용자 정의 속성 하나 */
function token(selector: string, name: string): string | undefined {
  const body = block(plain, `\n${selector} {\n`);
  return body.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1].trim();
}

const base = block(plain, '\n@layer base {\n');

test('모든 요소에 가는 막대 · 손잡이 --border-strong · 투명 트랙', () => {
  const all = block(base, '\n  * {\n');
  assert.match(all, /scrollbar-width:\s*thin;/);
  assert.match(all, /scrollbar-color:\s*var\(--border-strong\)\s+transparent;/);
});

test('손잡이 토큰 --border-strong 은 라이트 · 다크 값이 따로 있다', () => {
  const light = token(':root', '--border-strong');
  const dark = token('[data-theme="dark"]', '--border-strong');
  assert.ok(light, ':root --border-strong 없음');
  assert.ok(dark, '다크 --border-strong 없음');
  assert.notEqual(light, dark);
});

test('규칙은 base 층 안에만 있고, base 는 유틸리티 · Astryx 층보다 앞선다(막대를 숨기는 규칙이 이긴다)', () => {
  const order = plain.match(/^@layer ([^;{]+);/m)?.[1].split(',').map((s) => s.trim());
  assert.ok(order, '층 순서 선언 없음');
  for (const later of ['astryx-base', 'astryx-theme', 'components', 'utilities']) {
    assert.ok(order.indexOf('base') < order.indexOf(later), `base 가 ${later} 보다 뒤에 있다: ${order.join(', ')}`);
  }
  const outside = plain.replace(base, '');
  assert.equal(/scrollbar-(width|color)\s*:/.test(outside), false, '층 밖 스크롤바 규칙은 숨기는 유틸리티를 이긴다');
});

test('강제 색상 모드에서는 시스템 색으로 되돌리고, ::-webkit-scrollbar 는 두지 않는다', () => {
  const forced = block(base, '@media (forced-colors: active) {');
  assert.match(forced, /\*\s*\{\s*scrollbar-color:\s*auto;\s*\}/);
  assert.equal(plain.includes('::-webkit-scrollbar'), false);
});
