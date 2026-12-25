/**
 * 코드 에이전트의 도구 — openmake_code 와 같은 이름·인자·결과 글로, 서버의 작업 샌드박스(컨테이너) 안에서 돈다.
 *
 * 결과 글을 똑같이 옮긴 까닭: 모델은 "old 가 3곳에 있습니다" 같은 글을 보고 다음 수를 정한다. 글이 다르면 재는 것이 다른 에이전트가 된다.
 * 승인 창은 없다 — 사용자가 늘 허용하는 것으로 본다. 하위 에이전트(task)와 MCP 도구는 옮기지 않았다.
 *
 * @module evaluation/rsi/code-agent-tools
 */
import { posix } from 'path';
import { TASK_CODE_NAV } from '../../config/runtime-limits-services';
import type { TaskExecutor } from '../../services/task-sandbox/executor';
import { isSensitivePath } from '../../services/task-sandbox/sensitive-paths';
import type { CodeToolArgs, CodeToolName } from './code-agent-contract';

/** 도구와 채점이 쓰는 작업 폴더 — 실제로는 TaskSandbox, 시험에서는 임시 폴더다 */
export type CodeWorkspace = Pick<TaskExecutor, 'create' | 'exec' | 'writeFile' | 'readFile' | 'deleteFile' | 'cleanup'>;

export interface CodeToolResult { ok: boolean; text: string }

const RESULT_MAX_BYTES = 64 * 1024;
const NOTICE_MAX = 512;
/** omk-bridge-core 의 code_nav 상한 */
const NAV = { maxMatches: 400, perFile: 20, lineChars: 300, patternChars: 500 } as const;
const PRIVATE_DIRS: readonly string[] = ['.openmake', '.git'];
const SECRET_TEMPLATES: readonly string[] = ['.env.example', '.env.sample', '.env.template', '.env.dist'];
const PRIVATE = '자격증명이 있을 수 있는 경로라 다루지 않습니다';

class ToolRefusal extends Error {}

/** 폴더 목록에서 빼는 이름 — 본보기 파일은 이름만은 보인다. 읽고 고치는 것과 찾기는 본보기도 막는다(원본이 그렇다) */
const isHiddenName = (name: string): boolean => isSensitivePath(name) && !SECRET_TEMPLATES.includes(name.toLowerCase());
const isExcluded = (rel: string): boolean => rel.split('/').slice(0, -1).some((dir) => TASK_CODE_NAV.EXCLUDED_DIRS.includes(dir));

/** 폴더 안의 상대 경로로 — 밖이거나 자격증명이면 던진다 */
function locate(given: unknown): string {
    const raw = typeof given === 'string' && given ? given : '.';
    const rel = posix.normalize(raw).replace(/\/$/, '');
    if (posix.isAbsolute(rel) || rel === '..' || rel.startsWith('../')) throw new ToolRefusal(`폴더 스코프 밖 경로 거부: ${raw}`);
    if (rel.split('/').some((part) => isSensitivePath(part) || PRIVATE_DIRS.includes(part.toLowerCase()))) throw new ToolRefusal(PRIVATE);
    return rel;
}

/** 글자 가운데를 자르지 않고 앞에서 max 바이트까지 */
function headBytes(text: string, max: number): string {
    const buf = Buffer.from(text);
    if (buf.length <= max) return text;
    let end = max;
    while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
    return buf.subarray(0, end).toString();
}
function tailBytes(text: string, max: number): string {
    const buf = Buffer.from(text);
    let start = Math.max(0, buf.length - max);
    while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
    return buf.subarray(start).toString();
}
const cut = (text: string): string => (Buffer.byteLength(text) <= RESULT_MAX_BYTES ? text
    : `${headBytes(text, RESULT_MAX_BYTES)}\n…(결과가 길어 ${Buffer.byteLength(text)} bytes 중 앞부분만 보냄 — 범위를 좁혀 다시 부를 것)`);
/** 명령 출력은 끝에 요약과 오류가 있어 가운데를 뺀다 */
function cutMiddle(text: string, max: number): string {
    const size = Buffer.byteLength(text);
    if (size <= max) return text;
    const [head, tail] = [headBytes(text, max / 2), tailBytes(text, max / 2)];
    return `${head}\n…(출력이 길어 가운데 ${size - Buffer.byteLength(head) - Buffer.byteLength(tail)} bytes 를 뺌)…\n${tail}`;
}

/** 줄 끝(\n)을 남기고 나눈다 */
const linesOf = (content: string): string[] => content.match(/[^\n]*\n|[^\n]+$/g) ?? [];

function positive(args: CodeToolArgs, name: string): number | undefined {
    const value = args[name];
    if (value === undefined) return undefined;
    if (!Number.isInteger(value) || Number(value) < 1) throw new ToolRefusal(`${name} 은 1 이상의 정수여야 합니다`);
    return Number(value);
}

/** PURE: 파일의 일부 — 안내한 자리로 이어 읽으면 빠지거나 겹치는 줄이 없다 */
export function readWindow(content: string, args: CodeToolArgs): string {
    const [offset, limit] = [positive(args, 'offset'), positive(args, 'limit')];
    const numbered = args.line_numbers === true;
    if (offset === undefined && limit === undefined && !numbered && Buffer.byteLength(content) <= RESULT_MAX_BYTES) return content;
    const lines = linesOf(content);
    const first = offset ?? 1;
    if (first > Math.max(lines.length, 1)) throw new ToolRefusal(`파일은 ${lines.length}줄까지입니다`);
    const room = RESULT_MAX_BYTES - NOTICE_MAX;
    let out = '';
    let size = 0;
    let last = first - 1;
    for (const line of lines.slice(first - 1, limit === undefined ? undefined : first - 1 + limit)) {
        const shown = numbered ? `${last + 1}\t${line}` : line;
        if (size + Buffer.byteLength(shown) > room) break;
        out += shown;
        size += Buffer.byteLength(shown);
        last++;
    }
    if (last < first && lines.length > 0) {
        const line = lines[first - 1];
        const next = first < lines.length ? `, 다음 줄은 offset=${first + 1}` : '';
        return `${headBytes(line, room)}\n…(${first}번째 줄이 길어 ${Buffer.byteLength(line)} bytes 중 앞부분만 보냄 — 나머지는 code_nav 의 grep 으로 찾을 것${next})`;
    }
    if (last >= lines.length) return out;
    return `${out}${out.endsWith('\n') ? '' : '\n'}…(전체 ${lines.length}줄 중 ${first}–${last}줄 — 이어서 읽으려면 offset=${last + 1})`;
}

/** 겹치는 자리도 센다 */
function placesOf(content: string, old: string): number {
    let n = 0;
    for (let at = content.indexOf(old); at >= 0; at = content.indexOf(old, at + 1)) n++;
    return n;
}

/** PURE: 정확히 한 곳(또는 replace_all)을 바꾼다 */
export function applyEdit(content: string, args: CodeToolArgs): string {
    const [old, next] = [String(args.old), String(args.new)];
    if (old === next) throw new ToolRefusal('old 와 new 가 같습니다 — 바뀌는 것이 없습니다');
    const places = placesOf(content, old);
    if (places === 0) {
        const crlf = content.includes('\r\n') && !old.includes('\r') && old.includes('\n') ? '(이 파일의 줄바꿈은 \\r\\n 입니다) ' : '';
        throw new ToolRefusal(`old 를 파일에서 찾지 못했습니다 ${crlf}— 파일을 다시 읽고 공백까지 똑같이 옮기세요`);
    }
    if (places > 1 && args.replace_all !== true) throw new ToolRefusal(`old 가 ${places}곳에 있습니다 — 앞뒤 줄을 더 넣어 한 곳만 맞게 하거나 replace_all 을 쓰세요`);
    return content.split(old).join(next);
}

/** 작업 폴더의 모든 파일 — 숨김 파일까지, 이름 순. 샌드박스의 목록 함수는 숨김 파일을 빼서 쓰지 않는다. 도구가 받아 놓는 폴더는 본체가 아니다 */
export async function filesIn(ws: CodeWorkspace): Promise<string[]> {
    const r = await ws.exec("find . \\( -name node_modules -o -name .git \\) -prune -o -type f -print");
    if (r.exitCode !== 0 && !r.stdout) throw new Error(`작업 폴더를 읽지 못했다: ${r.stderr.slice(0, 200)}`);
    return r.stdout.split('\n').filter(Boolean).map((f) => f.replace(/^\.\//, '')).sort();
}

async function walk(ws: CodeWorkspace, start: string): Promise<{ files: string[]; skipped: number }> {
    const under = (await filesIn(ws)).filter((f) => start === '.' || f === start || f.startsWith(`${start}/`)).filter((f) => !isExcluded(f)).sort();
    const files = under.filter((f) => !isSensitivePath(f));
    return { files, skipped: under.length - files.length };
}

/** 파일의 글 — 없으면 null */
export async function contentOf(ws: CodeWorkspace, rel: string): Promise<string | null> {
    try {
        return await ws.readFile(rel);
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
    }
}

function globRe(glob: string): RegExp {
    const body = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '.*');
    return new RegExp(`^${body}$`);
}

async function navigate(ws: CodeWorkspace, args: CodeToolArgs): Promise<string> {
    const { files, skipped } = await walk(ws, locate(args.path));
    let lines: string[] = [];
    let truncated = false;
    if (args.op === 'files') {
        for (const f of files) lines.push(`${f} (${linesOf(await ws.readFile(f)).length}줄)`);
    } else if (args.op === 'grep') {
        const source = String(args.pattern);
        if (source.length > NAV.patternChars) throw new ToolRefusal('정규식이 너무 깁니다');
        let re: RegExp;
        try {
            re = new RegExp(source, args.ignoreCase === true ? 'i' : '');
        } catch (e) {
            throw new ToolRefusal(`정규식 오류: ${e instanceof Error ? e.message : String(e)}`);
        }
        const glob = typeof args.glob === 'string' && args.glob ? args.glob : null;
        const picked = glob ? files.filter((f) => globRe(glob).test(glob.includes('/') ? f : posix.basename(f))) : files;
        const max = Math.min(positive(args, 'maxResults') ?? NAV.maxMatches, NAV.maxMatches);
        for (const f of picked) {
            const hits = (await ws.readFile(f)).split('\n').flatMap((line, i) => (re.test(line) ? [`${f}:${i + 1}:${line.replace(/\r$/, '').slice(0, NAV.lineChars)}`] : []));
            truncated ||= hits.length > NAV.perFile;
            lines.push(...hits.slice(0, NAV.perFile));
            if (lines.length > max) break;
        }
        truncated ||= lines.length > max;
        lines = lines.slice(0, max);
    } else {
        throw new ToolRefusal(`알 수 없는 op: ${String(args.op)}`);
    }
    if (!lines.length) lines.push('(결과 없음)');
    if (skipped) lines.unshift(`(자격증명 파일 ${skipped}개 건너뜀)`);
    if (truncated) lines.unshift('(상한에 걸려 일부만 나옴)');
    return lines.join('\n');
}

const shellQuote = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;

async function diagnose(ws: CodeWorkspace, rel: string): Promise<string> {
    if (await contentOf(ws, rel) === null) throw new ToolRefusal(`파일이 없습니다: ${rel}`);
    // 케이스에는 node_modules 의 tsc 가 없다 — 원본도 그때 "도구가 없다"고 답한다
    if (!rel.endsWith('.py')) return '진단할 도구가 없습니다 — tsconfig 와 node_modules 의 tsc 가 있는 TS·JS, 또는 .py 파일만 됩니다';
    const probe = 'import sys\ntry:\n    compile(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1], "exec")\nexcept SyntaxError as e:\n    print(f"{e.lineno or 1}:{e.offset or 1} error: {e.msg}")';
    const r = await ws.exec(`python3 -I -c ${shellQuote(probe)} ${shellQuote(rel)}`);
    const found = r.stdout.trim();
    return found ? `py_compile: 1건\n${rel}:${found}` : 'py_compile: 0건';
}

async function detectRunner(ws: CodeWorkspace, dir: string): Promise<string> {
    const at = (name: string): string => (dir === '.' ? name : `${dir}/${name}`);
    const files = (await filesIn(ws)).filter((f) => dir === '.' || f.startsWith(`${dir}/`));
    const read = async (name: string): Promise<string> => (files.includes(at(name)) ? ws.readFile(at(name)) : '');
    let npm = '';
    try {
        const script = (JSON.parse(await read('package.json')) as { scripts?: { test?: unknown } }).scripts?.test;
        npm = typeof script === 'string' ? script : '';
    } catch { /* package.json 이 없거나 깨졌다 */ }
    if (npm && !npm.includes('no test specified') && /^node\b/.test(npm)) return '테스트 러너: npm';
    const pytest = files.includes(at('pytest.ini')) || files.includes(at('conftest.py')) || (await read('pyproject.toml')).includes('tool.pytest')
        || (await read('setup.cfg')).includes('tool:pytest') || files.some((f) => f.startsWith(at('tests/')) || (posix.dirname(f) === dir && /^test_.*\.py$/.test(posix.basename(f))));
    if (pytest && (await ws.exec('python3 -c "import pytest"')).exitCode === 0) return '테스트 러너: pytest';
    if (files.includes(at('go.mod'))) return '테스트 러너: go';
    return '테스트 러너를 찾지 못했습니다';
}

async function execute(ws: CodeWorkspace, command: string): Promise<CodeToolResult> {
    const r = await ws.exec(command);
    const parts = [`종료 코드: ${r.exitCode}`];
    for (const [name, out] of [['stdout', r.stdout], ['stderr', r.stderr]] as const) {
        if (out) parts.push(`--- ${name} ---\n${cutMiddle(out, RESULT_MAX_BYTES / 2)}`);
    }
    return { ok: r.exitCode === 0, text: parts.join('\n') };
}

/** 바뀐 줄 수 — 앞뒤의 같은 줄을 뺀 나머지 */
function lineStat(before: string, after: string): string {
    const [a, b] = [linesOf(before), linesOf(after)];
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head++;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    return `+${b.length - head - tail} -${a.length - head - tail}`;
}

async function change(ws: CodeWorkspace, tool: 'edit' | 'write' | 'delete', args: CodeToolArgs): Promise<string> {
    const rel = locate(args.path);
    const before = await contentOf(ws, rel);
    if (before === null && tool !== 'write') throw new ToolRefusal(`파일이 없습니다: ${rel}`);
    if (tool === 'delete') {
        await ws.deleteFile(rel);
        return `지웠습니다: ${rel}`;
    }
    const after = tool === 'edit' ? applyEdit(before ?? '', args) : String(args.content);
    await ws.writeFile(rel, after);
    return before === null ? `새로 만들었습니다(${Buffer.byteLength(after)} bytes): ${rel}` : `고쳤습니다(${lineStat(before, after)}): ${rel}`;
}

async function dispatch(ws: CodeWorkspace, tool: CodeToolName, args: CodeToolArgs): Promise<CodeToolResult> {
    const done = (text: string): CodeToolResult => ({ ok: true, text });
    switch (tool) {
        case 'exec': return execute(ws, String(args.command));
        case 'edit': case 'write': case 'delete': return done(await change(ws, tool, args));
        case 'code_nav': return done(await navigate(ws, args));
        case 'diagnostics': return done(await diagnose(ws, locate(args.path)));
        case 'test_detect': return done(await detectRunner(ws, locate(args.path)));
        case 'read': {
            const rel = locate(args.path);
            const content = await contentOf(ws, rel);
            if (content === null) throw new ToolRefusal(`파일이 없습니다: ${rel}`);
            return done(readWindow(content, args));
        }
        case 'list': {
            const rel = locate(args.path);
            const r = await ws.exec(`ls -1Ap -- ${shellQuote(rel)}`);
            if (r.exitCode !== 0) throw new ToolRefusal(`폴더가 없습니다: ${rel}`);
            const all = r.stdout.split('\n').filter(Boolean);
            const shown = all.filter((name) => !isHiddenName(name.replace(/\/$/, '')));
            const lines = all.length ? shown : ['(빈 폴더)'];
            return done([...(all.length > shown.length ? [`(자격증명 파일 ${all.length - shown.length}개 건너뜀)`] : []), ...lines].join('\n'));
        }
    }
}

/** 도구 하나를 돌린다. 도구가 거절하거나 파일이 없는 것은 모델에 돌려줄 실패다. 컨테이너가 죽은 것 같은 장애만 던진다 */
export async function callCodeTool(ws: CodeWorkspace, tool: CodeToolName, args: CodeToolArgs): Promise<CodeToolResult> {
    try {
        const r = await dispatch(ws, tool, args);
        return { ...r, text: cut(r.text) };
    } catch (e) {
        const known = e instanceof ToolRefusal || (e as NodeJS.ErrnoException).code !== undefined || (e instanceof Error && /Workspace/.test(e.constructor.name));
        if (!known) throw e;
        return { ok: false, text: cut(e instanceof Error ? e.message : String(e)) };
    }
}
