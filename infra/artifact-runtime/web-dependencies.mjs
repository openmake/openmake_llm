import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// npm 이 패키지를 루트로 올리거나 웹 워크스페이스 아래에 두어도 웹과 같은 설치를 쓴다.
export const WEB_DIR = fileURLToPath(new URL('../../apps/web', import.meta.url));
export const WEB_PACKAGE = join(WEB_DIR, 'package.json');
export const webRequire = createRequire(WEB_PACKAGE);

/** core 처럼 exports 로 package.json 을 열지 않는 패키지도 설치된 판을 읽는다. */
export function webPackageVersion(name) {
  for (const dir of webRequire.resolve.paths(name) || []) {
    try {
      return JSON.parse(readFileSync(join(dir, name, 'package.json'), 'utf8')).version;
    } catch { /* 다음 경로 */ }
  }
  throw new Error(`${name} 이 설치돼 있지 않습니다 (npm ci)`);
}
