/**
 * 깨진 실행기(npx) 캐시 — 판정 패턴과 정리 컨테이너 상한 (L2 config).
 *
 * npx 는 패키지를 npm 캐시의 `_npx/<16진 해시>/` 에 설치하고, 다음 실행부터 그 폴더의 package.json 을 읽어 다시 쓴다.
 * 설치가 중간에 끊겨 `node_modules` 만 남고 package.json 이 없으면 npx 는 매번 `ENOENT … _npx/<해시>/package.json` 으로
 * 끝나고 스스로 고치지 못한다(2026-12-20 운영 desktop-commander: 연결 4번 연속 실패, 그 폴더를 지우자 정상 기동).
 *
 * @module config/mcp-runner-cache
 */

/**
 * 깨진 npx 캐시의 서버 출력(stderr) — ENOENT 가 있고, 못 읽은 경로가 `_npx/` 바로 아래 16진 해시 한 단계의 package.json 이다.
 * 묶음 1 은 출력에 적힌 npm 캐시 폴더(`_npx` 앞까지), 묶음 2 는 지울 폴더 이름. 해시 뒤에 경로가 더 붙거나
 * (`…/node_modules/x/package.json`) 16진이 아니면 맞지 않는다. 서버 출력 요약(≤220자)에만 쓴다.
 */
export const MCP_NPX_BROKEN_CACHE_RE = /^(?=[\s\S]*\b(?:ENOENT|enoent)\b)[\s\S]*?([^\s'"]*)\/_npx\/([0-9a-f]{1,64})\/package\.json(?![\w./-])/;

/** 지울 폴더 이름 — 판정이 잡은 값을 정리 직전에 한 번 더 본다(경로 탈출 금지: 16진 한 단계만) */
export const MCP_NPX_CACHE_ENTRY_RE = /^[0-9a-f]{1,64}$/;

/**
 * 정리용 일회용 컨테이너(같은 런타임 이미지, 서버별 캐시 볼륨만 마운트)의 상한 — 하는 일은 `rm -rf` 하나다.
 * MCP_RUNNER_CACHE_REPAIR_TIMEOUT_MS·_MEMORY·_PIDS_LIMIT·_CPUS 로 바꾼다.
 */
export const MCP_RUNNER_CACHE_REPAIR = {
    /** docker run 전체(컨테이너 기동 포함) 제한 — Colima 에서 기동만 수 초가 걸린다 */
    TIMEOUT_MS: parseInt(process.env.MCP_RUNNER_CACHE_REPAIR_TIMEOUT_MS || '', 10) || 30000,
    MEMORY: process.env.MCP_RUNNER_CACHE_REPAIR_MEMORY || '64m',
    PIDS_LIMIT: parseInt(process.env.MCP_RUNNER_CACHE_REPAIR_PIDS_LIMIT || '', 10) || 16,
    CPUS: process.env.MCP_RUNNER_CACHE_REPAIR_CPUS || '0.5',
} as const;
