/** outside-read-guard.mjs 가 시험 프로세스에 걸려 있고, 경로를 어떻게 적어도 놓치지 않는지 본다 */
import assert from 'node:assert/strict';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd(); // run-tests.mjs 가 저장소 루트를 cwd 로 준다
const WEB = join(ROOT, 'apps/web');
const UNSPELLED = /온전한 경로가 시험 코드에 없다/;

test('조각으로 잇거나 거슬러 적은 화면 밖의 파일은 읽지 못한다', () => {
  const path = join(ROOT, 'apps', 'api', 'package.json');
  for (const spelled of [path, join(WEB, '../api/package.json'), `${ROOT}/apps/api/package.json`, pathToFileURL(path)]) {
    assert.throws(() => readFileSync(spelled, 'utf8'), UNSPELLED, String(spelled));
  }
});

test('읽기의 갈래마다 막는다', async () => {
  const dir = join(ROOT, 'apps', 'api');
  for (const read of [() => readdirSync(dir), () => statSync(dir), () => existsSync(dir), () => createReadStream(join(dir, 'package.json'))]) assert.throws(read, UNSPELLED);
  await assert.rejects(async () => readFile(join(dir, 'package.json')), UNSPELLED);
  // 묶어도 그대로 남는 import() 는 require 와 다른 이름표로 fs 를 받는다
  const esm = await import('node:fs');
  assert.throws(() => esm.readFileSync(join(dir, 'package.json')), UNSPELLED);
});

test('화면·패키지·의존성·저장소 밖과, 온전히 적은 경로는 그대로 읽는다', () => {
  assert.ok(readFileSync(join(WEB, 'package.json'), 'utf8').includes('"name"'));
  assert.ok(readdirSync(join(ROOT, 'packages')).length > 0);
  assert.ok(existsSync(join(ROOT, 'node_modules')) && existsSync(tmpdir()));
  assert.ok(existsSync(join(ROOT, 'apps/api/src/config/model-slots.ts')));
});
