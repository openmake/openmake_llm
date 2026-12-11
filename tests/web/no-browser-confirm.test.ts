/**
 * 회귀 가드 — 웹 화면(본체·add-on)은 브라우저 확인창(window.confirm)을 띄우지 않는다. 확인은 `confirmDialog()`(lib/confirm-dialog)
 * 로 묻고, 워크스페이스의 ConfirmHost 가 앱 대화상자로 그린다. 브라우저 창은 시안의 모습과 다르고 테마·언어를 따르지 않는다.
 *
 * 남는 자리는 하나 — 호스트가 없는 화면의 폴백(lib/confirm-dialog.ts)이다. 조용히 true/false 가 되어 동작이 바뀌지 않게
 * 그때만 브라우저 확인창으로 묻는다.
 * 주석·문자열은 보지 않도록 소스를 TypeScript 로 읽어 호출·참조만 센다(no-browser-alert 와 같은 방식).
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const ROOT = process.cwd(); // run-tests.mjs 가 저장소 루트를 cwd 로 준다
const SCOPES = ['apps/web/app', 'apps/web/components', 'apps/web/lib', 'apps/web/addons'];
/** 확인창을 남겨 둘 파일 → 자리 수와 까닭. 늘리지 말 것(새 화면은 confirmDialog 로) */
const ALLOWED: Record<string, { count: number; why: string }> = {
  'apps/web/lib/confirm-dialog.ts': { count: 1, why: '호스트(ConfirmHost)가 없는 화면의 폴백 — 묻지 않고 실행되거나 막히지 않게' },
};
/** 전역 객체 이름 — `window.confirm`·`globalThis.confirm`·`self.confirm` */
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}

/** 소스에서 확인창을 부르거나 가리키는 자리(줄 번호, 1부터) */
function confirmSites(name: string, text: string): number[] {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines: number[] = [];
  const at = (n: ts.Node) => lines.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
  const isGlobal = (e: ts.Expression) => ts.isIdentifier(e) && GLOBAL_OBJECTS.has(e.text);
  const visit = (n: ts.Node) => {
    // confirm(...) — 전역 함수 호출
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'confirm') at(n);
    // window.confirm — 부르든 넘기든
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'confirm' && isGlobal(n.expression)) at(n);
    // window["confirm"]
    if (ts.isElementAccessExpression(n) && isGlobal(n.expression) && ts.isStringLiteralLike(n.argumentExpression) && n.argumentExpression.text === 'confirm') at(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return lines;
}

test('apps/web(app·components·lib·addons)에 브라우저 확인창(confirm) 호출이 없다 — confirmDialog() 로', () => {
  const found: string[] = [];
  const allowedSeen: Record<string, number> = {};
  for (const scope of SCOPES) {
    for (const file of sourceFiles(join(ROOT, scope))) {
      const rel = relative(ROOT, file);
      const lines = confirmSites(file, readFileSync(file, 'utf8'));
      if (rel in ALLOWED) allowedSeen[rel] = lines.length;
      else found.push(...lines.map((line) => `${rel}:${line}`));
    }
  }
  assert.deepEqual(found, [], `확인창 대신 await confirmDialog({ message, confirmLabel, tone }) 를 쓴다(lib/confirm-dialog):\n${found.join('\n')}`);
  for (const [file, { count }] of Object.entries(ALLOWED)) {
    assert.equal(allowedSeen[file], count, `${file} 의 확인창 자리 수가 바뀌었다 — 폴백을 없앴다면 허용 목록에서도 지운다`);
  }
});

test('가드가 확인창 호출을 실제로 찾는다(주석·문자열·다른 객체의 confirm 은 무시)', () => {
  const probe = [
    'confirm("a");',
    'if (!window.confirm("b")) return;',
    'const c = "confirm(1)"; // confirm(2) window.confirm',
    '/* window.confirm(3) */ dialog.confirm("d"); await confirmDialog({ message: "e" });',
    'const f = globalThis.confirm;',
    'self["confirm"]("g");',
  ].join('\n');
  assert.deepEqual(confirmSites('probe.tsx', probe), [1, 2, 5, 6]);
  // lib/confirm-dialog.ts 는 주석에도 "window.confirm" 을 적어 두지만 세는 것은 폴백 호출 하나다
  const lib = join(ROOT, 'apps/web/lib/confirm-dialog.ts');
  assert.match(readFileSync(lib, 'utf8'), /\* .*window\.confirm/);
  assert.equal(confirmSites(lib, readFileSync(lib, 'utf8')).length, 1);
});
