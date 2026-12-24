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
import * as path from 'path';
import { promisify } from 'util';
import { parseEnvFile } from '../../config/env-file';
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
const URL_WITH_PASSWORD_RE = /:\/\/[^/@\s]*:[^/@\s]*@/;

const digest = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, HASH_CHARS);
const isSecret = (name: string, value: string): boolean => envSecretValues({ [name]: value }, 1).length > 0 || URL_WITH_PASSWORD_RE.test(value);

/** PURE: 이름 → 값의 해시. 코드가 읽는 이름만 남긴다 */
export function envFingerprint(env: NodeJS.ProcessEnv, readBySource: ReadonlySet<string>): Record<string, string> {
    return Object.fromEntries(Object.entries(env)
        .filter((e): e is [string, string] => Boolean(e[1]) && readBySource.has(e[0]) && !IGNORED_ENV.includes(e[0]))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, value]) => [name, isSecret(name, value) ? SECRET : digest(value)]));
}

/** 커밋하지 않은 추적 파일 변경의 해시 — 없으면 null. 변경이 클 수 있어 모으지 않고 흘려 읽는다 */
function localChangesOf(repoRoot: string): Promise<string | null> {
    return new Promise((resolve, reject) => {
        const child = spawn('git', ['diff', 'HEAD', '--binary', '--no-ext-diff', '--no-textconv', '--no-color'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'] });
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
export async function readRunConditions(o: { repoRoot: string; env: NodeJS.ProcessEnv; timeoutMs: number; maxTokensPerCase: number }): Promise<RsiRunConditions> {
    const limits = { timeoutMs: o.timeoutMs, maxTokensPerCase: o.maxTokensPerCase };
    // 설정 로더는 apps/api/.env 도 읽는다 — process.env 가 먼저다
    const env = { ...parseEnvFile(path.join(o.repoRoot, 'apps/api/.env')), ...o.env };
    try {
        const { stdout } = await promisify(execFile)('git', ['rev-parse', 'HEAD'], { cwd: o.repoRoot });
        const [localChanges, names] = await Promise.all([localChangesOf(o.repoRoot), namesInSource(o.repoRoot, Object.keys(env).filter((n) => ENV_NAME_RE.test(n)))]);
        return { commit: stdout.trim() || null, localChanges, ...limits, env: envFingerprint(env, names) };
    } catch {
        return { commit: null, localChanges: null, ...limits, env: {} };
    }
}

/** PURE: 봉인·앵커를 이 조건으로 열거나 이을 수 없는 이유 — 무엇으로 쟀는지 나중에 확인할 수 있어야 한다 */
export function sealedConditionsRefusal(c: Pick<RsiRunConditions, 'commit' | 'localChanges'>): string | null {
    if (c.commit === null) return '지금 커밋을 알 수 없다(git 을 읽지 못했다) — 봉인은 어느 코드로 쟀는지 남아야 열린다';
    return c.localChanges === null ? null : '커밋하지 않은 변경이 있다 — 봉인은 커밋한 그대로의 코드로만 연다';
}

/** PURE: 시작할 때와 조건이 달라졌나 — 같으면 null */
export function changedConditions(started: RsiRunConditions | undefined, now: RsiRunConditions): string | null {
    if (!started) return '시작할 때의 실행 조건이 기록에 없다';
    if (started.commit === null || now.commit === null) return '커밋을 알 수 없어 같은 코드인지 확인할 수 없다';
    if (started.commit !== now.commit) return `시작할 때와 커밋이 다르다(시작 ${started.commit.slice(0, HASH_CHARS)}, 지금 ${now.commit.slice(0, HASH_CHARS)})`;
    if (started.localChanges !== now.localChanges) return '시작할 때와 커밋하지 않은 변경이 다르다';
    if (started.timeoutMs !== now.timeoutMs) return `시작할 때와 제한 시간이 다르다(--timeout-ms ${started.timeoutMs} → ${now.timeoutMs})`;
    if (started.maxTokensPerCase !== now.maxTokensPerCase) return `시작할 때와 케이스당 토큰 상한이 다르다(--max-tokens-per-case ${started.maxTokensPerCase} → ${now.maxTokensPerCase})`;
    const names = [...new Set([...Object.keys(started.env), ...Object.keys(now.env)])].filter((n) => started.env[n] !== now.env[n]).sort();
    return names.length ? `시작할 때와 환경 변수가 다르다(${names.join(', ')})` : null;
}
