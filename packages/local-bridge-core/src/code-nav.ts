/**
 * 코드 탐색(code_nav) — grep_code·repo_map 의 디바이스측 구현 (2026-09-06).
 *
 * 왜 별도 kind 인가: 이 두 도구는 읽기 전용인데 `exec` 로 내보내면 셸 명령이라 confirmExec
 * (비우회 승인 창)를 매번 띄우고 EXEC_DENYLIST·sandbox-exec 를 거친다. 탐색 한 번에 승인이
 * 뜨면 실사용이 불가능하다. lsp_diagnostics 와 같은 취지 — **읽기 전용이고 실행 인자를
 * 디바이스가 고정 조립하면 승인 게이트 없이 처리한다**.
 *
 * 구현 원칙:
 *  - 외부 실행 파일을 쓰지 않는다(ripgrep 미설치 Mac 에서도 동일하게 동작). 셸을 거치지 않으므로
 *    명령 주입 표면이 없고, 서버가 보내는 값은 정규식·글롭·경로뿐이다.
 *  - 경로는 호출부(core.ts)가 safeFromAsync 로 스코프를 확정한 뒤 넘긴다. walk 는 심링크를
 *    따라가지 않는다(scope 밖 탈출 차단 — listAll 의 walk 와 같은 규칙). 훑은 뒤 여는 사이에 바뀐 것도
 *    따라가지 않는다 — 시작 경로를 한 번 풀어 그 실경로 아래로만 열고(open-real.ts), 열리지 않으면 뺀다(보안 점검 F-3).
 *  - 폭주 방지는 전적으로 캡이다(승인 게이트가 없으므로): 파일 수·파일 크기·매치 수·시간 예산.
 *  - 자격증명 파일(CODE_NAV_EXCLUDED_FILES)은 훑지 않는다 — 승인이 도구 단위라 사용자는 어떤
 *    파일을 읽을지 보지 못한다. 건너뛴 수는 결과에 실어 "없음" 오판을 막는다(조용한 실패 방지).
 *  - ⚠️ 정규식은 모델이 만든 값이라 파국적 백트래킹이 가능하다. 파일 크기 상한과 파일 사이
 *    데드라인 검사로 피해를 한 파일로 묶는다(한 파일 안의 백트래킹은 중단할 수 없다).
 *    깊은 판정의 스택 초과(RangeError)는 CODE_NAV_REGEX_TOO_DEEP_ERROR 문구의 요청 오류로 답한다.
 *
 * @module code-nav
 */
import { Closed } from './closed';
import * as fs from 'fs';
import * as path from 'path';
import {
    CODE_NAV_EXCLUDED_DIRS, CODE_NAV_EXCLUDED_FILES, CODE_NAV_LINE_MAX_CHARS, CODE_NAV_MAX_FILE_BYTES, CODE_NAV_MAX_FILES,
    CODE_NAV_MAX_MATCHES, CODE_NAV_MAX_PER_FILE, CODE_NAV_PATTERN_MAX_CHARS, CODE_NAV_REGEX_TOO_DEEP_ERROR, CODE_NAV_TIMEOUT_MS, codeNavBudgetMs,
    FS_OP_TIMEOUT_MS,
    SECRET_TEMPLATE_NAMES,
} from './constants';
import { isOpenedAt, openReal } from './open-real';
import type { BridgeCodeNav, BridgeMsg } from './types';

const fsp = fs.promises;

/** 글롭 → 정규식. '/' 가 없으면 파일명에만 적용한다(grep --include·rg -g 관행). */
export function globToRegExp(glob: string): { re: RegExp; basenameOnly: boolean } {
    const basenameOnly = !glob.includes('/');
    let out = '';
    for (let i = 0; i < glob.length; i++) {
        const c = glob[i];
        if (c === '*') {
            if (glob[i + 1] === '*') { out += '.*'; i++; if (glob[i + 1] === '/') i++; } else out += '[^/]*';
        } else if (c === '?') out += '[^/]';
        else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return { re: new RegExp(`^${out}$`), basenameOnly };
}

// 자격증명 이름은 대소문자 무시 — case-insensitive FS(macOS)에서 `.ENV`·`ID_RSA` 우회 차단 (서버 isSensitivePath 와 대칭)
const SECRET_FILE_RES = CODE_NAV_EXCLUDED_FILES.map((g) => new RegExp(globToRegExp(g).re.source, 'i'));

/** 자격증명 파일인지 — 파일명(basename)만 본다. 서버 셸 폴백의 rg -g '!…' 와 같은 패턴. */
export function isSecretFile(name: string): boolean {
    return SECRET_FILE_RES.some((re) => re.test(name));
}

/** 내용을 서버로 보내지 않는 파일 이름인가(read·list·diff — 보안 점검 B-5) — 자격증명 이름이되 본보기 파일은 뺀다. */
export function isReadRestricted(name: string): boolean {
    return isSecretFile(name) && !SECRET_TEMPLATE_NAMES.includes(name.toLowerCase());
}

/** 바이너리 추정 — 앞부분에 NUL 이 있으면 텍스트가 아니다(grep -I 과 같은 판정). */
function looksBinary(buf: Buffer): boolean {
    return buf.subarray(0, 8192).includes(0);
}

interface WalkResult {
    /** base 기준 상대경로(POSIX 구분자). */
    files: string[];
    truncated: boolean;
    /** 민감 파일 정책으로 건너뛴 수. */
    skipped: number;
}
/** startReal 은 훑기 시작 때 푼 실경로 — 파일은 이 아래로만 연다. 없는 경로면 빈 문자열. */
type Walked = WalkResult & { startReal: string };

/**
 * base 아래 파일을 나열한다. 제외 디렉토리·심링크는 건너뛰고, 파일 수 상한에서 자른다.
 * startAbs 가 파일이면 그 파일 하나만 대상이 된다(경로로 한 파일을 지목한 경우).
 */
export async function walkFiles(baseAbs: string, startAbs: string, deadline: number, closed = Closed.NONE): Promise<WalkResult> {
    const { files, truncated, skipped } = await walk(baseAbs, startAbs, deadline, closed);
    return { files, truncated, skipped };
}

async function walk(baseAbs: string, startAbs: string, deadline: number, closed: Closed): Promise<Walked> {
    const [startReal, baseReal] = await Promise.all([fsp.realpath(startAbs), fsp.realpath(baseAbs)]).catch(() => ['', '']);
    const none = (skipped: number): Walked => ({ files: [], startReal, truncated: false, skipped });
    const st = startReal ? await fsp.stat(startReal).catch(() => null) : null;
    if (!st) return none(0);
    const rel = (abs: string): string => path.relative(baseAbs, abs).split(path.sep).join('/');
    // 호출부의 스코프 확인 뒤에 바뀌었을 수 있다 — 여기서 푼 값으로 다시 보고, 이 값 아래로만 연다.
    if (startReal !== baseReal && !startReal.startsWith(baseReal + path.sep)) throw new Error(`심링크 스코프 탈출 거부: ${rel(startAbs)}`);
    // 시작 경로가 심링크면 가리키는 대상의 이름으로도 판정한다 — `notes.txt → .env` 를 path 로 지목하면 받은 이름만 보고 제외를
    // 지났다(훑기 중의 심링크는 따라가지 않으므로 남은 길은 시작 경로뿐, 설계 D-10). 파일·디렉터리 모두, realpath 실패는 "없음".
    const linked = path.basename(startReal) !== path.basename(startAbs) || (await fsp.lstat(startAbs).catch(() => null))?.isSymbolicLink();
    if ((linked && isSecretFile(path.basename(startReal))) || closed.has(startReal)) return none(1);
    if (st.isFile()) return isSecretFile(path.basename(startAbs)) ? none(1) : { ...none(0), files: [rel(startAbs)] };

    const files: string[] = [];
    let truncated = false;
    let skipped = 0;
    const stack: string[] = [startReal];
    while (stack.length > 0) {
        if (files.length >= CODE_NAV_MAX_FILES || Date.now() > deadline) { truncated = true; break; }
        const dir = stack.pop() as string;
        const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const e of entries) {
            if (e.isSymbolicLink()) continue;                       // 심링크는 따라가지 않는다(스코프 탈출 차단)
            // 제외 이름은 종류를 가리지 않는다 — git worktree 의 `.git` 은 디렉토리가 아니라
            // gitdir 포인터 **파일**이라, 디렉토리만 걸러내면 목록에 섞여 들어온다(라이브 실측).
            // 셸 폴백의 find -prune 은 이미 이름 기준이라 이렇게 해야 두 백엔드가 같은 결과를 낸다.
            if (CODE_NAV_EXCLUDED_DIRS.includes(e.name)) continue;
            // 자격증명 이름은 파일·디렉토리 모두 건너뛴다(항목 1건으로 셈) — 셸 폴백의 find -prune·
            // rg -g '!name' 도 디렉토리를 자르므로, 파일에만 걸면 두 백엔드 결과가 갈린다(리뷰 지적).
            // 닫힌 자리(closed.ts)도 같은 셈이다.
            if (isSecretFile(e.name) || closed.has(path.join(dir, e.name))) { skipped++; continue; }
            if (e.isDirectory()) {
                stack.push(path.join(dir, e.name));
            } else if (e.isFile()) {
                if (files.length >= CODE_NAV_MAX_FILES) { truncated = true; break; }
                files.push(rel(path.join(startAbs, path.relative(startReal, path.join(dir, e.name)))));
            }
        }
    }
    files.sort();
    return { files, startReal, truncated, skipped };
}

/**
 * 훑은 파일의 내용을 한 번 열어 읽는다. `gone` 은 그 자리에 그 파일이 없다(사라졌거나 심링크로 바뀜 — 이름도 싣지 않는다), `null` 은 있지만
 * 읽지 않았다(권한 없음·크기 상한 초과). 여는 사이 FIFO 로 바뀌어도 멈추지 않게 `O_NONBLOCK` 으로 연다.
 */
async function readWalked(baseAbs: string, startAbs: string, startReal: string, rel: string): Promise<Buffer | null | 'gone'> {
    const real = path.join(startReal, path.relative(startAbs, path.join(baseAbs, rel)));
    let fh: fs.promises.FileHandle;
    try { fh = await openReal(real, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)); } catch (e) {
        return ['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '') ? null : 'gone';
    }
    try {
        const st = await fh.stat();
        if (!st.isFile() || !(await isOpenedAt(fh, real))) return 'gone';
        return st.size > CODE_NAV_MAX_FILE_BYTES ? null : await fh.readFile().catch(() => null);
    } finally { await fh.close(); }
}

/** grep — 파일을 훑어 "상대경로:줄번호:내용" 목록을 만든다. */
async function grep(baseAbs: string, startAbs: string, m: BridgeMsg, deadline: number, closed: Closed): Promise<BridgeCodeNav> {
    const src = String(m.pattern ?? '');
    if (!src.trim()) throw new Error('pattern 이 필요합니다');
    if (src.length > CODE_NAV_PATTERN_MAX_CHARS) throw new Error(`pattern 이 너무 깁니다 (${CODE_NAV_PATTERN_MAX_CHARS}자 이하)`);
    let re: RegExp;
    try { re = new RegExp(src, m.ignoreCase ? 'i' : ''); } catch (e) {
        throw new Error(`정규식이 올바르지 않습니다: ${e instanceof Error ? e.message : String(e)}`);
    }
    const globFilter = m.glob ? globToRegExp(String(m.glob)) : null;
    const cap = Math.min(
        Number.isFinite(Number(m.maxResults)) && Number(m.maxResults) > 0 ? Number(m.maxResults) : CODE_NAV_MAX_MATCHES,
        CODE_NAV_MAX_MATCHES,
    );

    const walked = await walk(baseAbs, startAbs, deadline, closed);
    const matches: string[] = [];
    let truncated = walked.truncated;
    for (const rel of walked.files) {
        if (matches.length >= cap || Date.now() > deadline) { truncated = true; break; }
        if (globFilter && !globFilter.re.test(globFilter.basenameOnly ? path.posix.basename(rel) : rel)) continue;
        const buf = await readWalked(baseAbs, startAbs, walked.startReal, rel);
        if (!buf || buf === 'gone' || looksBinary(buf)) continue;
        const lines = buf.toString('utf8').split('\n');
        let perFile = 0;
        for (let i = 0; i < lines.length; i++) {
            if (perFile >= CODE_NAV_MAX_PER_FILE) { truncated = true; break; }
            if (matches.length >= cap) { truncated = true; break; }
            let hit: boolean;
            try { hit = re.test(lines[i]); } catch (e) {
                // 깊은 판정은 V8 이 스택 초과(RangeError)로 끊는다 — 모델이 고칠 수 있는 문구로 바꾼다(Rust 와 같은 글자).
                if (e instanceof RangeError) throw new Error(CODE_NAV_REGEX_TOO_DEEP_ERROR);
                throw e;
            }
            if (!hit) continue;
            const text = lines[i].replace(/\r$/, '');
            matches.push(`${rel}:${i + 1}:${text.length > CODE_NAV_LINE_MAX_CHARS ? `${text.slice(0, CODE_NAV_LINE_MAX_CHARS)}…` : text}`);
            perFile++;
        }
    }
    return { matches, truncated, ...(walked.skipped > 0 ? { skipped: walked.skipped } : {}) };
}

/** files — 파일별 줄 수(구조 개요용). 내용은 돌려주지 않는다. */
async function files(baseAbs: string, startAbs: string, deadline: number, closed: Closed): Promise<BridgeCodeNav> {
    const walked = await walk(baseAbs, startAbs, deadline, closed);
    const out: { path: string; lines: number }[] = [];
    let truncated = walked.truncated;
    for (const rel of walked.files) {
        if (Date.now() > deadline) { truncated = true; break; }
        const buf = await readWalked(baseAbs, startAbs, walked.startReal, rel);
        if (buf === 'gone') continue;
        if (!buf || looksBinary(buf)) { out.push({ path: rel, lines: 0 }); continue; }
        const text = buf.toString('utf8');
        out.push({ path: rel, lines: text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0) });
    }
    return { files: out, truncated, ...(walked.skipped > 0 ? { skipped: walked.skipped } : {}) };
}

/**
 * code_nav 진입점. startAbs 는 호출부가 스코프를 확정한 절대경로여야 한다.
 * op 는 'grep' | 'files' 만 허용한다(그 외는 오류 — 임의 연산 금지).
 */
export async function runCodeNav(baseAbs: string, startAbs: string, m: BridgeMsg, closed = Closed.NONE): Promise<BridgeCodeNav> {
    const deadline = Date.now() + codeNavBudgetMs(CODE_NAV_TIMEOUT_MS, FS_OP_TIMEOUT_MS);
    if (m.op === 'grep') return grep(baseAbs, startAbs, m, deadline, closed);
    if (m.op === 'files') return files(baseAbs, startAbs, deadline, closed);
    throw new Error(`지원하지 않는 code_nav op: ${m.op}`);
}
