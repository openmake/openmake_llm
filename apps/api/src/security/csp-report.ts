/**
 * CSP 위반 보고 — 본문 해석(report-uri · Reporting API) · 주소 정리 · 집계 키 · 메모리 집계.
 *
 * 웹 화면은 지금 `Content-Security-Policy-Report-Only` 로 보고만 받는다(apps/web `proxy.ts`). 3단계(강제 여부)는 운영 로그를
 * 모아 판단하므로, 여기서는 "어느 화면의 무엇이 막히는가"를 로그 한 줄로 알 수 있게 줄여 남긴다.
 *
 * 개인정보: 원문 본문·원문 주소·script sample·original-policy(nonce 포함)·referrer 는 남기지 않는다. 남기는 주소는
 * query·fragment 를 지우고 id·토큰처럼 보이는 경로 조각을 자리표시로 바꾼다(공유 링크·전달 티켓·게시 키가 로그에 남지 않게).
 *
 * 집계 키 = (effective-directive, blocked 의 출처 또는 종류, 문서 경로 패턴, disposition). 새 키는 즉시 1줄, 같은 키는
 * 메모리에서 세었다가 주기마다 요약 1줄(키 수 상한·주기는 config/csp-report). DB 를 쓰지 않는다.
 */
import {
    CSP_REPORT_AGGREGATION,
    CSP_REPORT_FIELD_PATTERNS,
    CSP_REPORT_LIMITS,
    CSP_REPORT_REDACTION,
} from '../config/csp-report';
import { createLogger } from '../utils/logger';

const logger = createLogger('CspReport');

/** 보고가 온 경로 — report-uri(`{"csp-report":{…}}`) 또는 Reporting API(`[{type:"csp-violation", body:{…}}]`). */
export type CspReportFormat = 'report-uri' | 'report-to';

/** 정리된 위반 1건 — 앞 4개가 집계 키, 나머지는 새 키의 첫 줄에만 싣는 위치 정보. */
export interface CspViolation {
    /** effective-directive (예: `script-src-elem`). */
    directive: string;
    /** 막힌 것의 출처(`https://cdn.example`) 또는 종류(`inline`·`eval`·`data`·`blob`·`chrome-extension` …). */
    blocked: string;
    /** 문서 경로 패턴(예: `/shared/conversation/:id`). http(s) 가 아니면 scheme 이름(`about`). */
    document: string;
    /** `enforce` | `report` | `unknown`. */
    disposition: string;
    /** blocked 가 주소일 때 정리된 주소(출처 + 경로 패턴). */
    blockedUrl?: string;
    /** 위반이 난 스크립트 파일(정리된 주소)과 위치. */
    source?: string;
    line?: number;
    column?: number;
    format: CspReportFormat;
}

export interface ParsedCspReports {
    violations: CspViolation[];
    /** 형식은 맞지만 버린 보고 수(csp-violation 이 아닌 Reporting API 항목 · 요청당 상한 초과). */
    dropped: number;
    /** 본문을 해석할 수 없었는지(빈 본문·JSON 아님·알 수 없는 모양). */
    malformed: boolean;
}

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 로그 필드 길이 상한 — 넘으면 잘라 `…` 를 붙인다. */
function clip(text: string): string {
    const max = CSP_REPORT_LIMITS.FIELD_MAX_CHARS;
    return text.length > max ? `${text.slice(0, max - 1)}${CSP_REPORT_REDACTION.TRUNCATED_TAIL}` : text;
}

function parseUrl(raw: unknown): URL | undefined {
    if (typeof raw !== 'string') return undefined;
    const text = raw.slice(0, CSP_REPORT_LIMITS.RAW_URL_MAX_CHARS).trim();
    if (!text) return undefined;
    try {
        return new URL(text);
    } catch {
        return undefined;
    }
}

function isOriginScheme(url: URL): boolean {
    return (CSP_REPORT_REDACTION.ORIGIN_SCHEMES as readonly string[]).includes(url.protocol);
}

/** `chrome-extension:` → `chrome-extension` */
function schemeName(url: URL): string {
    return clip(url.protocol.replace(/:$/, '').toLowerCase());
}

/** 경로 조각이 id·토큰·사용자 입력처럼 보이는지 — 그렇다면 자리표시로 바꾼다. */
export function isSensitiveSegment(segment: string): boolean {
    const r = CSP_REPORT_REDACTION;
    if (!segment) return false;
    if (r.ENCODED.test(segment) || r.UUID.test(segment) || r.NUMERIC.test(segment)) return true;
    if (segment.length < r.TOKEN_MIN_LENGTH || !r.TOKEN_CHARS.test(segment)) return false;
    return r.UNSPLIT_TOKEN_CHARS.test(segment) || r.HAS_DIGIT.test(segment) || (r.HAS_UPPER.test(segment) && r.HAS_LOWER.test(segment));
}

/** 경로 → 패턴: 민감해 보이는 조각은 자리표시, 조각 수 상한을 넘으면 뒤를 `…` 하나로. */
export function pathPattern(pathname: string): string {
    const segments = pathname.split('/').slice(1);
    const kept = segments.slice(0, CSP_REPORT_LIMITS.MAX_PATH_SEGMENTS)
        .map((segment) => (isSensitiveSegment(segment) ? CSP_REPORT_REDACTION.PLACEHOLDER : segment));
    if (segments.length > kept.length) kept.push(CSP_REPORT_REDACTION.TRUNCATED_TAIL);
    return `/${kept.join('/')}`;
}

/**
 * 보고 속 주소를 로그용으로 정리한다 — http·https·ws·wss 는 `출처 + 경로 패턴`(query·fragment·자격증명 없음),
 * 그 밖의 scheme(data·blob·about·확장 프로그램)은 scheme 이름만. 해석할 수 없으면 undefined.
 */
export function sanitizeReportUrl(raw: unknown): string | undefined {
    const url = parseUrl(raw);
    if (!url) return undefined;
    if (!isOriginScheme(url)) return schemeName(url);
    return clip(`${url.origin}${pathPattern(url.pathname)}`);
}

/** 문서 주소 → 경로 패턴(출처는 뺀다 — 키는 "어느 화면"이다). */
function documentPattern(raw: unknown): string {
    const url = parseUrl(raw);
    if (!url) return CSP_REPORT_REDACTION.UNKNOWN;
    return isOriginScheme(url) ? clip(pathPattern(url.pathname)) : schemeName(url);
}

/** blocked 값 → 집계용 종류(키워드·출처·scheme)와, 주소였다면 정리된 주소. */
function blockedOf(raw: unknown): Pick<CspViolation, 'blocked' | 'blockedUrl'> {
    if (typeof raw !== 'string' || !raw.trim()) return { blocked: CSP_REPORT_REDACTION.UNKNOWN };
    const keyword = raw.trim().toLowerCase();
    if ((CSP_REPORT_REDACTION.BLOCKED_KEYWORDS as readonly string[]).includes(keyword)) return { blocked: keyword };
    const url = parseUrl(raw);
    if (!url) return { blocked: CSP_REPORT_REDACTION.UNKNOWN };
    if (!isOriginScheme(url)) return { blocked: schemeName(url) };
    return { blocked: clip(url.origin), blockedUrl: sanitizeReportUrl(raw) };
}

/** effective-directive(없으면 violated-directive 의 첫 낱말) — 브라우저 형식이 아니면 unknown 으로 접는다. */
function directiveOf(effective: unknown, violated: unknown): string {
    const raw = typeof effective === 'string' && effective.trim() ? effective : violated;
    if (typeof raw !== 'string') return CSP_REPORT_REDACTION.UNKNOWN;
    const name = raw.trim().split(/\s+/)[0].toLowerCase();
    return CSP_REPORT_FIELD_PATTERNS.DIRECTIVE.test(name) ? name : CSP_REPORT_REDACTION.UNKNOWN;
}

function dispositionOf(raw: unknown): string {
    const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    return (CSP_REPORT_FIELD_PATTERNS.DISPOSITIONS as readonly string[]).includes(value) ? value : CSP_REPORT_REDACTION.UNKNOWN;
}

function positionOf(raw: unknown): number | undefined {
    const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= CSP_REPORT_LIMITS.MAX_POSITION ? n : undefined;
}

interface RawViolationFields {
    document: unknown;
    effectiveDirective: unknown;
    violatedDirective: unknown;
    blocked: unknown;
    disposition: unknown;
    sourceFile: unknown;
    line: unknown;
    column: unknown;
}

function toViolation(fields: RawViolationFields, format: CspReportFormat): CspViolation {
    const violation: CspViolation = {
        directive: directiveOf(fields.effectiveDirective, fields.violatedDirective),
        ...blockedOf(fields.blocked),
        document: documentPattern(fields.document),
        disposition: dispositionOf(fields.disposition),
        format,
    };
    const source = sanitizeReportUrl(fields.sourceFile);
    if (source) {
        violation.source = source;
        violation.line = positionOf(fields.line);
        violation.column = positionOf(fields.column);
    }
    return violation;
}

/** report-uri 형식 `{"csp-report": {"document-uri": …}}` */
function fromReportUri(report: Json): CspViolation {
    return toViolation({
        document: report['document-uri'],
        effectiveDirective: report['effective-directive'],
        violatedDirective: report['violated-directive'],
        blocked: report['blocked-uri'],
        disposition: report.disposition,
        sourceFile: report['source-file'],
        line: report['line-number'],
        column: report['column-number'],
    }, 'report-uri');
}

/** Reporting API 형식의 csp-violation 한 건 `{type, url, body: {documentURL, …}}` */
function fromReportTo(entry: Json, body: Json): CspViolation {
    return toViolation({
        document: body.documentURL ?? entry.url,
        effectiveDirective: body.effectiveDirective,
        violatedDirective: body.violatedDirective,
        blocked: body.blockedURL,
        disposition: body.disposition,
        sourceFile: body.sourceFile,
        line: body.lineNumber,
        column: body.columnNumber,
    }, 'report-to');
}

function decodeBody(body: unknown): unknown {
    if (Buffer.isBuffer(body)) {
        if (!body.length) return undefined;
        try {
            return JSON.parse(body.toString('utf8'));
        } catch {
            return undefined;
        }
    }
    return body;
}

/**
 * CSP 위반 보고 본문(원문 바이트 또는 이미 해석된 JSON)을 정리된 위반 목록으로 바꾼다. 던지지 않는다.
 * 받는 모양: report-uri 의 `{"csp-report":{…}}` · Reporting API 의 보고 배열(Chromium, `application/reports+json`) ·
 * Reporting API 보고 하나(WebKit 은 report-to 주소로 배열이 아닌 보고 한 건을 `application/csp-report` 로 보낸다).
 */
export function parseCspReportBody(body: unknown): ParsedCspReports {
    const data = decodeBody(body);
    const max = CSP_REPORT_LIMITS.MAX_REPORTS_PER_REQUEST;
    if (isObject(data) && isObject(data['csp-report'])) {
        return { violations: [fromReportUri(data['csp-report'])], dropped: 0, malformed: false };
    }
    if (isObject(data) && typeof data.type === 'string') {
        return parseCspReportBody([data]);
    }
    if (Array.isArray(data)) {
        const violations: CspViolation[] = [];
        let dropped = 0;
        for (const entry of data) {
            if (isObject(entry) && entry.type === 'csp-violation' && isObject(entry.body) && violations.length < max) {
                violations.push(fromReportTo(entry, entry.body));
            } else {
                dropped += 1;
            }
        }
        return { violations, dropped, malformed: false };
    }
    return { violations: [], dropped: 0, malformed: true };
}

/** 집계 키 — 4필드를 JSON 배열로(구분 문자가 값에 섞여도 겹치지 않게). */
export function cspViolationKey(v: Pick<CspViolation, 'directive' | 'blocked' | 'document' | 'disposition'>): string {
    return JSON.stringify([v.directive, v.blocked, v.document, v.disposition]);
}

function keyFields(v: CspViolation): Pick<CspViolation, 'directive' | 'blocked' | 'document' | 'disposition'> {
    return { directive: v.directive, blocked: v.blocked, document: v.document, disposition: v.disposition };
}

export interface CspReportAggregatorOptions {
    maxKeys: number;
    summaryIntervalMs: number;
    summaryMaxEntries: number;
}

const DEFAULT_AGGREGATOR_OPTIONS: CspReportAggregatorOptions = {
    maxKeys: CSP_REPORT_AGGREGATION.MAX_KEYS,
    summaryIntervalMs: CSP_REPORT_AGGREGATION.SUMMARY_INTERVAL_MS,
    summaryMaxEntries: CSP_REPORT_AGGREGATION.SUMMARY_MAX_ENTRIES,
};

/**
 * 메모리 집계 — 처음 보는 키는 즉시 `csp-violation {…}` 1줄, 주기마다 그 주기에 받은 키별 건수(첫 건 포함)를
 * `csp-summary {…}` 1줄로. 키는 프로세스 동안 maxKeys 까지만 기억하고, 넘는 새 키는 요약의 overflow 로만 센다.
 * 요약은 받은 것이 있을 때만 남긴다. 타이머는 처음 받을 때 시작하고 프로세스 종료를 붙잡지 않는다(unref).
 */
export class CspReportAggregator {
    private readonly seen = new Map<string, CspViolation>();
    private window = new Map<string, number>();
    private overflow = 0;
    private dropped = 0;
    private malformed = 0;
    private timer: ReturnType<typeof setInterval> | undefined;

    constructor(
        private readonly log: (line: string) => void = (line) => logger.info(line),
        private readonly options: CspReportAggregatorOptions = DEFAULT_AGGREGATOR_OPTIONS,
    ) {}

    ingest(parsed: ParsedCspReports): void {
        this.dropped += parsed.dropped;
        if (parsed.malformed) this.malformed += 1;
        for (const violation of parsed.violations) this.record(violation);
        this.ensureTimer();
    }

    private record(violation: CspViolation): void {
        const key = cspViolationKey(violation);
        if (!this.seen.has(key)) {
            if (this.seen.size >= this.options.maxKeys) {
                this.overflow += 1;
                return;
            }
            this.seen.set(key, violation);
            this.log(`${CSP_REPORT_AGGREGATION.NEW_KEY_EVENT} ${JSON.stringify(violation)}`);
        }
        this.window.set(key, (this.window.get(key) ?? 0) + 1);
    }

    /** 이 주기의 요약 1줄을 남기고 주기 집계를 비운다(받은 것이 없으면 아무것도 남기지 않는다). */
    flush(): void {
        if (!this.window.size && !this.overflow && !this.dropped && !this.malformed) return;
        const ranked = [...this.window].sort((a, b) => b[1] - a[1]);
        const entries = ranked.slice(0, this.options.summaryMaxEntries).map(([key, count]) => {
            const first = this.seen.get(key);
            return { ...(first ? keyFields(first) : {}), count };
        });
        const summary = {
            windowMinutes: Math.round(this.options.summaryIntervalMs / 60_000),
            reports: ranked.reduce((sum, [, count]) => sum + count, 0),
            keys: ranked.length,
            entries,
            omittedKeys: ranked.length - entries.length,
            overflow: this.overflow,
            dropped: this.dropped,
            malformed: this.malformed,
        };
        this.log(`${CSP_REPORT_AGGREGATION.SUMMARY_EVENT} ${JSON.stringify(summary)}`);
        this.window = new Map();
        this.overflow = 0;
        this.dropped = 0;
        this.malformed = 0;
    }

    /** 타이머를 멈춘다(시험·종료용). */
    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
    }

    private ensureTimer(): void {
        if (this.timer) return;
        this.timer = setInterval(() => this.flush(), this.options.summaryIntervalMs);
        this.timer.unref?.();
    }
}

let sharedAggregator: CspReportAggregator | undefined;

/** 프로세스 공용 집계기(처음 부를 때 만든다). */
export function getCspReportAggregator(): CspReportAggregator {
    sharedAggregator ??= new CspReportAggregator();
    return sharedAggregator;
}
