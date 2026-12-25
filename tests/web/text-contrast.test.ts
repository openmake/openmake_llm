/**
 * 글자색은 놓이는 바탕에서 4.5 이상으로 읽힌다(두 테마).
 * - 토큰: 본문·보조 글은 모든 바탕, 상태색은 카드·배경·옅은 회색과 제 옅은 바탕, `faint` 는 배경·카드에서.
 * - `faint` 글자는 옅은 바탕 위에 쓰지 않는다 — 마우스를 올려 바탕이 옅어지는 줄도 같다. 거기서는 `muted` 를 쓴다. 아이콘은 3 이상이면 되므로 보지 않는다.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const WEB = join(process.cwd(), 'apps/web');
const css = readFileSync(join(WEB, 'app/globals.css'), 'utf8');

/** 색 토큰 — 뒤에 나온 선언이 앞을 덮는다. 다크는 라이트 위에 덮는다 */
function tokens(selector: RegExp): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, body] of css.matchAll(selector)) for (const [, name, value] of body!.matchAll(/^\s*--([\w-]+):\s*(#[0-9a-f]{6}|rgba\([^)]*\)|var\(--[\w-]+\));/gim)) found.set(name!, value!);
  return found;
}
const light = tokens(/^:root\s*\{([\s\S]*?)^\}/gm);
const dark = new Map([...light, ...tokens(/^\[data-theme="dark"\]\s*\{([\s\S]*?)^\}/gm)]);

type Rgb = [number, number, number];
const WHITE: Rgb = [255, 255, 255];
function color(theme: Map<string, string>, name: string, under: Rgb = WHITE): Rgb {
  const value = theme.get(name);
  assert.ok(value, `--${name} 없음`);
  const alias = value.match(/^var\(--([\w-]+)\)$/);
  if (alias) return color(theme, alias[1]!, under);
  if (value.startsWith('#')) return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)) as Rgb;
  const [r, g, b, a] = value.match(/[\d.]+/g)!.map(Number) as [number, number, number, number];
  return [r, g, b].map((v, i) => v * a + under[i]! * (1 - a)) as Rgb;
}
function contrast(a: Rgb, b: Rgb): number {
  const luminance = (rgb: Rgb) => {
    const [r, g, bl] = rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const PAGE = ['bg', 'canvas', 'surface'], ALL = [...PAGE, 'surface-2', 'surface-3', 'accent-soft'];
const GROUNDS: Record<string, string[]> = {
  fg: ALL, 'fg-2': ALL, muted: ALL, accent: ALL, faint: PAGE,
  ...Object.fromEntries(['success', 'warn', 'danger'].map((tone) => [tone, [...PAGE, 'surface-2', `${tone}-soft`]])),
};

test('글자로 쓰는 토큰은 놓이는 바탕에서 두 테마 모두 4.5 이상이다', () => {
  for (const [name, theme] of [['밝음', light], ['어둠', dark]] as const) {
    for (const [ink, grounds] of Object.entries(GROUNDS)) for (const ground of grounds) {
      // 반투명한 옅은 바탕은 그 밑에 무엇이 있느냐에 따라 달라진다
      for (const under of ground.endsWith('-soft') ? [...PAGE, 'surface-2'] : ['surface']) {
        const seen = contrast(color(theme, ink), color(theme, ground, color(theme, under)));
        assert.ok(seen >= 4.5, `${name} ${ink} — ${ground}(${under}) ${seen.toFixed(2)}`);
      }
    }
    for (const fill of ['accent', 'danger']) assert.ok(contrast(color(theme, `${fill}-fg`), color(theme, fill)) >= 4.5, `${name} ${fill} 단추`);
  }
});

const LOW = /(?:^|\s)(?:[^\s:]+:)*bg-(?:surface-[23](?:\/\d+)?|(?:accent|danger|warn|success)-soft)(?=\s|$)/;
const OPAQUE = /(?:^|\s)bg-(?:surface|bg|canvas|fg)(?=\s|$)/;
const isElement = (n: ts.Node): n is ts.JsxElement | ts.JsxSelfClosingElement => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n);

/** 요소의 className 에 적힌 글 — `cn(…)`·조건 안의 것까지 */
function classesOf(el: ts.JsxElement | ts.JsxSelfClosingElement): string {
  const out: string[] = [];
  const collect = (n: ts.Node) => {
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n)) out.push(n.text);
    else if (!isElement(n)) ts.forEachChild(n, collect);
  };
  for (const p of (ts.isJsxElement(el) ? el.openingElement : el).attributes.properties) if (ts.isJsxAttribute(p) && p.name.getText() === 'className' && p.initializer) collect(p.initializer);
  return out.join(' ');
}

/** 옅은 바탕 위의 `faint` 글자 — 줄 번호. 같은 파일 안의 조상만 본다 */
function faintOnLow(name: string, text: string): number[] {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: number[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxElement(n)) {
      const own = classesOf(n);
      const written = n.children.some((c) => (ts.isJsxText(c) ? c.text.trim() !== '' : ts.isJsxExpression(c) && c.expression !== undefined));
      // 올리면 글자색도 바뀌는 것은 아이콘 단추다
      if (written && /(?:^|\s)text-faint(?=\s|$)/.test(own) && !/hover:text-/.test(own)) {
        for (let p: ts.Node = n; p; p = p.parent) {
          if (!isElement(p)) continue;
          const classes = classesOf(p);
          if (LOW.test(classes)) { found.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1); break; }
          if (OPAQUE.test(classes)) break;
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

test('찾는 법 — 제 바탕·조상의 바탕·올렸을 때의 바탕을 보고, 그 사이에 불투명한 바탕이 있으면 거기까지다', () => {
  const at = (jsx: string) => faintOnLow('x.tsx', `const X = () => ${jsx};`).length;
  assert.equal(at('<p className="bg-surface-2 text-faint">글</p>'), 1);
  assert.equal(at('<li className={cn("p-1", on && "bg-accent-soft")}><b><i className="text-faint">{n}</i></b></li>'), 1);
  assert.equal(at('<li className="hover:bg-surface-3"><i className="text-faint">글</i></li>'), 1);
  assert.equal(at('<div className="bg-surface-2"><div className="bg-surface"><i className="text-faint">글</i></div></div>'), 0);
  assert.equal(at('<div className="bg-surface-2"><Icon className="text-faint" /><i className="text-muted">글</i></div>'), 0);
});

test('faint 글자를 옅은 바탕 위에 쓰지 않는다', () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []));
  const sites = ['app', 'components', 'addons'].flatMap((d) => files(join(WEB, d))).flatMap((f) => faintOnLow(f, readFileSync(f, 'utf8')).map((line) => `${relative(WEB, f)}:${line}`));
  assert.deepEqual(sites, []);
});
