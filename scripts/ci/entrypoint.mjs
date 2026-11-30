/**
 * 이 모듈이 `node <경로>` 로 직접 실행됐는가 — import 됐으면 false.
 *
 * import.meta.url 은 실제 경로지만 argv[1] 은 부른 경로 그대로다. 설치 경로에 심볼릭 링크가 있으면 둘이 달라,
 * 그대로 비교한 스크립트는 아무것도 하지 않고 0 으로 끝난다 — 운영 릴리스 게이트가 그렇게 늘 통과했다(2026-12-01).
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function isEntrypoint(moduleUrl, invoked = process.argv[1]) {
    if (!invoked) return false;
    try { return realpathSync(invoked) === realpathSync(fileURLToPath(moduleUrl)); } catch { return false; }
}
