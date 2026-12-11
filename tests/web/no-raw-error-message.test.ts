/**
 * 회귀 가드 — 화면 안 오류에 예외의 원문을 그대로 넣지 않는다. `e instanceof Error ? e.message : …` 를 상태·화면에 넣으면
 * 서버에 닿지 못한 요청은 브라우저 원문("Failed to fetch"·"Load failed"…)이 사용자에게 나간다(v1.171.0 운영).
 * 화면 안 오류는 `useErrorText()`(lib/error-text) 의 `errorText(e, fallback)` 로 — 같은 꼴에 화면 언어의 안내를 덧댄다.
 *
 * 토스트(`notify(...)` 의 인자)는 세지 않는다: ToastHost 가 모든 토스트의 원문을 바꾼다(tests/web/toast-network-failure).
 * 검사 범위는 apps/web 의 app·components·addons·lib 이다. 주석·문자열은 보지 않도록 소스를 TypeScript 로 읽는다.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const ROOT = process.cwd(); // run-tests.mjs 가 저장소 루트를 cwd 로 준다
const SCOPES = ['apps/web/app', 'apps/web/components', 'apps/web/addons', 'apps/web/lib'];
/**
 * 원문을 그대로 두는 자리 — `파일|식` → 까닭. 늘리지 말 것(화면에 닿으면 errorText 로).
 * 식으로 고르는 까닭: 줄 번호는 앞 코드가 바뀌면 어긋난다.
 */
const ALLOWED: Record<string, string> = {
  'apps/web/app/(workspace)/settings/settings-screen.tsx|err instanceof Error ? err.message : ""':
    '알림 구독 재등록 — isPushRegistrationRejected(서버 400·422) 뒤라 서버 문구만 닿는다. 마운트 1회 effect 의 의존성을 늘리지 않는다',
  'apps/web/addons/mcp-runtime/components/connectors-section.tsx|e instanceof Error ? e.message : ""':
    '서버 동작 act() 의 실패 원인 — 받는 곳이 모두 notify 의 둘째 줄이라 ToastHost 가 바꾼다',
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}

/** `notify(...)` 의 인자 안인지 — 그 사이에 함수 경계가 있으면(콜백 안에서 상태에 넣는 등) 인자가 아니다 */
function insideNotify(n: ts.Node): boolean {
  for (let p = n.parent; p; p = p.parent) {
    if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === 'notify') return true;
    if (ts.isFunctionLike(p)) return false;
  }
  return false;
}

/** 소스에서 `X instanceof Error ? X.message : …` 를 토스트 밖에서 쓰는 자리 — [줄(1부터), 식] */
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
        ts.isIdentifier(c.right) && c.right.text === 'Error' &&
        ts.isPropertyAccessExpression(t) && t.name.text === 'message' && t.expression.getText(sf) === c.left.getText(sf) &&
        !insideNotify(n)
      ) {
        found.push([sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, n.getText(sf)]);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

test('화면 안 오류에 예외 원문(`e instanceof Error ? e.message : …`)을 그대로 넣지 않는다 — errorText(e, fallback) 로', () => {
  const found: string[] = [];
  const allowedSeen = new Set<string>();
  for (const scope of SCOPES) {
    for (const file of sourceFiles(join(ROOT, scope))) {
      const rel = relative(ROOT, file);
      for (const [line, expr] of rawMessageSites(file, readFileSync(file, 'utf8'))) {
        const key = `${rel}|${expr}`;
        if (key in ALLOWED) allowedSeen.add(key);
        else found.push(`${rel}:${line}  ${expr}`);
      }
    }
  }
  assert.deepEqual(found, [], `useErrorText() 의 errorText(e, fallback) 를 쓴다(lib/error-text):\n${found.join('\n')}`);
  // 남겨 둔 자리가 없어졌으면 목록에서도 지운다(목록이 늘 실제와 같게)
  assert.deepEqual(Object.keys(ALLOWED).filter((k) => !allowedSeen.has(k)), []);
});

test('가드가 원문 꼴을 실제로 찾는다(토스트 인자·주석·문자열·ApiError 분기·errorText 는 세지 않는다)', () => {
  const probe = [
    'setError(e instanceof Error ? e.message : t("x"));',
    'notify({ tone: "error", message: t("y", { error: e instanceof Error ? e.message : "" }) });',
    'notify({ tone: "error", message: "z", action: { label: "l", onAction: () => setError(err instanceof Error ? err.message : "") } });',
    'const m = e instanceof ApiError ? e.message : t("z"); // e instanceof Error ? e.message : x',
    'const s = "e instanceof Error ? e.message : x"; setError(errorText(e, t("x")));',
    'const q = query.error ? (query.error instanceof Error ? query.error.message : t("loadError")) : null;',
  ].join('\n');
  assert.deepEqual(rawMessageSites('probe.tsx', probe).map(([line]) => line), [1, 3, 6]);
});
