/**
 * 인자 차단 문구 — 무엇이 막혔고 어떻게 바꾸면 되는지 알려 준다(2026-12-19).
 *
 * 운영 05:12: `차단된 도구 인자: command (도구: desktop-commander::start_process) — 위험한 패턴 감지 [shell]` 만 받은 모델이
 * 어떤 글자가 금지인지·빼면 통과하는지·다시 불러도 같은지 몰라 포기하고 "직접 실행하라" 고 답했다.
 * 규칙 자체(패턴·키·적용 범위)는 그대로다(사용자 결정) — 바뀌는 것은 막을 때 돌려주는 글뿐이다.
 * 첫 줄(머리)은 종전 그대로, 둘째 줄에 규칙별 안내. 값은 싣지 않는다. 감사 필드도 그대로.
 */
const logAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit }) }));
jest.mock('../../security/security-audit', () => ({
    ...jest.requireActual('../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));

import { DANGEROUS_ARG_RULES, detectDangerousArg, executeToolSecurely } from '../tool-execution-guard';
import { classifyToolError, formatToolError } from '../tool-error-classifier';
import { auditSecurityEvent } from '../../security/security-audit';
import { TOOL_ARG_SCAN_LIMITS } from '../../config/runtime-limits';
import type { MCPToolResult, UserContext } from '../types';

const audit = auditSecurityEvent as jest.Mock;
const ctx: UserContext = { userId: 'u-9', role: 'user' };
const ok = jest.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
const textOf = (r: MCPToolResult): string => r.content.map((c) => ('text' in c ? c.text : '')).join('');
/** 출력 가능한 ASCII 전부 — 글자 규칙을 통째로 대 본다 */
const PRINTABLE = Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i));
const SHELL_CHARS = [';', '&', '|', '`', '$', '(', ')', '{', '}'];
const AGAIN = '다시 부르면 또 막힙니다';

/** 중첩 깊이 n(최상위 객체 = 1단계)의 인자 */
function nested(levels: number): Record<string, unknown> {
    let v: Record<string, unknown> = { leaf: 'x' };
    for (let i = 1; i < levels; i++) v = { a: v };
    return v;
}

describe('규칙 자체는 그대로(2026-12-19 사용자 결정) — 행동으로 고정', () => {
    it('shell: command·cmd 키에서 막는 글자는 정확히 ; & | ` $ ( ) { } 다(출력 가능한 ASCII 전수)', () => {
        const blocked = PRINTABLE.filter((c) => detectDangerousArg('command', `ls${c}x`) === 'shell');
        expect(blocked.sort()).toEqual([...SHELL_CHARS].sort());
        expect(detectDangerousArg('cmd', 'echo a | wc -c')).toBe('shell');
        expect(detectDangerousArg('shell_command', 'a;b')).toBe('shell');
        expect(detectDangerousArg('commands', 'a;b')).toBeNull();
        expect(detectDangerousArg('command', 'python3 /tmp/make.py > out.txt')).toBeNull();
        expect(detectDangerousArg('command', 'line1\nline2')).toBeNull();
    });

    it('SQL: sql·query 키에서 DROP·ALTER·TRUNCATE·EXEC·EXECUTE·GRANT·REVOKE 낱말(대소문자 무관)만', () => {
        for (const w of ['DROP', 'alter', 'Truncate', 'EXEC', 'execute', 'GRANT', 'revoke']) {
            expect(detectDangerousArg('query', `x ${w} y`)).toBe('SQL');
        }
        expect(detectDangerousArg('query', 'SELECT * FROM t')).toBeNull();
        expect(detectDangerousArg('query', 'dropbox api')).toBeNull();
        expect(detectDangerousArg('sql_text', 'DROP TABLE t')).toBe('SQL');
    });

    it('URL scheme: url 류 키에서 file·data·javascript·vbscript 로 시작할 때만', () => {
        for (const s of ['file:', 'DATA:', 'javascript:', 'vbscript:']) expect(detectDangerousArg('url', `${s}//x`)).toBe('URL scheme');
        expect(detectDangerousArg('url', 'https://example.com/file:x')).toBeNull();
        expect(detectDangerousArg('href', 'ftp://example.com')).toBeNull();
    });

    it('sensitive-path: 경로 키의 비밀 정보 파일만', () => {
        expect(detectDangerousArg('path', '/home/u/.env')).toBe('sensitive-path');
        expect(detectDangerousArg('dest', '/etc/shadow')).toBe('sensitive-path');
        expect(detectDangerousArg('path', '/home/u/notes.txt')).toBeNull();
    });
});

describe('패턴과 안내는 같은 목록에서 나온다(어긋나면 실패)', () => {
    const rule = (label: string) => DANGEROUS_ARG_RULES.find((r) => r.label === label)!;

    it('목록에서 만든 패턴은 종전 정규식과 같은 글이다(키 패턴 포함)', () => {
        const src = (label: string) => rule(label).patterns.map((p) => `/${p.source}/${p.flags}`);
        expect(src('shell')).toEqual(['/[;&|`$(){}]/']);
        expect(src('SQL')).toEqual(['/\\b(DROP|ALTER|TRUNCATE|EXEC|EXECUTE|GRANT|REVOKE)\\b/i']);
        expect(src('URL scheme')).toEqual(['/^(file|data|javascript|vbscript):/i']);
        expect(src('sensitive-path')).toEqual(['/(\\.env\\b|\\.ssh\\b|id_rsa|id_ed25519|\\.aws\\/credentials|\\/etc\\/(shadow|passwd|sudoers)|\\.pem\\b|\\.p12\\b|private[_-]?key)/i']);
        expect(DANGEROUS_ARG_RULES.map((r) => `${r.label} /${r.keyRe.source}/${r.keyRe.flags}`)).toEqual([
            'SQL /(?:^|_)(sql|query)(?:_|$)/i',
            'shell /(?:^|_)(command|cmd)(?:_|$)/i',
            'URL scheme /(?:^|_)(url|href|uri|link|endpoint)(?:_|$)/i',
            'sensitive-path /(?:^|_)(path|file|filepath|filename|dir|directory|source|dest|destination)(?:_|$)/i',
        ]);
    });

    it('규칙마다 안내가 있고, 안내에 적은 글자·낱말은 실제로 막히며 패턴이 막는 것은 안내에 다 적혀 있다', () => {
        expect(DANGEROUS_ARG_RULES.map((r) => r.label).sort()).toEqual(['SQL', 'URL scheme', 'sensitive-path', 'shell']);
        for (const r of DANGEROUS_ARG_RULES) {
            expect(r.guidance).toContain(AGAIN);
            expect(r.listed.length).toBeGreaterThan(0);
            for (const item of r.listed) expect(r.guidance).toContain(item);
        }
        // shell — 패턴이 막는 글자 집합 = 안내 목록
        const shell = rule('shell');
        expect(PRINTABLE.filter((c) => shell.patterns.some((p) => p.test(c))).sort()).toEqual([...shell.listed].sort());
        expect([...shell.listed].sort()).toEqual([...SHELL_CHARS].sort());
        // SQL — 목록의 낱말은 막히고, 목록에 없는 DDL 낱말은 막히지 않는다(안내가 지어내지 않는다)
        const sql = rule('SQL');
        for (const w of sql.listed) expect(sql.patterns.some((p) => p.test(`a ${w.toLowerCase()} b`))).toBe(true);
        expect(sql.patterns.some((p) => p.test('a CREATE b'))).toBe(false);
        // URL scheme — 목록의 scheme 으로 시작하면 막힌다
        const url = rule('URL scheme');
        for (const s of url.listed) expect(url.patterns.some((p) => p.test(`${s.replace(/:$/, '')}:x`))).toBe(true);
        // sensitive-path — 안내 예시는 모두 실제로 막힌다
        const sp = rule('sensitive-path');
        for (const ex of sp.listed) expect(sp.patterns.some((p) => p.test(`/home/u/${ex.replace(/^\//, '')}`) || p.test(ex))).toBe(true);
    });
});

describe('차단 결과 글 — 머리는 종전 그대로, 둘째 줄에 규칙별 안내(값 없음)', () => {
    beforeEach(() => { audit.mockClear(); ok.mockClear(); logAudit.mockClear(); });

    it('shell: 금지 글자 목록 · 한 줄 명령 하나로 다시 호출 · 같은 인자로 다시 부르면 또 막힘', async () => {
        const r = await executeToolSecurely(ok, 'desktop-commander::start_process', { command: 'echo a | wc -c', timeout_ms: 5000 }, ctx);
        expect(r.isError).toBe(true);
        expect(ok).not.toHaveBeenCalled();
        const [head, guidance, ...rest] = textOf(r).split('\n');
        expect(head).toBe('차단된 도구 인자: command (도구: desktop-commander::start_process) — 위험한 패턴 감지 [shell]');
        expect(rest).toEqual([]);
        for (const c of SHELL_CHARS) expect(guidance).toContain(c);
        expect(guidance).toContain('한 줄 명령 하나로 다시 호출하세요');
        expect(guidance).toContain('파이프');
        expect(guidance).toContain(AGAIN);
        expect(textOf(r)).not.toContain('echo a');
        expect(textOf(r)).not.toContain('wc -c');
    });

    it.each([
        ['SQL', { query: 'DROP TABLE users' }, 'DROP TABLE'],
        ['URL scheme', { url: 'file:///etc/hosts' }, '/etc/hosts'],
        ['sensitive-path', { source: '/home/u/.ssh/id_rsa' }, '/home/u/'],
    ])('%s: 규칙이 실제로 보는 것과 다시 부르면 또 막힌다는 것을 알려 준다', async (label, args, secret) => {
        const r = await executeToolSecurely(ok, 'srv::tool', args, ctx);
        const lines = textOf(r).split('\n');
        expect(lines[0]).toContain(`[${label}]`);
        expect(lines).toHaveLength(2);
        expect(lines[1]).toContain('막힙니다');
        expect(textOf(r)).not.toContain(secret);
    });

    it(`depth: 최상위 포함 ${TOOL_ARG_SCAN_LIMITS.MAX_DEPTH}단계까지는 통과, 넘으면 상한과 함께 안내`, async () => {
        const pass = await executeToolSecurely(ok, 'srv::tool', nested(TOOL_ARG_SCAN_LIMITS.MAX_DEPTH), ctx, { deepArgScan: true });
        expect(pass.isError).toBeFalsy();
        const r = await executeToolSecurely(ok, 'srv::tool', nested(TOOL_ARG_SCAN_LIMITS.MAX_DEPTH + 1), ctx, { deepArgScan: true });
        const [head, guidance] = textOf(r).split('\n');
        expect(head).toContain('[depth]');
        expect(guidance).toContain(`${TOOL_ARG_SCAN_LIMITS.MAX_DEPTH}단계`);
        expect(guidance).toContain(AGAIN);
    });

    it('sandbox-path: 작업 폴더 밖 경로는 쓸 수 없다고 알려 준다(경로 값은 싣지 않는다)', async () => {
        const r = await executeToolSecurely(ok, 'srv::tool', { path: '/opt/elsewhere/secret-plan.txt' }, ctx);
        const [head, guidance] = textOf(r).split('\n');
        expect(head).toBe('차단된 경로 인자: path');
        expect(guidance).toContain('작업 폴더');
        expect(textOf(r)).not.toContain('secret-plan');
    });

    it('감사 필드는 그대로 — 키·사유·해시·역할만, 안내·값 없음', async () => {
        await executeToolSecurely(ok, 'srv::run', { cmd: 'rm -rf /; x' }, ctx);
        await new Promise((res) => setImmediate(res));
        expect(audit).toHaveBeenCalledTimes(1);
        const input = audit.mock.calls[0][0];
        expect(input).toMatchObject({ action: 'security.tool_args_blocked', resourceId: 'srv::run', details: { reason: 'shell', key: 'cmd', role: 'user' } });
        expect(Object.keys(input.details).sort()).toEqual(['argsHash', 'key', 'reason', 'role']);
        expect(JSON.stringify(input)).not.toContain('rm -rf');
        expect(JSON.stringify(input)).not.toContain('한 줄 명령');
    });
});

describe('분류 — 차단은 도구 오류가 아니라 정책 거절(permission)', () => {
    it('차단 글은 permission(재시도 불가)로 읽히고, 붙는 일반 안내가 차단 안내와 어긋나지 않는다', async () => {
        const r = await executeToolSecurely(ok, 'desktop-commander::start_process', { command: 'echo a | wc -c' }, ctx);
        const raw = textOf(r);
        const c = classifyToolError(raw);
        expect(c.category).toBe('permission');
        expect(c.retryable).toBe(false);
        const out = formatToolError(raw, c);
        expect(out).toContain('[오류 유형: permission]');
        expect(out).not.toContain('도구 실행 중 오류가 발생했습니다');
        // 종전 permission 안내의 "이 도구 … 접근 권한이 없습니다" 는 "다시 호출하세요" 와 어긋났다(도구 자체는 쓸 수 있다)
        expect(out).not.toContain('접근 권한이 없습니다');
        expect(out).not.toContain('재시도 가능');
    });

    it('경로 차단·깊이 차단도 permission', async () => {
        const p = await executeToolSecurely(ok, 'srv::tool', { path: '/opt/elsewhere/x' }, ctx);
        expect(classifyToolError(textOf(p)).category).toBe('permission');
        const d = await executeToolSecurely(ok, 'srv::tool', nested(TOOL_ARG_SCAN_LIMITS.MAX_DEPTH + 1), ctx, { deepArgScan: true });
        expect(classifyToolError(textOf(d)).category).toBe('permission');
    });

    it('인자 이름·도구 이름에 timeout 이 있어도 차단 글은 permission 이다', async () => {
        const r = await executeToolSecurely(ok, 'srv::set_timeout', { timeout_cmd: 'sleep 1; echo' }, ctx);
        expect(classifyToolError(textOf(r)).category).toBe('permission');
    });
});
