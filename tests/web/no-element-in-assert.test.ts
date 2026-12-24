/**
 * 회귀 가드 — 웹 시험은 화면 요소를 비교 단언(assert.equal·deepEqual 류)에 그대로 넘기지 않는다.
 *
 * 실패하면 node 가 요소를 문서 전체와 React 트리까지 글로 풀어 몇 초 만에 메모리를 수 GB 쓰고, 개발 장비의 다른 작업까지
 * 끊는다. 통과할 때는 드러나지 않으므로 소스를 본다. 요소가 있는지·같은지는 `assert.ok(el === null)`·`assert.ok(a === b)` 로 본다.
 *
 * 요소를 돌려주는 도우미(`v.button(…)`·`dialog(v)`)와 변수도 잡도록 이름이 아니라 TypeScript 타입으로 찾는다.
 * 타입이 any 인 값은 여기서 보이지 않는다 — 실행할 때 dom-assert-guard.mjs 가 막는다.
 */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

const ROOT = process.cwd(); // run-tests.mjs 가 저장소 루트를 cwd 로 준다
const DIR = join(ROOT, 'tests/web');
const COMPARISON = /^(not)?(deep)?(strict)?equal$/i;
const LISTS = new Set(['NodeList', 'NodeListOf', 'HTMLCollection', 'HTMLCollectionOf']);

/** 검사가 살아 있는지 보는 본보기 — 디스크에는 없고 프로그램에만 넣는다 */
const SAMPLE = join(DIR, '__sample__.ts');
const SAMPLE_TEXT = `import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
const doc = new JSDOM('').window.document;
const helper = () => doc.querySelector<HTMLElement>('a') ?? undefined;
const ui = { rows: () => [...doc.querySelectorAll('tr')] };
assert.equal(doc.querySelector('a'), null); // 잡는다
assert.strictEqual(helper(), undefined); // 잡는다
assert.equal(doc.activeElement, doc.body); // 잡는다
assert.deepEqual([helper()], [undefined]); // 잡는다
assert.notEqual(ui.rows()[0], ui.rows()[1]); // 잡는다
assert.deepEqual(doc.querySelectorAll('a'), []); // 잡는다
assert.ok(doc.querySelector('a') === null);
assert.equal(helper()?.textContent, 'a');
assert.equal(ui.rows().length, 0);
assert.deepEqual(ui.rows().map((r) => r.id), []);
assert.equal(doc.querySelector('a')?.getAttribute('href') ?? null, null);
`;

function webProgram(): ts.Program {
  const fail = (d: ts.Diagnostic) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')); };
  const config = ts.getParsedCommandLineOfConfigFile(join(ROOT, 'apps/web/tsconfig.json'), { noEmit: true, incremental: false }, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: fail });
  const host = ts.createCompilerHost(config!.options);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (name) => name === SAMPLE || fileExists(name);
  host.getSourceFile = (name, options, ...rest) => (name === SAMPLE ? ts.createSourceFile(name, SAMPLE_TEXT, options, true) : getSourceFile(name, options, ...rest));
  const files = readdirSync(DIR).filter((f) => /\.tsx?$/.test(f)).map((f) => join(DIR, f));
  return ts.createProgram([...files, SAMPLE], config!.options, host);
}

/** 요소를 그대로 넘긴 비교 단언의 줄 번호(1부터) */
function elementComparisons(sf: ts.SourceFile, checker: ts.TypeChecker): number[] {
  const holdsNode = (type: ts.Type): boolean => {
    if (type.isUnion()) return type.types.some(holdsNode);
    if (checker.isArrayType(type) || checker.isTupleType(type)) return checker.getTypeArguments(type as ts.TypeReference).some(holdsNode);
    return LISTS.has(type.symbol?.name) || Boolean(type.getProperty('nodeType') && type.getProperty('ownerDocument'));
  };
  const lines: number[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.expression.getText(sf) === 'assert'
      && COMPARISON.test(n.expression.name.text) && n.arguments.slice(0, 2).some((a) => holdsNode(checker.getTypeAtLocation(a)))) {
      lines.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return lines;
}

test('웹 시험은 화면 요소를 비교 단언에 넘기지 않는다 — assert.ok(el === null)·assert.ok(a === b) 로', () => {
  const program = webProgram();
  const checker = program.getTypeChecker();
  const expected = SAMPLE_TEXT.split('\n').flatMap((line, i) => (line.endsWith('// 잡는다') ? [i + 1] : []));
  assert.deepEqual(elementComparisons(program.getSourceFile(SAMPLE)!, checker), expected, '본보기에서 요소를 넘긴 줄만 잡는다');

  const found = program.getSourceFiles().filter((sf) => sf.fileName.startsWith(`${DIR}/`) && sf.fileName !== SAMPLE)
    .flatMap((sf) => elementComparisons(sf, checker).map((line) => `${relative(ROOT, sf.fileName)}:${line}`));
  assert.deepEqual(found, []);
});

test('실행 중에 요소가 비교 단언에 들어오면 글로 풀지 않고 짧게 실패한다', () => {
  // any 로 두어 위의 소스 검사에는 걸리지 않는다. 문서가 비어 있어 장치가 없더라도 메모리를 쓰지 않는다
  const body: any = new JSDOM('<body class="x"><p>안쪽</p></body>').window.document.body;
  for (const compare of [() => assert.equal(body, null, '없어야 한다'), () => assert.equal(body, body), () => assert.notEqual(body, body), () => assert.deepEqual([body], [null])]) {
    assert.throws(compare, (e: Error) => e instanceof assert.AssertionError && e.message.includes('화면 요소를 넘기지 않는다: <body class="x"></body>'));
  }
  assert.throws(() => assert.equal(body, null, '없어야 한다'), /^AssertionError.*없어야 한다 — /);
  assert.throws(() => assert.equal(1, 2), /1 !== 2/);
  assert.deepEqual({ a: [1, null] }, { a: [1, null] });
});
