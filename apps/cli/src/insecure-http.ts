/**
 * 암호화 없는 원격 서버 주소의 거절과 명시 허용(2026-12-23 보안 점검 B-6).
 *
 * API key 는 모든 요청의 헤더에 실린다. 서버 주소가 `http://` 이고 이 PC(localhost·127.0.0.1·[::1])가 아니면 같은 망의 누구나 읽을 수
 * 있어 로그인·조회·연결을 모두 거절한다. 허용은 저장하지 않는다 — 실행할 때마다 옵션으로 주거나 환경변수로 켜 둔다.
 */
import { isPlainRemoteBridge, PLAIN_REMOTE_REFUSED_ERROR } from '@openmake/local-bridge-core';

export const INSECURE_HTTP_FLAG = '--insecure-http';
export const INSECURE_HTTP_ENV = 'OMK_INSECURE_HTTP';

export const insecureHttpAllowed = (env: NodeJS.ProcessEnv = process.env): boolean => env[INSECURE_HTTP_ENV] === '1';

/** 옵션을 환경변수로 옮기고 나머지 인자를 돌려준다 — 명령마다 자리가 다른 인자(목표 글·폴더)에 섞이지 않게 맨 앞에서 뗀다. */
export function takeInsecureHttpFlag(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): string[] {
    if (argv.includes(INSECURE_HTTP_FLAG)) env[INSECURE_HTTP_ENV] = '1';
    return argv.filter((a) => a !== INSECURE_HTTP_FLAG);
}

/** 이 주소로 API key 를 보내면 안 되는 이유 — 보내도 되면 null. */
export function insecureHttpRefusal(serverUrl: string, env: NodeJS.ProcessEnv = process.env): string | null {
    if (insecureHttpAllowed(env) || !isPlainRemoteBridge(serverUrl)) return null;
    return `${PLAIN_REMOTE_REFUSED_ERROR}.\n믿을 수 있는 망이라 그대로 쓰려면 ${INSECURE_HTTP_FLAG} 를 붙이거나 ${INSECURE_HTTP_ENV}=1 로 실행하세요.`;
}
