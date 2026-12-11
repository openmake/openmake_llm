/**
 * CSP 위반 보고 — 두 형식(report-uri · Reporting API) 해석, 주소 정리(query·fragment·id·토큰·사용자 입력 제거),
 * 집계 키, 메모리 집계(새 키 즉시 1줄 · 반복은 주기 요약 1줄 · 키 수 상한 · 요약 상한).
 */
import {
    CspReportAggregator,
    cspViolationKey,
    parseCspReportBody,
    pathPattern,
    sanitizeReportUrl,
    type CspViolation,
} from '../csp-report';
import { CSP_REPORT_AGGREGATION, CSP_REPORT_LIMITS, CSP_REPORT_REDACTION } from '../../config/csp-report';

const UUID = '3f2b8c1e-9d4a-4f6b-8e2c-1a2b3c4d5e6f';
const SHARE_TOKEN = 'Zx9_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9v'; // base64url 24바이트 모양

/** Chrome report-uri 실제 모양(값만 바꿈) */
function reportUriBody(overrides: Record<string, unknown> = {}): Buffer {
    return Buffer.from(JSON.stringify({
        'csp-report': {
            'document-uri': `https://chat.example.test/shared/conversation/${UUID}?t=${SHARE_TOKEN}#frag`,
            referrer: 'https://mail.example.test/inbox?u=private',
            'violated-directive': 'script-src-elem',
            'effective-directive': 'script-src-elem',
            'original-policy': "default-src 'self'; script-src 'self' 'nonce-SECRETNONCE' 'strict-dynamic'",
            disposition: 'report',
            'blocked-uri': 'inline',
            'line-number': 12,
            'column-number': 34,
            'source-file': `https://chat.example.test/shared/conversation/${UUID}?k=${SHARE_TOKEN}`,
            'status-code': 200,
            'script-sample': 'alert("user text")',
            ...overrides,
        },
    }));
}

/** Chrome Reporting API 실제 모양(값만 바꿈) */
function reportToBody(entries: Array<Record<string, unknown>>): Buffer {
    return Buffer.from(JSON.stringify(entries.map((body) => ({
        age: 10, type: 'csp-violation', url: 'https://chat.example.test/settings', user_agent: 'UA',
        body: {
            documentURL: 'https://chat.example.test/settings?tab=keys',
            referrer: '',
            blockedURL: 'https://cdn.example.test/lib.js?v=1#x',
            effectiveDirective: 'script-src-elem',
            originalPolicy: "script-src 'nonce-SECRETNONCE'",
            sourceFile: 'https://chat.example.test/_next/static/chunks/app/layout-0a1b2c3d4e5f6a7b.js',
            sample: 'user text',
            disposition: 'report',
            statusCode: 200,
            lineNumber: 1,
            columnNumber: 99,
            ...body,
        },
    }))));
}

describe('sanitizeReportUrl / pathPattern', () => {
    it('query·fragment·자격증명을 지우고 UUID·숫자·토큰·인코딩 조각을 자리표시로 바꾼다', () => {
        expect(sanitizeReportUrl(`https://user:pw@chat.example.test/shared/conversation/${UUID}?t=${SHARE_TOKEN}#a`))
            .toBe('https://chat.example.test/shared/conversation/:id');
        expect(sanitizeReportUrl(`https://chat.example.test/p/${SHARE_TOKEN}/view`)).toBe('https://chat.example.test/p/:id/view');
        expect(sanitizeReportUrl('https://chat.example.test/organizations/42/extensions')).toBe('https://chat.example.test/organizations/:id/extensions');
        expect(sanitizeReportUrl('https://chat.example.test/a/%ED%99%8D%EA%B8%B8%EB%8F%99')).toBe('https://chat.example.test/a/:id');
        expect(sanitizeReportUrl('https://chat.example.test/a/홍길동')).toBe('https://chat.example.test/a/:id'); // URL 이 퍼센트 인코딩한다
        expect(sanitizeReportUrl('https://chat.example.test/a/0123456789abcdef0123')).toBe('https://chat.example.test/a/:id'); // hex
        expect(sanitizeReportUrl('https://chat.example.test/a/abacdefedbcadefa')).toBe('https://chat.example.test/a/:id'); // 소문자 hex
    });

    it('화면 경로 단어와 파일 이름은 그대로 둔다', () => {
        expect(pathPattern('/settings/model-assignments')).toBe('/settings/model-assignments');
        expect(pathPattern('/admin/agent-task-metrics')).toBe('/admin/agent-task-metrics');
        expect(pathPattern('/_next/static/chunks/app/layout-0a1b2c3d4e5f6a7b.js')).toBe('/_next/static/chunks/app/layout-0a1b2c3d4e5f6a7b.js');
        expect(pathPattern('/')).toBe('/');
    });

    it('조각 수 상한을 넘으면 뒤를 … 하나로 줄이고, 필드 길이 상한을 지킨다', () => {
        const deep = `/${Array.from({ length: CSP_REPORT_LIMITS.MAX_PATH_SEGMENTS + 5 }, (_, i) => `s${'x'.repeat(3)}${'abc'[i % 3]}`).join('/')}`;
        const pattern = pathPattern(deep);
        expect(pattern.split('/').length - 1).toBe(CSP_REPORT_LIMITS.MAX_PATH_SEGMENTS + 1);
        expect(pattern.endsWith(`/${CSP_REPORT_REDACTION.TRUNCATED_TAIL}`)).toBe(true);
        const long = sanitizeReportUrl(`https://chat.example.test/${'a'.repeat(5000)}`) ?? '';
        expect(long.length).toBeLessThanOrEqual(CSP_REPORT_LIMITS.FIELD_MAX_CHARS);
    });

    it('http(s)·ws(s) 가 아니면 scheme 이름만, 해석할 수 없으면 undefined', () => {
        expect(sanitizeReportUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe('data');
        expect(sanitizeReportUrl('blob:https://chat.example.test/0b1c')).toBe('blob');
        expect(sanitizeReportUrl('chrome-extension://abcdefghijklmnop/content.js')).toBe('chrome-extension');
        expect(sanitizeReportUrl('wss://chat.example.test/ws?token=x')).toBe('wss://chat.example.test/ws');
        expect(sanitizeReportUrl('not a url')).toBeUndefined();
        expect(sanitizeReportUrl(42)).toBeUndefined();
    });
});

describe('parseCspReportBody', () => {
    it('report-uri 형식(application/csp-report)을 정리된 위반 1건으로', () => {
        const parsed = parseCspReportBody(reportUriBody());
        expect(parsed).toEqual({
            malformed: false,
            dropped: 0,
            violations: [{
                directive: 'script-src-elem',
                blocked: 'inline',
                document: '/shared/conversation/:id',
                disposition: 'report',
                source: 'https://chat.example.test/shared/conversation/:id',
                line: 12,
                column: 34,
                format: 'report-uri',
            }],
        });
    });

    it('Reporting API 형식(application/reports+json) 묶음 — csp-violation 만, blocked 주소는 출처로 키를 만든다', () => {
        const body = Buffer.from(JSON.stringify([
            ...JSON.parse(reportToBody([{}]).toString()),
            { type: 'deprecation', url: 'https://chat.example.test/', body: { id: 'x' } },
        ]));
        const parsed = parseCspReportBody(body);
        expect(parsed.dropped).toBe(1);
        expect(parsed.violations).toEqual([{
            directive: 'script-src-elem',
            blocked: 'https://cdn.example.test',
            blockedUrl: 'https://cdn.example.test/lib.js',
            document: '/settings',
            disposition: 'report',
            source: 'https://chat.example.test/_next/static/chunks/app/layout-0a1b2c3d4e5f6a7b.js',
            line: 1,
            column: 99,
            format: 'report-to',
        }]);
    });

    it('Reporting API 보고 하나(배열 아님) — WebKit 이 report-to 주소로 보내는 모양', () => {
        // WebKit 27 실측 모양(값만 바꿈): Content-Type 은 application/csp-report 인데 본문은 Reporting API 보고 한 건
        const body = Buffer.from(JSON.stringify({
            type: 'csp-violation',
            url: `https://chat.example.test/shared/conversation/${UUID}?t=${SHARE_TOKEN}`,
            body: {
                documentURL: `https://chat.example.test/shared/conversation/${UUID}?t=${SHARE_TOKEN}`,
                disposition: 'report', referrer: '', effectiveDirective: 'script-src-elem', blockedURL: 'inline',
                originalPolicy: "script-src 'nonce-SECRETNONCE'", statusCode: 200, sample: '',
            },
        }));
        expect(parseCspReportBody(body)).toEqual({
            malformed: false,
            dropped: 0,
            violations: [{ directive: 'script-src-elem', blocked: 'inline', document: '/shared/conversation/:id', disposition: 'report', format: 'report-to' }],
        });
        // csp-violation 이 아닌 보고 한 건은 형식 오류가 아니라 버린 보고로 센다
        expect(parseCspReportBody(Buffer.from(JSON.stringify({ type: 'deprecation', body: {} })))).toEqual({ violations: [], dropped: 1, malformed: false });
    });

    it('effective-directive 가 없으면 violated-directive 첫 낱말, 형식 밖 값은 unknown 으로 접는다', () => {
        const [v] = parseCspReportBody(reportUriBody({ 'effective-directive': undefined, 'violated-directive': "style-src-attr 'self'" })).violations;
        expect(v.directive).toBe('style-src-attr');
        const [w] = parseCspReportBody(reportUriBody({ 'effective-directive': 'x; drop', disposition: 'whatever', 'blocked-uri': '???' })).violations;
        expect([w.directive, w.disposition, w.blocked]).toEqual(['unknown', 'unknown', 'unknown']);
        const [e] = parseCspReportBody(reportUriBody({ 'blocked-uri': 'EVAL', 'line-number': -1, 'column-number': 'x' })).violations;
        expect([e.blocked, e.line, e.column]).toEqual(['eval', undefined, undefined]);
    });

    it('요청당 보고 수 상한을 넘는 것은 버리고 dropped 로 센다', () => {
        const n = CSP_REPORT_LIMITS.MAX_REPORTS_PER_REQUEST + 3;
        const parsed = parseCspReportBody(reportToBody(Array.from({ length: n }, () => ({}))));
        expect(parsed.violations).toHaveLength(CSP_REPORT_LIMITS.MAX_REPORTS_PER_REQUEST);
        expect(parsed.dropped).toBe(3);
    });

    it('JSON 이 아니거나 모양이 다르거나 비어 있으면 malformed — 던지지 않는다', () => {
        for (const body of [Buffer.from('{not json'), Buffer.from(''), Buffer.from('{"a":1}'), Buffer.from('"x"'), undefined, null]) {
            expect(parseCspReportBody(body)).toEqual({ violations: [], dropped: 0, malformed: true });
        }
    });

    it('정리된 결과에는 원문 주소의 비밀·script sample·original-policy(nonce)·referrer 가 없다', () => {
        const out = JSON.stringify([parseCspReportBody(reportUriBody()), parseCspReportBody(reportToBody([{}]))]);
        for (const secret of [SHARE_TOKEN, UUID, 'SECRETNONCE', 'user text', 'mail.example.test', 'tab=keys', 'v=1', 'frag']) {
            expect(out).not.toContain(secret);
        }
    });
});

describe('CspReportAggregator', () => {
    const violation = (over: Partial<CspViolation> = {}): CspViolation => ({
        directive: 'script-src-elem', blocked: 'inline', document: '/settings', disposition: 'report', format: 'report-to', ...over,
    });
    const make = (opts: Partial<{ maxKeys: number; summaryMaxEntries: number }> = {}) => {
        const lines: string[] = [];
        const agg = new CspReportAggregator((line) => lines.push(line), {
            maxKeys: opts.maxKeys ?? 10, summaryIntervalMs: 60_000, summaryMaxEntries: opts.summaryMaxEntries ?? 10,
        });
        return { agg, lines };
    };
    const parse = (line: string, event: string) => {
        expect(line.startsWith(`${event} `)).toBe(true);
        return JSON.parse(line.slice(event.length + 1));
    };
    afterEach(() => jest.useRealTimers());

    it('새 키는 즉시 1줄, 같은 키 반복은 줄을 늘리지 않고 요약 1줄에 센다(첫 건 포함)', () => {
        const { agg, lines } = make();
        agg.ingest({ violations: [violation(), violation(), violation({ document: '/login' })], dropped: 0, malformed: false });
        agg.ingest({ violations: [violation()], dropped: 2, malformed: false });
        agg.ingest({ violations: [], dropped: 0, malformed: true });
        expect(lines).toHaveLength(2);
        expect(parse(lines[0], CSP_REPORT_AGGREGATION.NEW_KEY_EVENT)).toEqual(violation());
        expect(parse(lines[1], CSP_REPORT_AGGREGATION.NEW_KEY_EVENT).document).toBe('/login');
        agg.flush();
        expect(lines).toHaveLength(3);
        expect(parse(lines[2], CSP_REPORT_AGGREGATION.SUMMARY_EVENT)).toEqual({
            windowMinutes: 1, reports: 4, keys: 2,
            entries: [
                { directive: 'script-src-elem', blocked: 'inline', document: '/settings', disposition: 'report', count: 3 },
                { directive: 'script-src-elem', blocked: 'inline', document: '/login', disposition: 'report', count: 1 },
            ],
            omittedKeys: 0, overflow: 0, dropped: 2, malformed: 1,
        });
        // 빈 주기는 조용히 지나가고, 다음 주기의 첫 위반은 다시 개별 기록한다.
        agg.flush();
        expect(lines).toHaveLength(3);
        agg.ingest({ violations: [violation()], dropped: 0, malformed: false });
        agg.flush();
        expect(lines).toHaveLength(5);
        expect(parse(lines[3], CSP_REPORT_AGGREGATION.NEW_KEY_EVENT)).toEqual(violation());
        expect(parse(lines[4], CSP_REPORT_AGGREGATION.SUMMARY_EVENT).entries).toEqual([
            { directive: 'script-src-elem', blocked: 'inline', document: '/settings', disposition: 'report', count: 1 },
        ]);
        agg.stop();
    });

    it('키 수 상한을 넘는 새 키는 로그 없이 overflow 로, 요약은 많이 난 순으로 상한까지만', () => {
        const { agg, lines } = make({ maxKeys: 2, summaryMaxEntries: 1 });
        agg.ingest({ violations: [violation({ document: '/a' }), violation({ document: '/b' }), violation({ document: '/b' }), violation({ document: '/c' })], dropped: 0, malformed: false });
        expect(lines).toHaveLength(2);
        agg.flush();
        const summary = parse(lines[2], CSP_REPORT_AGGREGATION.SUMMARY_EVENT);
        expect(summary.entries).toEqual([{ directive: 'script-src-elem', blocked: 'inline', document: '/b', disposition: 'report', count: 2 }]);
        expect([summary.keys, summary.omittedKeys, summary.overflow, summary.reports]).toEqual([2, 1, 1, 3]);
        agg.stop();
    });

    it('요약은 주기 타이머가 남긴다(처음 받을 때 시작)', () => {
        jest.useFakeTimers();
        const { agg, lines } = make();
        jest.advanceTimersByTime(120_000);
        expect(lines).toHaveLength(0); // 받은 것이 없으면 타이머도 없다
        agg.ingest({ violations: [violation(), violation()], dropped: 0, malformed: false });
        jest.advanceTimersByTime(60_000);
        expect(lines).toHaveLength(2);
        expect(parse(lines[1], CSP_REPORT_AGGREGATION.SUMMARY_EVENT).reports).toBe(2);
        agg.stop();
    });

    it('포화로 누락된 키도 다음 주기에는 개별 집계한다', () => {
        jest.useFakeTimers();
        const { agg, lines } = make({ maxKeys: 1 });
        const next = violation({ document: '/login' });
        agg.ingest({ violations: [violation(), next], dropped: 0, malformed: false });
        jest.advanceTimersByTime(60_000);
        expect(parse(lines[1], CSP_REPORT_AGGREGATION.SUMMARY_EVENT).overflow).toBe(1);

        agg.ingest({ violations: [next, next], dropped: 0, malformed: false });
        jest.advanceTimersByTime(60_000);
        expect(lines).toHaveLength(4);
        expect(parse(lines[2], CSP_REPORT_AGGREGATION.NEW_KEY_EVENT)).toEqual(next);
        expect(parse(lines[3], CSP_REPORT_AGGREGATION.SUMMARY_EVENT)).toMatchObject({
            keys: 1, reports: 2, overflow: 0, entries: [{ document: next.document, count: 2 }],
        });
        agg.stop();
    });

    it('집계 키는 4필드로만 정해진다(위치·형식이 달라도 같은 키)', () => {
        expect(cspViolationKey(violation({ source: 'https://a/x.js', line: 1, format: 'report-uri' })))
            .toBe(cspViolationKey(violation()));
        expect(cspViolationKey(violation({ disposition: 'enforce' }))).not.toBe(cspViolationKey(violation()));
    });
});
