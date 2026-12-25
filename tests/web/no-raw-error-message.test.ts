/**
 * 회귀 가드 — 화면의 오류 글에 예외의 원문을 그대로 넣지 않는다. `e instanceof Error ? e.message : …` 를 상태·화면·토스트에 넣으면
 * 서버에 닿지 못한 요청은 브라우저 원문("Failed to fetch"·"Load failed"…)이(v1.171.0 운영), 서버가 거절한 요청은 한국어 글이 어느 언어의 화면에나 나간다.
 * `useErrorText()`(lib/error-text) 의 `errorText(e, fallback)` 로 — 같은 꼴에 화면 언어의 안내를 덧대고, 아는 코드의 글을 옮긴다.
 *
 * 검사 범위는 apps/web 의 app·components·addons·lib 이다. 주석·문자열은 보지 않도록 소스를 TypeScript 로 읽는다.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const ROOT = process.cwd(); // run-tests.mjs 가 저장소 루트를 cwd 로 준다
const ERROR_CLASSES = new Set(['Error', 'ApiError']);
const SCOPES = ['apps/web/app', 'apps/web/components', 'apps/web/addons', 'apps/web/lib'];
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}

/** 소스에서 `X instanceof Error ? X.message : …`(`ApiError` 도)를 쓰는 자리 — [줄(1부터), 식] */
function rawMessageSites(name: string, text: string): [number, string][] {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: [number, string][] = [];
  const visit = (n: ts.Node) => {
    if (ts.isConditionalExpression(n)) {
      let c: ts.Expression = n.condition;
      while (ts.isParenthesizedExpression(c)) c = c.expression;
      const t = n.whenTrue;
      if (
        ts.isBinaryExpression(c) && c.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
        ts.isIdentifier(c.right) && ERROR_CLASSES.has(c.right.text) &&
        ts.isPropertyAccessExpression(t) && t.name.text === 'message' && t.expression.getText(sf) === c.left.getText(sf)
      ) {
        found.push([sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, n.getText(sf)]);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

test('화면의 오류 글에 예외 원문(`e instanceof Error ? e.message : …`)을 그대로 넣지 않는다 — errorText(e, fallback) 로', () => {
  const found: string[] = [];
  for (const scope of SCOPES) {
    for (const file of sourceFiles(join(ROOT, scope))) {
      const rel = relative(ROOT, file);
      for (const [line, expr] of rawMessageSites(file, readFileSync(file, 'utf8'))) {
        found.push(`${rel}:${line}  ${expr}`);
      }
    }
  }
  assert.deepEqual(found, [], `useErrorText() 의 errorText(e, fallback) 를 쓴다(lib/error-text):\n${found.join('\n')}`);
});

test('가드가 원문 꼴을 실제로 찾는다(주석·문자열·errorText 는 세지 않는다)', () => {
  const probe = [
    'setError(e instanceof Error ? e.message : t("x"));',
    'notify({ tone: "error", message: t("y", { error: e instanceof Error ? e.message : "" }) });',
    'notify({ tone: "error", message: "z", action: { label: "l", onAction: () => setError(err instanceof Error ? err.message : "") } });',
    'const m = e instanceof ApiError ? e.message : t("z"); // e instanceof Error ? e.message : x',
    'const s = "e instanceof Error ? e.message : x"; setError(errorText(e, t("x")));',
    'const q = query.error ? (query.error instanceof Error ? query.error.message : t("loadError")) : null;',
  ].join('\n');
  assert.deepEqual(rawMessageSites('probe.tsx', probe).map(([line]) => line), [1, 2, 3, 4, 6]);
});
