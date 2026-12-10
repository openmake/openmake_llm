import assert from 'node:assert/strict';
import test from 'node:test';
import { z as upstream } from 'zod';

function createSchema(z: typeof upstream) {
  return z.strictObject({
    version: z.literal('1.0'),
    components: z.tuple([z.strictObject({ label: z.string().min(1), enabled: z.boolean() })]),
  });
}

test('브라우저에서는 eval 없이 설치 표면 형태를 같은 결과로 파싱한다', async () => {
  const cases = [
    { version: '1.0', components: [{ label: 'Open', enabled: true }] },
    { version: '2.0', components: [{ label: '', enabled: 'yes', extra: true }] },
    { version: '1.0', components: [] },
  ];
  const parse = (schema: ReturnType<typeof createSchema>) => cases.map(input => {
    const result = schema.safeParse(input);
    return result.success ? result.data : result.error.issues;
  });
  const originalConfig = upstream.config();
  const previousJitless = originalConfig.jitless;
  const OriginalFunction = globalThis.Function;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    upstream.config({ jitless: false });
    const expected = parse(createSchema(upstream));
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
    const denyEval = () => assert.fail('Zod tried to compile a function');
    globalThis.Function = new Proxy(OriginalFunction, { apply: denyEval, construct: denyEval });

    const { z } = await import('../../apps/web/lib/zod');
    assert.deepEqual(parse(createSchema(z)), expected);
  } finally {
    globalThis.Function = OriginalFunction;
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousJitless === undefined) delete originalConfig.jitless;
    else upstream.config({ jitless: previousJitless });
  }
});
