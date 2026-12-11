/**
 * 회귀 가드 — 웹 화면은 브라우저 알림창(window.alert)을 띄우지 않는다. 알림은 토스트 `notify()`(lib/toast)로
 * 보낸다(시안 v2 "window.alert → Toast"). 알림창은 화면을 막고 모양도 앱과 다르다.
 *
 * 검사 범위는 apps/web 의 app·components·lib 이다 — add-on 화면(apps/web/addons)은 따로 옮긴다.
 * 확인창(confirm)은 no-browser-confirm 가드가 보고, 입력창(prompt)은 대상이 아니다.
 * 주석·문자열은 보지 않도록 소스를 TypeScript 로 읽어 호출·참조만 센다.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const ROOT = process.cwd(); // run-tests.mjs 가 저장소 루트를 cwd 로 준다
const SCOPES = ['apps/web/app', 'apps/web/components', 'apps/web/lib'];
/** 알림창을 남겨 둘 자리 — `파일:줄` → 까닭. 늘리지 말 것(토스트 호스트가 없는 화면이면 화면 안 안내로) */
const ALLOWED: Record<string, string> = {};
/** 전역 객체 이름 — `window.alert`·`globalThis.alert`·`self.alert` */
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}

/** 소스에서 알림창을 부르거나 가리키는 자리(줄 번호, 1부터) */
function alertSites(name: string, text: string): number[] {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines: number[] = [];
  const at = (n: ts.Node) => lines.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
  const visit = (n: ts.Node) => {
    // alert(...) — 전역 함수 호출
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'alert') at(n);
    // window.alert — 부르든 넘기든
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'alert' && ts.isIdentifier(n.expression) && GLOBAL_OBJECTS.has(n.expression.text)) at(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return lines;
}

test('app·components·lib 에 브라우저 알림창(alert) 호출이 없다 — 토스트 notify() 로', () => {
  const found: string[] = [];
  for (const scope of SCOPES) {
    for (const file of sourceFiles(join(ROOT, scope))) {
      for (const line of alertSites(file, readFileSync(file, 'utf8'))) {
        const where = `${relative(ROOT, file)}:${line}`;
        if (!(where in ALLOWED)) found.push(where);
      }
    }
  }
  assert.deepEqual(found, [], `알림창 대신 notify({ tone, message, detail }) 를 쓴다(lib/toast):\n${found.join('\n')}`);
});

test('가드가 알림창 호출을 실제로 찾는다(주석·문자열·다른 객체의 alert 는 무시)', () => {
  const probe = [
    'alert("a");',
    'window.alert("b");',
    'const c = "alert(1)"; // alert(2) window.alert',
    '/* window.alert(3) */ obj.alert("d");',
    'const f = globalThis.alert;',
  ].join('\n');
  assert.deepEqual(alertSites('probe.tsx', probe), [1, 2, 5]);
  // lib/toast.ts 는 주석에 "window.alert" 를 적어 둔다 — 세지 않는다
  const toast = join(ROOT, 'apps/web/lib/toast.ts');
  assert.match(readFileSync(toast, 'utf8'), /window\.alert/);
  assert.deepEqual(alertSites(toast, readFileSync(toast, 'utf8')), []);
});
