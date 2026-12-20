/**
 * 깨진 실행기(npx) 캐시 판정 — `_npx/<16진 해시>/package.json` 을 못 읽은 ENOENT 만 `broken_runner_cache` (2026-12-20).
 * 운영 desktop-commander: 설치가 끊겨 package.json 없이 node_modules 만 남은 폴더 때문에 연결 4번 연속 실패.
 */
import { brokenNpxCache, classifyConnectError, withStderrCause } from '../connect-error';

/** 운영에서 본 npm 출력 그대로(해시만 같은 모양) */
const NPM_BROKEN_CACHE_TAIL = [
    'npm error code ENOENT',
    'npm error syscall open',
    'npm error path /home/node/.cache/npm/_npx/d48a43ed96baaf3a/package.json',
    'npm error errno -2',
    "npm error enoent Could not read package.json: Error: ENOENT: no such file or directory, open '/home/node/.cache/npm/_npx/d48a43ed96baaf3a/package.json'",
    'npm error enoent This is related to npm not being able to find a file.',
    'npm error enoent',
    'npm error A complete log of this run can be found in: /home/node/.cache/npm/_logs/2026-12-20T01_02_03_456Z-debug-0.log',
].join('\n');

/** SDK 가 자식 종료 때 주는 문구 + 감독기가 붙이는 서버 출력 요약 — 실제 연결 실패와 같은 모양 */
const exited = (tail: string, base = 'MCP error -32000: Connection closed'): unknown => withStderrCause(new Error(base), tail);

describe('깨진 실행기 캐시 판정', () => {
    it('운영 출력 — broken_runner_cache 이고 캐시 폴더·지울 폴더 이름을 뽑는다', () => {
        const err = exited(NPM_BROKEN_CACHE_TAIL);
        expect(classifyConnectError(err, { remote: false }).code).toBe('broken_runner_cache');
        expect(brokenNpxCache(err)).toEqual({ cacheDir: '/home/node/.cache/npm', entry: 'd48a43ed96baaf3a' });
    });

    it('오류 문구(앞부분)가 길어 저장용 message(300자)에서 출력이 잘려도 원문에서 뽑는다', () => {
        const err = exited(NPM_BROKEN_CACHE_TAIL, `MCP error -32000: Connection closed ${'x'.repeat(300)}`);
        expect(classifyConnectError(err, { remote: false }).message).not.toContain('_npx');
        expect(brokenNpxCache(err)?.entry).toBe('d48a43ed96baaf3a');
    });

    it('호스트 npx 의 캐시 경로도 판정은 같다 — 지울지는 정리 쪽이 캐시 폴더로 가른다', () => {
        const err = exited("npm error enoent Could not read package.json: Error: ENOENT: no such file or directory, open '/Users/user/.npm/_npx/0f1e2d3c/package.json'");
        expect(classifyConnectError(err, { remote: false }).code).toBe('broken_runner_cache');
        expect(brokenNpxCache(err)).toEqual({ cacheDir: '/Users/user/.npm', entry: '0f1e2d3c' });
    });

    it.each([
        ['패키지 안의 package.json(해시 아래 더 깊은 경로)', "npm error enoent ENOENT: no such file or directory, open '/home/node/.cache/npm/_npx/d48a43ed96baaf3a/node_modules/pkg/package.json'"],
        ['_npx 밖의 package.json', "Error: ENOENT: no such file or directory, open '/home/node/package.json'"],
        ['package-lock.json', 'npm error enoent ENOENT: no such file or directory, open /home/node/.cache/npm/_npx/d48a43ed96baaf3a/package-lock.json'],
        ['package.json 뒤에 더 붙은 이름', 'npm error enoent ENOENT: open /home/node/.cache/npm/_npx/d48a43ed96baaf3a/package.json.bak'],
        ['ENOENT 가 아닌 오류(같은 경로)', 'npm error code EACCES | npm error path /home/node/.cache/npm/_npx/d48a43ed96baaf3a/package.json'],
        ['다른 파일을 못 찾은 ENOENT', "Error: ENOENT: no such file or directory, open '/home/node/.cache/plugin-data/config.json'"],
    ])('비슷하지만 다른 실패 — %s 는 broken_runner_cache 가 아니다', (_name, tail) => {
        const err = exited(tail);
        expect(classifyConnectError(err, { remote: false }).code).toBe('process_exited');
        expect(brokenNpxCache(err)).toBeNull();
    });

    it.each([
        ['상위 폴더로 올라가는 경로', 'npm error enoent ENOENT: open /home/node/.cache/npm/_npx/../../package.json'],
        ['해시 아래에서 되돌아오는 경로', 'npm error enoent ENOENT: open /home/node/.cache/npm/_npx/abc/../package.json'],
        ['16진이 아닌 이름', 'npm error enoent ENOENT: open /home/node/.cache/npm/_npx/zz-top/package.json'],
        ['대문자 16진', 'npm error enoent ENOENT: open /home/node/.cache/npm/_npx/D48A43ED/package.json'],
        ['65자 해시', `npm error enoent ENOENT: open /home/node/.cache/npm/_npx/${'a'.repeat(65)}/package.json`],
        ['_npx 로 끝나는 다른 폴더', 'npm error enoent ENOENT: open /home/node/.cache/npm/my_npx/abc/package.json'],
    ])('이상한 해시 경로 — %s 는 판정하지 않고 지울 이름도 없다', (_name, tail) => {
        const err = exited(tail);
        expect(classifyConnectError(err, { remote: false }).code).toBe('process_exited');
        expect(brokenNpxCache(err)).toBeNull();
    });

    it('오류 문구(앞부분)의 원인이 먼저다 — 시간 초과는 출력에 깨진 캐시가 있어도 timeout', () => {
        const err = exited(NPM_BROKEN_CACHE_TAIL, 'Request timed out');
        expect(classifyConnectError(err, { remote: false }).code).toBe('timeout');
        expect(brokenNpxCache(err)).toBeNull();
    });

    it('서버 출력이 없으면 판정하지 않는다 — 오류 문구에만 경로가 있어도 unknown', () => {
        const err = new Error('ENOENT /home/node/.cache/npm/_npx/d48a43ed96baaf3a/package.json');
        expect(classifyConnectError(err, { remote: false }).code).toBe('unknown');
        expect(brokenNpxCache(err)).toBeNull();
    });
});
