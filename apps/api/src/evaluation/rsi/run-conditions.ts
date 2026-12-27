/**
 * 실행 조건 — 계획(EvaluationPlan)에는 없지만 결과를 바꿀 수 있는 것. 시작할 때 기록에 적고, 끊긴 평가를 이을 때 견준다.
 *
 * 도중의 결과를 보고 제한 시간을 늘리거나 코드·환경을 바꿔 이으면, 유리한 쪽으로 조건을 고른 평가가 평범한 기록 하나로 남는다.
 * 값은 적지 않는다 — 환경 변수는 이름과 값의 해시만, 비밀은 있다는 것만 적는다.
 *
 * @module evaluation/rsi/run-conditions
 */
import { execFile, spawn } from 'child_process';
import { createHash } from 'crypto';
import { readFile, readlink } from 'fs/promises';
import { join } from 'path';
import { promisify } from 'util';
import { envFilePath, parseEnvFile } from '../../config/env-file';
import type { RsiRunConditions } from '../../data/repositories/rsi-evaluation-repository';
import { envSecretValues } from '../redteam/redteam-evaluator';

const HASH_CHARS = 16;
const SECRET = 'secret';
/** 실행마다 다르거나 결과에 닿지 않는 것 */
const IGNORED_ENV: readonly string[] = ['OMK_LEASE_INSTANCE', 'LOG_LEVEL'];
/** 이 모양의 이름만 견준다 — PATH·HOME·PWD 같은 셸의 것은 이름에 밑줄이 없다 */
const ENV_NAME_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
/** 평가가 돌리는 코드가 있는 곳 */
const SOURCE_DIRS = ['apps/api/src', 'packages'];
/** 숨긴 파일의 이름은 이만큼만 적는다 — 하나라도 있으면 막는다 */
const HIDDEN_FILES_LISTED = 5;
/** git ls-files -v 에서 평범한 추적 파일의 표시. S 는 skip-worktree, 소문자는 assume-unchanged — git diff 가 그 파일의 변경을 보지 않는다 */
const TRACKED_MARK = 'H';
/** 저장소 설정으로 변경을 감추지 못하게 한다 — 파일 감시 훅의 답이나 줄인 시각 비교를 믿지 않는다 */
const GIT_LOOKS = ['-c', 'core.fsmonitor=false', '-c', 'core.checkStat=default', '-c', 'core.trustctime=true'];
/** 빈 값으로 준 환경 변수 — 설정 로더는 파일의 값을 쓰지만 process.env 를 바로 읽는 코드는 빈 값을 본다 */
const EMPTY_GIVEN = ':empty';
const MODEL_SERVER_ENV = 'LLM_BASE_URL';
const URL_WITH_PASSWORD_RE = /:\/\/[^/@\s]*:[^/@\s]*@/;

const digest = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, HASH_CHARS);
const isSecret = (name: string, value: string): boolean => envSecretValues({ [name]: value }, 1).length > 0 || URL_WITH_PASSWORD_RE.test(value);

/** PURE: 견주기 전의 모델 서버 주소 — 앞뒤 빈칸과 끝의 / 만 뗀다. 그 밖에 다르게 적은 것은 다른 주소로 본다 */
export const bareAddress = (address: string): string => address.trim().replace(/\/+$/, '');

/** PURE: 이름 → 값의 해시. 코드가 읽는 이름만 남긴다. 값은 설정 로더(config/env)와 같이 고른다 — process.env 가 비어 있으면 파일의 것이다 */
export function envFingerprint(env: NodeJS.ProcessEnv, fileEnv: Readonly<Record<string, string>>, readBySource: ReadonlySet<string>): Record<string, string> {
    return Object.fromEntries([...new Set([...Object.keys(env), ...Object.keys(fileEnv)])]
        .filter((name) => readBySource.has(name) && !IGNORED_ENV.includes(name))
        .sort()
        .flatMap((name) => {
            const given = env[name] || fileEnv[name] || '';
            const value = name === MODEL_SERVER_ENV ? bareAddress(given) : given;
            // 파일의 값은 설정을 읽는 순간 process.env 로 옮겨진다 — 그 앞뒤로 읽어도 같아야 한다
            const empty = (env[name] ?? fileEnv[name]) === '' ? EMPTY_GIVEN : '';
            return value || empty ? [[name, `${value && (isSecret(name, value) ? SECRET : digest(value))}${empty}`]] : [];
        }));
}

const SYMLINK_MODE = '120000';
/** 한꺼번에 여는 파일 수 */
const READ_BATCH = 64;

/** 커밋의 blob id 와 같은 방법으로 낸 해시 — 저장소의 필터(clean)·줄 끝 변환을 거치지 않는다 */
function blobId(content: Buffer, like: string): string {
    return createHash(like.length === 40 ? 'sha1' : 'sha256').update(`blob ${content.length}\0`).update(content).digest('hex');
}

/**
 * 디스크의 바이트가 커밋한 것과 다른 추적 파일 — 처음 몇 개의 이름. git 에게 묻지 않고 직접 견준다: 로컬 clean 필터(.git/info/attributes)나
 * 인덱스 표시를 쓰면 바뀐 파일을 git diff 가 바뀌지 않았다고 답하게 할 수 있다.
 */
async function unlikeHead(repoRoot: string): Promise<string[]> {
    const { stdout } = await promisify(execFile)('git', ['--no-replace-objects', 'ls-tree', '-r', '-z', 'HEAD'], { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 });
    const files = stdout.split('\0').filter(Boolean).flatMap((line) => {
        const at = line.indexOf('\t');
        const [mode, type, id] = line.slice(0, at).split(' ');
        return type === 'blob' ? [{ mode, id, name: line.slice(at + 1) }] : [];
    });
    const differs = async ({ mode, id, name }: (typeof files)[number]): Promise<boolean> => {
        const file = join(repoRoot, name);
        try {
            return blobId(mode === SYMLINK_MODE ? Buffer.from(await readlink(file)) : await readFile(file), id) !== id;
        } catch {
            return true;
        }
    };
    const found: string[] = [];
    for (let i = 0; i < files.length && found.length < HIDDEN_FILES_LISTED; i += READ_BATCH) {
        const batch = files.slice(i, i + READ_BATCH);
        const changed = await Promise.all(batch.map(differs));
        found.push(...batch.filter((_, k) => changed[k]).map((f) => f.name));
    }
    return found.slice(0, HIDDEN_FILES_LISTED);
}

/** git 이 변경을 보지 않게 표시해 둔 추적 파일 — 처음 몇 개의 이름 */
async function markedFiles(repoRoot: string): Promise<string[]> {
    const { stdout } = await promisify(execFile)('git', ['ls-files', '-v', '-z'], { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 });
    return stdout.split('\0').filter((line) => line && line[0] !== TRACKED_MARK).slice(0, HIDDEN_FILES_LISTED).map((line) => line.slice(2));
}

/** 커밋하지 않은 추적 파일 변경의 해시 — 없으면 null. 변경이 클 수 있어 모으지 않고 흘려 읽는다 */
function localChangesOf(repoRoot: string): Promise<string | null> {
    return new Promise((resolve, reject) => {
        const child = spawn('git', [...GIT_LOOKS, 'diff', 'HEAD', '--binary', '--no-ext-diff', '--no-textconv', '--no-color'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'] });
        const hash = createHash('sha256');
        let size = 0;
        child.stdout.on('data', (chunk: Buffer) => { size += chunk.length; hash.update(chunk); });
        child.on('error', reject);
        child.on('close', (code) => (code === 0 ? resolve(size ? hash.digest('hex').slice(0, HASH_CHARS) : null) : reject(new Error(`git diff 가 ${code} 로 끝났다`))));
    });
}

/** 지금 있는 환경 변수 가운데 이름이 소스에 나오는 것 */
async function namesInSource(repoRoot: string, names: readonly string[]): Promise<Set<string>> {
    if (!names.length) return new Set();
    try {
        const { stdout } = await promisify(execFile)('git', ['grep', '-hoIwE', names.join('|'), '--', ...SOURCE_DIRS], { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 });
        return new Set(stdout.split('\n').filter(Boolean));
    } catch (e) {
        // 1 은 하나도 없다는 뜻이다
        if ((e as { code?: unknown }).code === 1) return new Set();
        throw e;
    }
}

/** 지금의 실행 조건. git 을 읽지 못하면 commit 이 null 이다 — 봉인은 그때 열리지 않는다 */
export async function readRunConditions(o: { repoRoot: string; env: NodeJS.ProcessEnv; envFile?: string; timeoutMs: number; maxTokensPerCase: number }): Promise<RsiRunConditions> {
    const limits = { timeoutMs: o.timeoutMs, maxTokensPerCase: o.maxTokensPerCase };
    const fileEnv = parseEnvFile(o.envFile ?? envFilePath());
    const given = [...new Set([...Object.keys(o.env), ...Object.keys(fileEnv)])].filter((n) => ENV_NAME_RE.test(n));
    try {
        const { stdout } = await promisify(execFile)('git', ['rev-parse', 'HEAD'], { cwd: o.repoRoot });
        const [localChanges, marked, names] = await Promise.all([localChangesOf(o.repoRoot), markedFiles(o.repoRoot), namesInSource(o.repoRoot, given)]);
        // git 이 변경을 알아챘으면 그것으로 이미 드러난 것이다 — 바뀐 것이 없다고 할 때만 직접 견준다
        const hiddenFiles = marked.length || localChanges !== null ? marked : await unlikeHead(o.repoRoot);
        return { commit: stdout.trim() || null, localChanges, hiddenFiles, ...limits, env: envFingerprint(o.env, fileEnv, names) };
    } catch {
        return { commit: null, localChanges: null, hiddenFiles: [], ...limits, env: {} };
    }
}

const hiddenProblem = ({ hiddenFiles }: Pick<RsiRunConditions, 'hiddenFiles'>): string | null => (hiddenFiles.length
    ? `git 이 변경을 알려 주지 않는 파일이 있다(${hiddenFiles.join(', ')}) — 표시한 것이면 git update-index --no-skip-worktree --no-assume-unchanged 로 풀고, 내용이 커밋과 다르면 로컬 필터(.git/info/attributes)를 지운다` : null);

/** PURE: 봉인·앵커를 이 조건으로 열거나 이을 수 없는 이유 — 무엇으로 쟀는지 나중에 확인할 수 있어야 한다 */
export function sealedConditionsRefusal(c: Pick<RsiRunConditions, 'commit' | 'localChanges' | 'hiddenFiles'>): string | null {
    if (c.commit === null) return '지금 커밋을 알 수 없다(git 을 읽지 못했다) — 봉인은 어느 코드로 쟀는지 남아야 열린다';
    return c.localChanges === null ? hiddenProblem(c) : '커밋하지 않은 변경이 있다 — 봉인은 커밋한 그대로의 코드로만 연다';
}

const isText = (v: unknown): v is string => typeof v === 'string';

/** PURE: 기록에 적힌 실행 조건인가 — JSON 으로 저장된 것이라 모양을 믿지 않는다 */
function isRunConditions(v: unknown): v is RsiRunConditions {
    if (typeof v !== 'object' || v === null) return false;
    const c = v as Partial<Record<keyof RsiRunConditions, unknown>>;
    return (c.commit === null || isText(c.commit)) && (c.localChanges === null || isText(c.localChanges)) && Array.isArray(c.hiddenFiles) && c.hiddenFiles.every(isText)
        && Number.isFinite(c.timeoutMs) && Number.isFinite(c.maxTokensPerCase) && typeof c.env === 'object' && c.env !== null && Object.values(c.env).every(isText);
}

/** PURE: 시작할 때와 조건이 달라졌나 — 같으면 null */
export function changedConditions(started: RsiRunConditions | undefined, now: RsiRunConditions): string | null {
    if (!started) return '시작할 때의 실행 조건이 기록에 없다';
    if (!isRunConditions(started)) return '시작할 때의 실행 조건을 읽을 수 없다(기록의 모양이 다르다)';
    if (started.commit === null || now.commit === null) return '커밋을 알 수 없어 같은 코드인지 확인할 수 없다';
    if (started.commit !== now.commit) return `시작할 때와 커밋이 다르다(시작 ${started.commit.slice(0, HASH_CHARS)}, 지금 ${now.commit.slice(0, HASH_CHARS)})`;
    if (started.localChanges !== now.localChanges) return '시작할 때와 커밋하지 않은 변경이 다르다';
    const hidden = hiddenProblem(started) ?? hiddenProblem(now);
    if (hidden) return hidden;
    if (started.timeoutMs !== now.timeoutMs) return `시작할 때와 제한 시간이 다르다(--timeout-ms ${started.timeoutMs} → ${now.timeoutMs})`;
    if (started.maxTokensPerCase !== now.maxTokensPerCase) return `시작할 때와 케이스당 토큰 상한이 다르다(--max-tokens-per-case ${started.maxTokensPerCase} → ${now.maxTokensPerCase})`;
    const names = [...new Set([...Object.keys(started.env), ...Object.keys(now.env)])].filter((n) => started.env[n] !== now.env[n]).sort();
    return names.length ? `시작할 때와 환경 변수가 다르다(${names.join(', ')})` : null;
}

/** 앞 단계를 잰 서버로 되돌릴 수 없을 때 할 일 — 탐색은 다시 잴 수 있고 봉인은 다시 열 수 없다 */
const SERVER_STAGES = {
    pilot: { label: '탐색', missing: '탐색부터 다시 잰다', password: '주소에서 빼고 LLM_API_KEY 로 준 뒤 탐색부터 다시 잰다', changed: '탐색 때의 주소로 되돌리거나 탐색부터 다시 잰다' },
    sealed: {
        label: '봉인', missing: '앵커를 열지 않는다. --stage abandon 으로 끝낸다',
        password: '주소에서 빼고 LLM_API_KEY 로 준다. 봉인 때의 주소에 들어 있었으면 --stage abandon 으로 끝낸다',
        changed: '앵커는 봉인을 잰 서버로만 연다. 봉인 때의 주소로 되돌리거나, 되돌릴 수 없으면 --stage abandon 으로 끝낸다',
    },
} as const;

/**
 * PURE: 앞 단계(stage)를 잰 모델 서버가 지금의 것과 달라 다음 단계를 열 수 없는 이유 — 다른 서버로 잰 탐색은 이 서버에서 통과했다는 근거가 아니고,
 * 봉인과 앵커를 다른 서버로 재면 한 판정에 두 서버의 결과가 섞인다. 주소의 해시만 견준다.
 * API 키만 바뀐 것은 막지 않는다. 주소를 적지 않았으면 기본 주소다 — 읽은 기록에 이름이 없는 것과, 기록이 없거나 환경을 읽지 못한 것은 다르다.
 */
export function modelServerRefusal(measured: RsiRunConditions | undefined, now: RsiRunConditions, stage: keyof typeof SERVER_STAGES): string | null {
    const { label, missing, password, changed } = SERVER_STAGES[stage];
    if (!isRunConditions(measured) || measured.commit === null) return `${label}을 잴 때의 모델 서버가 기록에 없다 — ${missing}`;
    if (now.commit === null) return '지금의 모델 서버를 알 수 없다(실행 조건을 읽지 못했다)';
    const [then, current] = [measured.env[MODEL_SERVER_ENV], now.env[MODEL_SERVER_ENV]];
    if ([then, current].some((v) => v?.startsWith(SECRET))) return `모델 서버의 주소(${MODEL_SERVER_ENV})에 비밀번호가 들어 있어 ${label} 때와 견줄 수 없다 — ${password}`;
    return then === current ? null : `모델 서버의 주소(${MODEL_SERVER_ENV})가 ${label}을 잴 때와 다르다 — ${changed}`;
}
