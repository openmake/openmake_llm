/** 실행 조건 — 결과를 바꿀 수 있는 것이 달라지면 알아채는지. 임시 git 저장소로 본다. */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { envFilePath } from '../../../config/env-file';
import type { RsiRunConditions } from '../../../data/repositories/rsi-evaluation-repository';
import { changedConditions, envFingerprint, modelServerRefusal, readRunConditions, sealedConditionsRefusal } from '../run-conditions';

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

const read = (env: Record<string, string> = {}, over: object = {}) => readRunConditions({ repoRoot: repo, env: env as NodeJS.ProcessEnv, timeoutMs: 1, maxTokensPerCase: 2, envFile: path.join(repo, 'apps/api/.env'), ...over });

test('같은 조건이면 달라진 것이 없고, 커밋한 그대로면 봉인을 막지 않는다', async () => {
    const started = await read({ OMK_LONG_TIMEOUT_MS: '5' });
    expect(started).toMatchObject({ commit: git('rev-parse', 'HEAD'), localChanges: null, hiddenFiles: [], timeoutMs: 1, maxTokensPerCase: 2 });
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

test.each([['skip-worktree', '--skip-worktree', '--no-skip-worktree'], ['assume-unchanged', '--assume-unchanged', '--no-assume-unchanged']])(
    '변경을 감추는 표시(%s)가 붙은 추적 파일이 있으면 봉인을 막는다 — git diff 는 그 변경을 보지 못한다', async (_n, mark, unmark) => {
        const clean = await read();
        git('update-index', mark, 'apps/api/src/a.ts');
        try {
            fs.appendFileSync(source, '// 숨은 변경\n');
            const hidden = await read();
            expect(hidden).toMatchObject({ localChanges: null, hiddenFiles: ['apps/api/src/a.ts'] });
            expect(sealedConditionsRefusal(hidden)).toMatch(/apps\/api\/src\/a\.ts/);
            expect(changedConditions(clean, hidden)).toMatch(/apps\/api\/src\/a\.ts/);
        } finally {
            git('update-index', unmark, 'apps/api/src/a.ts');
        }
    });

test('저장소 안의 필터가 커밋한 내용을 대신 내놓아도 디스크의 내용을 커밋과 견주어 봉인을 막는다', async () => {
    fs.writeFileSync(path.join(repo, 'apps/api/src/kept.sh'), 'echo 1\n', { mode: 0o755 });
    fs.symlinkSync('a.ts', path.join(repo, 'apps/api/src/link'));
    git('add', '.');
    git('commit', '-q', '-m', 'more');
    const clean = await read();
    expect(clean).toMatchObject({ localChanges: null, hiddenFiles: [] });
    const attributes = path.join(repo, '.git/info/attributes');
    fs.mkdirSync(path.dirname(attributes), { recursive: true });
    fs.writeFileSync(attributes, '* filter=hide\n');
    git('config', 'filter.hide.clean', 'git show HEAD:%f');
    const original = fs.readFileSync(source, 'utf8');
    try {
        fs.appendFileSync(source, '// 필터가 감춘 변경\n');
        // git 은 달라진 것이 없다고 한다
        expect(git('diff', 'HEAD')).toBe('');
        const hidden = await read();
        expect(hidden).toMatchObject({ localChanges: null, hiddenFiles: ['apps/api/src/a.ts'] });
        expect(sealedConditionsRefusal(hidden)).toMatch(/apps\/api\/src\/a\.ts/);
        expect(changedConditions(clean, hidden)).toMatch(/apps\/api\/src\/a\.ts/);
    } finally {
        fs.rmSync(attributes);
        git('config', '--remove-section', 'filter.hide');
        fs.writeFileSync(source, original);
    }
});

test('저장소 설정이 파일 감시 훅의 답을 믿게 해 두어도 변경을 본다', async () => {
    const hook = path.join(outside, 'nothing-changed.sh');
    fs.writeFileSync(hook, '#!/bin/sh\nprintf "token\\0"\n', { mode: 0o755 });
    git('config', 'core.fsmonitor', hook);
    git('status');
    try {
        fs.appendFileSync(source, '// 훅이 모르는 변경\n');
        expect((await read()).localChanges).not.toBeNull();
    } finally {
        git('config', '--unset', 'core.fsmonitor');
    }
});

test('기록에 적힌 조건의 모양이 다르면 던지지 않고 거절한다', async () => {
    const now = await read();
    for (const broken of [{}, null, [], 'x', { ...now, env: null }, { ...now, env: { A_B: 1 } }, { ...now, hiddenFiles: undefined }]) {
        expect(changedConditions(broken as unknown as RsiRunConditions, now)).toMatch(/실행 조건/);
    }
});

test('설정 파일은 로더와 같은 것을 읽는다 — 실행한 폴더의 .env 가 먼저다', async () => {
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(outside);
    const own = path.join(outside, '.env');
    try {
        expect(envFilePath()).not.toBe(own);
        fs.writeFileSync(own, 'OMK_FROM_FILE=7\n');
        expect(envFilePath()).toBe(own);
        const started = await read({}, { envFile: undefined });
        expect(Object.keys(started.env)).toEqual(['OMK_FROM_FILE']);
        fs.writeFileSync(own, 'OMK_FROM_FILE=8\n');
        expect(changedConditions(started, await read({}, { envFile: undefined }))).toMatch(/OMK_FROM_FILE/);
    } finally {
        cwd.mockRestore();
        fs.rmSync(own, { force: true });
    }
});

test('빈 값으로 준 환경 변수 — 설정 로더처럼 파일의 값을 보되, 비워 준 것도 조건으로 적는다', () => {
    const names = new Set(['OMK_A']);
    const [unset, empty, file, both] = [{}, { OMK_A: '' }, {}, { OMK_A: '' }].map((env, i) => envFingerprint(env as NodeJS.ProcessEnv, i > 1 ? { OMK_A: '3' } : {}, names));
    expect(unset).toEqual({});
    expect(Object.keys(empty)).toEqual(['OMK_A']);
    expect(both.OMK_A.startsWith(file.OMK_A)).toBe(true);
    expect(new Set([empty.OMK_A, file.OMK_A, both.OMK_A]).size).toBe(3);
    // 설정을 읽으면 파일의 값이 process.env 로 옮겨진다. 평가를 시작할 때와 끝낼 때 사이에 옮겨져도 바뀐 것이 아니다
    for (const OMK_A of ['', '3']) expect(envFingerprint({ OMK_A } as unknown as NodeJS.ProcessEnv, { OMK_A }, names)).toEqual(envFingerprint({} as NodeJS.ProcessEnv, { OMK_A }, names));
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
    const print = (database: string) => envFingerprint({ DATABASE_URL: database, LLM_BASE_URL: 'http://localhost:4000' } as unknown as NodeJS.ProcessEnv, {}, names);
    expect(print('postgresql://user:one@localhost/db')).toEqual({ DATABASE_URL: 'secret', LLM_BASE_URL: expect.stringMatching(/^[0-9a-f]{16}$/) });
});

describe('탐색을 잰 모델 서버와 지금의 모델 서버', () => {
    const at = (env: Record<string, string>, over: Partial<RsiRunConditions> = {}): RsiRunConditions => ({
        commit: 'c1', localChanges: null, hiddenFiles: [], timeoutMs: 1, maxTokensPerCase: 2,
        env: envFingerprint(env as unknown as NodeJS.ProcessEnv, {}, new Set(['LLM_BASE_URL', 'LLM_API_KEY', 'OMK_LONG_TIMEOUT_MS'])), ...over,
    });
    const A = 'http://model-a.example:4000', B = 'http://model-b.example:4000';

    test('주소가 같으면 막지 않는다. API 키·커밋·다른 환경 변수가 바뀐 것은 여기서 보지 않는다', () => {
        expect(modelServerRefusal(at({ LLM_BASE_URL: A, LLM_API_KEY: 'key-one' }), at({ LLM_BASE_URL: A, LLM_API_KEY: 'key-two', OMK_LONG_TIMEOUT_MS: '9' }, { commit: 'c2', timeoutMs: 5 }), 'pilot')).toBeNull();
        expect(modelServerRefusal(at({ LLM_BASE_URL: A }), at({ LLM_BASE_URL: A, LLM_API_KEY: 'key-new' }), 'pilot')).toBeNull();
        // 둘 다 적지 않았으면 둘 다 기본 주소다
        expect(modelServerRefusal(at({}), at({}), 'pilot')).toBeNull();
    });

    test('주소 끝의 / 와 앞뒤 빈칸만 가리지 않는다 — 이어 돌릴 때도 같다. 그 밖에 다르게 적은 것은 다른 주소다', () => {
        for (const same of [`${A}/`, `${A}//`, ` ${A} `]) {
            expect(modelServerRefusal(at({ LLM_BASE_URL: A }), at({ LLM_BASE_URL: same }), 'sealed')).toBeNull();
            expect(changedConditions(at({ LLM_BASE_URL: same }), at({ LLM_BASE_URL: A }))).toBeNull();
        }
        for (const other of [`${A}/v1`, A.toUpperCase(), A.replace('http:', 'https:')]) expect(modelServerRefusal(at({ LLM_BASE_URL: A }), at({ LLM_BASE_URL: other }), 'sealed')).toMatch(/다르다/);
    });

    test.each<[string, RsiRunConditions | undefined, RsiRunConditions, RegExp]>([
        ['주소가 다르다', at({ LLM_BASE_URL: A }), at({ LLM_BASE_URL: B }), /LLM_BASE_URL.*다르다.*탐색부터 다시 잰다/],
        ['탐색 때는 기본 주소였다', at({}), at({ LLM_BASE_URL: B }), /다르다/],
        ['지금은 기본 주소다', at({ LLM_BASE_URL: A }), at({}), /다르다/],
        ['탐색에 실행 조건이 없다', undefined, at({ LLM_BASE_URL: A }), /기록에 없다/],
        ['탐색의 실행 조건을 읽을 수 없다', { env: null } as unknown as RsiRunConditions, at({ LLM_BASE_URL: A }), /기록에 없다/],
        ['탐색 때 환경을 읽지 못했다', at({}, { commit: null }), at({}), /기록에 없다/],
        ['지금 환경을 읽지 못했다', at({}), at({}, { commit: null }), /지금.*알 수 없/],
        ['주소에 비밀번호가 있어 값의 해시가 없다', at({ LLM_BASE_URL: 'http://user:one@model-a.example' }), at({ LLM_BASE_URL: 'http://user:one@model-b.example' }), /비밀번호.*견줄 수 없다/],
    ])('%s — 막고, 값은 적지 않는다', (_, pilot, now, reason) => {
        const text = modelServerRefusal(pilot, now, 'pilot');
        expect(text).toMatch(reason);
        expect(text).not.toMatch(/example|user:|[0-9a-f]{16}/);
    });
});

test('git 을 읽지 못하면 커밋을 모르는 것이다 — 둘 다 몰라도 같다고 하지 않고, 봉인을 막는다', async () => {
    const unknown = await read({}, { repoRoot: outside });
    expect(unknown).toMatchObject({ commit: null, timeoutMs: 1 });
    expect(changedConditions(unknown, unknown)).toMatch(/커밋을 알 수 없어/);
    expect(sealedConditionsRefusal(unknown)).toMatch(/커밋을 알 수 없다/);
    expect(changedConditions(undefined, unknown)).toMatch(/기록에 없다/);
});
