/** 실행 조건 — 결과를 바꿀 수 있는 것이 달라지면 알아채는지. 임시 git 저장소로 본다. */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { changedConditions, envFingerprint, readRunConditions, sealedConditionsRefusal } from '../run-conditions';

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-conditions-'));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-no-git-'));
const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=name@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
const source = path.join(repo, 'apps/api/src/a.ts');

beforeAll(() => {
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, 'export const a = [process.env.OMK_LONG_TIMEOUT_MS, process.env.API_SECRET, process.env.OMK_FROM_FILE, process.env.LOG_LEVEL];\n');
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'init');
});
afterAll(() => { for (const dir of [repo, outside]) fs.rmSync(dir, { recursive: true }); });
afterEach(() => { git('checkout', '-q', '--', '.'); fs.rmSync(path.join(repo, 'apps/api/.env'), { force: true }); });

const read = (env: Record<string, string> = {}, over: object = {}) => readRunConditions({ repoRoot: repo, env: env as NodeJS.ProcessEnv, timeoutMs: 1, maxTokensPerCase: 2, ...over });

test('같은 조건이면 달라진 것이 없고, 커밋한 그대로면 봉인을 막지 않는다', async () => {
    const started = await read({ OMK_LONG_TIMEOUT_MS: '5' });
    expect(started).toMatchObject({ commit: git('rev-parse', 'HEAD'), localChanges: null, timeoutMs: 1, maxTokensPerCase: 2 });
    expect(changedConditions(started, await read({ OMK_LONG_TIMEOUT_MS: '5' }))).toBeNull();
    expect(sealedConditionsRefusal(started)).toBeNull();
    // 기록(JSON)에서 읽어도 같다
    expect(changedConditions(JSON.parse(JSON.stringify(started)), await read({ OMK_LONG_TIMEOUT_MS: '5' }))).toBeNull();
});

test('추적 파일의 커밋하지 않은 변경은 내용까지 견준다. 스테이지에 올린 것도 변경이고, 추적하지 않는 파일은 아니다', async () => {
    fs.writeFileSync(path.join(repo, 'note.txt'), 'x');
    const clean = await read();
    expect(clean.localChanges).toBeNull();
    fs.rmSync(path.join(repo, 'note.txt'));
    fs.appendFileSync(source, '// 1\n');
    const one = await read();
    expect(sealedConditionsRefusal(one)).toMatch(/커밋하지 않은 변경/);
    expect(changedConditions(clean, one)).toMatch(/커밋하지 않은 변경이 다르다/);
    git('add', '.');
    expect((await read()).localChanges).toBe(one.localChanges);
    git('reset', '-q');
    fs.appendFileSync(source, '// 2\n');
    expect(changedConditions(one, await read())).toMatch(/커밋하지 않은 변경이 다르다/);
});

test('소스가 읽는 환경 변수만, 값은 해시로, 비밀은 있다는 것만 적는다', async () => {
    fs.writeFileSync(path.join(repo, 'apps/api/.env'), 'OMK_FROM_FILE=7\n');
    const { env } = await read({ OMK_LONG_TIMEOUT_MS: '600000', API_SECRET: 'top-secret-value', LOG_LEVEL: 'warn', OMK_UNREAD: '1', HOME: '/x' });
    expect(Object.keys(env)).toEqual(['API_SECRET', 'OMK_FROM_FILE', 'OMK_LONG_TIMEOUT_MS']);
    expect(env.API_SECRET).toBe('secret');
    expect(JSON.stringify(env)).not.toMatch(/600000|top-secret/);
    const started = await read({ OMK_LONG_TIMEOUT_MS: '1', LOG_LEVEL: 'warn', OMK_UNREAD: '1' });
    expect(changedConditions(started, await read({ OMK_LONG_TIMEOUT_MS: '1', LOG_LEVEL: 'debug', OMK_UNREAD: '2' }))).toBeNull();
    expect(changedConditions(started, await read({ OMK_LONG_TIMEOUT_MS: '2' }))).toMatch(/환경 변수가 다르다\(OMK_LONG_TIMEOUT_MS\)/);
});

test('비밀번호가 든 주소도 비밀로 본다', () => {
    const names = new Set(['DATABASE_URL', 'LLM_BASE_URL']);
    const print = (database: string) => envFingerprint({ DATABASE_URL: database, LLM_BASE_URL: 'http://localhost:4000' } as unknown as NodeJS.ProcessEnv, names);
    expect(print('postgresql://user:one@localhost/db')).toEqual({ DATABASE_URL: 'secret', LLM_BASE_URL: expect.stringMatching(/^[0-9a-f]{16}$/) });
});

test('git 을 읽지 못하면 커밋을 모르는 것이다 — 둘 다 몰라도 같다고 하지 않고, 봉인을 막는다', async () => {
    const unknown = await read({}, { repoRoot: outside });
    expect(unknown).toMatchObject({ commit: null, timeoutMs: 1 });
    expect(changedConditions(unknown, unknown)).toMatch(/커밋을 알 수 없어/);
    expect(sealedConditionsRefusal(unknown)).toMatch(/커밋을 알 수 없다/);
    expect(changedConditions(undefined, unknown)).toMatch(/기록에 없다/);
});
