/**
 * 꺼진 것의 모습 — 꺼질 수 있는 맨 요소(`<button disabled={…}>` 등)에는 꺼진 모습이 있어야 한다. Tailwind 가 브라우저의 꺼진 모습을 지워,
 * 적지 않으면 눌러도 답이 없는 단추가 켜진 것과 똑같이 보인다. 공용 부품(Button·Input…)은 제가 그리므로 맨 요소만 본다.
 * 가리켰을 때의 모양(cursor)은 globals.css 가 한 번에 정한다.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const WEB = resolve(process.cwd(), 'apps/web');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === 'node_modules' ? [] : files(join(dir, e.name))) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);

/** 브라우저가 꺼진 모습을 스스로 그리는 것 */
const NATIVE = /^(?:checkbox|radio|file|range|color)$/;
const LOOK = /(?:^|\s)(?:(?:aria-)?disabled:|opacity-\d)/;

type Consts = Map<string, string>;
const parse = (name: string, text: string) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** 이름 붙인 클래스 */
function constsOf(sf: ts.SourceFile, into: Consts = new Map()): Consts {
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && /string|Template/i.test(ts.SyntaxKind[n.initializer.kind]!)) into.set(n.name.text, n.initializer.getText(sf));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return into;
}

/** 꺼진 모습이 없는 요소의 줄 번호 — 이 파일에 없는 이름은 들여온 것(`shared`)에서 찾는다 */
function plain(sf: ts.SourceFile, shared: Consts = new Map()): number[] {
  const found: number[] = [], consts = constsOf(sf);
  const visit = (n: ts.Node) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const attrs = new Map(n.attributes.properties.flatMap((a): [string, string][] => (ts.isJsxAttribute(a) ? [[a.name.getText(sf), a.initializer?.getText(sf) ?? 'true']] : [])));
      const tag = n.tagName.getText(sf);
      const native = tag === 'option' || NATIVE.test((attrs.get('type') ?? '').replace(/["']/g, ''));
      if (/^[a-z]/.test(tag) && (attrs.has('disabled') || attrs.has('aria-disabled')) && !native && tag !== 'fieldset') {
        const own = attrs.get('className') ?? '';
        const written = [own, ...[...own.matchAll(/\b[A-Za-z_]\w*\b/g)].map(([name]) => consts.get(name) ?? shared.get(name) ?? '')].join(' ');
        if (!LOOK.test(written.replace(/["'`{}(),]/g, ' '))) found.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

test('찾는 법 — 제 클래스와 이름 붙인 클래스에서 꺼진 모습을 찾고, 브라우저가 그리는 것과 공용 부품은 보지 않는다', () => {
  const at = (jsx: string) => { const sf = parse('x.tsx', `const row = "p-1 disabled:opacity-50"; const X = () => ${jsx};`); return plain(sf).length; };
  assert.equal(at('<button disabled={busy}>글</button>'), 1);
  assert.equal(at('<button aria-disabled={busy} className="text-muted">글</button>'), 1);
  assert.equal(at('<select disabled={busy} className={cn("p-1", big && "p-2")} />'), 1);
  assert.equal(at('<button disabled={busy} className="disabled:opacity-50">글</button>'), 0);
  assert.equal(at('<button aria-disabled={busy} className="aria-disabled:opacity-50">글</button>'), 0);
  assert.equal(at('<button disabled={busy} className={cn(row, "p-1")}>글</button>'), 0);
  assert.equal(at('<button disabled={busy} className={busy ? "opacity-40" : ""}>글</button>'), 0);
  assert.equal(at('<div><input type="checkbox" disabled={busy} /><option disabled>글</option><Button disabled={busy}>글</Button></div>'), 0);
});

test('꺼질 수 있는 맨 요소에는 꺼진 모습이 있다', () => {
  const sources = ['app', 'components', 'addons'].flatMap((d) => files(join(WEB, d))).map((f) => parse(f, readFileSync(f, 'utf8')));
  const shared = sources.reduce((into, sf) => constsOf(sf, into), new Map() as Consts);
  assert.ok(shared.size > 50, '이름 붙인 클래스를 찾았다');
  assert.deepEqual(sources.flatMap((sf) => plain(sf, shared).map((line) => `${relative(WEB, sf.fileName)}:${line}`)), []);
});

test('꺼진 것을 가리키면 모양이 바뀐다', () => {
  assert.match(readFileSync(join(WEB, 'app/globals.css'), 'utf8'), /@layer base \{[\s\S]*?:disabled,\s*\[aria-disabled="true"\] \{\s*cursor: not-allowed;/);
});
