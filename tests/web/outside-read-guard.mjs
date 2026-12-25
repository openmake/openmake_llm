/**
 * run-tests.mjs 가 시험 프로세스마다 먼저 읽는다(--import). 시험이 읽는 저장소 파일의 경로가 시험 코드에 온전히 적혀 있지 않으면 바로 실패시킨다.
 *
 * PR 의 CI 는 웹 시험에 닿는 변경에서만 이 시험들을 돌린다. 화면 밖에서 읽는 파일은 시험 코드의 따옴표 안에 적힌 경로로 안다
 * (scripts/ci/web-tests-needed.mjs). 조각으로 잇거나 화면 폴더에서 거슬러 적으면 그 파일만 바꾼 PR 이 웹 시험 없이 병합된다.
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quotedPaths, reachesWebTests } from '../../scripts/ci/web-tests-needed.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const NAMES = ['readFile', 'readdir', 'stat', 'lstat', 'exists', 'access', 'open', 'opendir', 'copyFile', 'cp'];
let quoted;

const known = (path, paths) => reachesWebTests([path, `${path}/`], { bundled: new Set(), quoted: paths }) !== undefined;

/** 저장소 안이고 의존성이 아닌데, CI 가 모르는 경로면 던진다 */
function check(target) {
  if (typeof target === 'number') return; // 이미 연 파일
  const path = relative(root, resolve(target instanceof URL ? fileURLToPath(target) : String(target)));
  if (path.startsWith('..') || /(?:^|\/)node_modules(?:\/|$)/.test(path)) return;
  if (known(path, []) || known(path, (quoted ??= quotedPaths(root)))) return;
  throw new Error(`시험이 읽는 "${path}" 의 온전한 경로가 시험 코드에 없다. 저장소 루트부터 한 글로 적는다(그래야 그 파일을 바꾼 PR 에서 웹 시험이 돈다)`);
}

function guard(owner, name) {
  const original = owner[name];
  if (typeof original !== 'function') return;
  owner[name] = Object.assign(function guarded(target) {
    check(target);
    return original.apply(this, arguments);
  }, original);
}

for (const name of NAMES) {
  guard(fs, name);
  guard(fs, `${name}Sync`);
  guard(fs.promises, name);
}
guard(fs, 'createReadStream');
syncBuiltinESMExports();
