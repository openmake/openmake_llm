/**
 * run-tests.mjs 가 시험 프로세스마다 먼저 읽는다(--import). 비교 단언에 화면 요소가 들어오면 바로 실패시킨다.
 *
 * node 의 비교 단언은 실패할 때 두 값을 끝까지 글로 푼다. jsdom 요소는 문서 전체와 React 트리로 이어져 단추 16개짜리
 * 화면에서도 1초 만에 2GB 를 넘긴다. V8 힙 밖에서 늘어 `--max-old-space-size` 로는 막히지 않는다.
 * 요소가 있는지·같은지는 `assert.ok(el === null)`·`assert.ok(a === b)` 로 본다(no-element-in-assert.test.ts 가 소스를 검사한다).
 */
import assert from 'node:assert/strict';

const COMPARISONS = ['equal', 'strictEqual', 'deepEqual', 'deepStrictEqual', 'notEqual', 'notStrictEqual', 'notDeepEqual', 'notDeepStrictEqual'];
const isNode = (v) => typeof v?.nodeType === 'number' && typeof v.cloneNode === 'function';
/** 요소면 그 요소만(자식 없이) 짧은 글로, 아니면 undefined */
const describe = (v) => (isNode(v) ? (v.cloneNode(false).outerHTML ?? v.nodeName).slice(0, 200) : undefined);

for (const name of COMPARISONS) {
  const original = assert[name];
  assert[name] = function guarded(actual, expected, message) {
    const found = [actual, expected].flatMap((v) => (Array.isArray(v) ? v : [v])).map(describe).find(Boolean);
    if (found === undefined) return original.apply(assert, arguments);
    throw new assert.AssertionError({
      message: `${message ? `${message} — ` : ''}assert.${name} 에 화면 요소를 넘기지 않는다: ${found} (assert.ok(a === b) 로 견준다)`,
      stackStartFn: guarded,
    });
  };
}
