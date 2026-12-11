/**
 * add-on 화면은 브라우저 알림창(window.alert)을 띄우지 않는다 — 시안 v2 "window.alert → Toast".
 * 알림은 `@/lib/toast` 의 `notify()` 로 보내고, 워크스페이스의 ToastHost 가 그린다.
 * 이 시험은 `apps/web/addons` 만 본다(Base 쪽은 따로). 확인창(confirm)은 no-browser-confirm 가드가 보고, 입력창(prompt)은 대상이 아니다.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';

const ROOT = process.cwd(); // run-tests.mjs 가 저장소 루트를 cwd 로 준다
const ADDONS = join(ROOT, 'apps/web/addons');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules') return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

test('apps/web/addons 에 alert( 호출이 없다 — 알림은 notify() 토스트로', () => {
  const files = sourceFiles(ADDONS);
  assert.ok(files.length > 0, 'add-on 소스를 찾지 못했다');
  const offenders = files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, i) => (/\balert\s*\(/.test(line) ? [`${relative(ROOT, file)}:${i + 1}: ${line.trim()}`] : [])),
  );
  assert.deepEqual(offenders, []);
});
