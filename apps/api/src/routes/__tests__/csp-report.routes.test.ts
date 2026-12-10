/**
 * POST CSP_REPORT.PATH — 실제 파서·리미터 배선(middlewares/setup)과 실제 CSRF 미들웨어(enforce)로
 * 세 형식이 204 로 집계에 닿는지, 상한 413, IP 리미터(파서보다 앞)·일반 리미터 제외, CSRF 면제를 확인한다.
 */
const mockGeneralLimiter = jest.fn((_req: unknown, _res: unknown, next: () => void) => next());
jest.mock('../../middlewares/index', () => {
    const pass = (_req: unknown, _res: unknown, next: () => void) => next();
    return new Proxy({}, {
        get: (_t, name) => (name === 'generalLimiter' ? mockGeneralLimiter : name === '__esModule' ? false : pass),
    });
});
jest.mock('../../config', () => ({
    getConfig: () => ({ trustedProxies: [], csrfProtection: 'enforce', storageBackend: 'memory' }),
}));
jest.mock('../../security/security-audit', () => ({
    ...jest.requireActual('../../security/security-audit'),
    auditHttpDenied: jest.fn(),
}));

import express, { type Request, type Response } from 'express';
import request from 'supertest';
import { CSP_REPORT } from '@openmake/config';
import { setupParsersAndLimiting } from '../../middlewares/setup';
import { csrfProtectionMiddleware } from '../../middlewares/csrf-protection';
import { CSRF_POLICY } from '../../config/security';
import { CSP_REPORT_LIMITS, CSP_REPORT_AGGREGATION } from '../../config/csp-report';
import { RL_CSP_REPORT } from '../../config/rate-limits';
import { errorHandler } from '../../utils/error-handler';
import { createCspReportRouter } from '../csp-report.routes';
import { CspReportAggregator } from '../../security/csp-report';

const lines: string[] = [];
const aggregator = new CspReportAggregator((line) => lines.push(line), { maxKeys: 100, summaryIntervalMs: 60_000, summaryMaxEntries: 10 });

function makeApp() {
    const app = express();
    setupParsersAndLimiting(app);
    // routes/setup 과 같은 순서 — CSRF 는 /api 전체, 보고 라우터는 그 뒤
    app.use('/api', csrfProtectionMiddleware);
    app.use(CSP_REPORT.PATH, createCspReportRouter(aggregator));
    app.post('/api/other', (_req: Request, res: Response) => { res.json({ ok: true }); });
    app.use(errorHandler);
    return app;
}

let ipSeq = 0;
/** 리미터 버킷을 시험마다 나눈다 — 루프백 peer 에서는 CF-Connecting-IP 가 액터 IP 다 */
const freshIp = () => `203.0.113.${++ipSeq}`;

const reportUri = JSON.stringify({
    'csp-report': {
        'document-uri': 'https://chat.example.test/settings?tab=secret',
        'effective-directive': 'script-src-elem', 'violated-directive': 'script-src-elem',
        'blocked-uri': 'inline', disposition: 'report', 'original-policy': "script-src 'nonce-ABC'",
    },
});
const reportTo = JSON.stringify([{
    type: 'csp-violation', url: 'https://chat.example.test/login', age: 1, user_agent: 'UA',
    body: { documentURL: 'https://chat.example.test/login', effectiveDirective: 'connect-src', blockedURL: 'wss://other.example.test/ws', disposition: 'report' },
}]);
/** WebKit: report-to 주소로 Reporting API 보고 한 건(배열 아님)을 application/csp-report 로 보낸다 */
const reportToSingle = JSON.stringify({
    type: 'csp-violation', url: 'https://chat.example.test/usage?secret=1',
    body: { documentURL: 'https://chat.example.test/usage?secret=1', effectiveDirective: 'img-src', blockedURL: 'https://img.example.test/a.png', disposition: 'report' },
});

beforeEach(() => { aggregator.flush(); lines.length = 0; mockGeneralLimiter.mockClear(); });
afterAll(() => aggregator.stop());

describe('POST CSP_REPORT.PATH', () => {
    it('경로는 /api/ 아래다(운영 Caddy 가 백엔드로 직결하고 웹 proxy matcher 의 api 제외에 든다)', () => {
        expect(CSP_REPORT.PATH.startsWith('/api/')).toBe(true);
        expect(CSRF_POLICY.SKIP_POST_PATHS.has(CSP_REPORT.PATH)).toBe(true);
    });

    it.each([
        ['application/csp-report', reportUri, { directive: 'script-src-elem', blocked: 'inline', document: '/settings' }],
        ['application/reports+json', reportTo, { directive: 'connect-src', blocked: 'wss://other.example.test', document: '/login' }],
        ['application/json', reportUri, { directive: 'script-src-elem', blocked: 'inline', document: '/settings' }],
        ['application/csp-report', reportToSingle, { directive: 'img-src', blocked: 'https://img.example.test', document: '/usage' }],
    ])('%s 본문을 받아 204 · 새 키 1줄 (CSRF 토큰 없이)', async (type, body, expected) => {
        const res = await request(makeApp()).post(CSP_REPORT.PATH).set('Content-Type', type).set('CF-Connecting-IP', freshIp()).send(body);
        expect(res.status).toBe(204);
        expect(res.text).toBe('');
        const fresh = lines.filter((l) => l.startsWith(`${CSP_REPORT_AGGREGATION.NEW_KEY_EVENT} `));
        // 같은 키는 두 번째 형식부터 새 줄이 없다 — 이 시험 안에서 이 키의 줄이 0 또는 1개
        expect(fresh.length).toBeLessThanOrEqual(1);
        aggregator.flush();
        const summary = lines.find((l) => l.startsWith(`${CSP_REPORT_AGGREGATION.SUMMARY_EVENT} `)) ?? '';
        expect(JSON.parse(summary.slice(CSP_REPORT_AGGREGATION.SUMMARY_EVENT.length + 1)).entries[0]).toMatchObject({ ...expected, count: 1 });
        expect(lines.join('\n')).not.toMatch(/secret|nonce-ABC/);
    });

    it('CSRF 는 enforce 그대로다 — 같은 조건의 다른 POST 는 403, 보고 경로만 면제', async () => {
        const app = makeApp();
        expect((await request(app).post('/api/other').set('CF-Connecting-IP', freshIp()).send({})).status).toBe(403);
        expect((await request(app).post(`${CSP_REPORT.PATH}-other`).send({})).status).toBe(403);
        expect((await request(app).post(`${CSP_REPORT.PATH}/other`).send({})).status).toBe(403);
        expect((await request(app).put(CSP_REPORT.PATH).send({})).status).toBe(403);
        expect((await request(app).post(CSP_REPORT.PATH).set('Content-Type', 'application/csp-report').set('CF-Connecting-IP', freshIp()).send(reportUri)).status).toBe(204);
    });

    it('상한을 넘는 본문은 413 이고 집계에 닿지 않는다', async () => {
        const big = JSON.stringify({ 'csp-report': { 'document-uri': `https://x.test/${'a'.repeat(CSP_REPORT_LIMITS.MAX_BODY_BYTES)}` } });
        for (const type of ['application/csp-report', 'application/reports+json', 'application/json', 'text/plain']) {
            const res = await request(makeApp()).post(CSP_REPORT.PATH).set('Content-Type', type).set('CF-Connecting-IP', freshIp()).send(big);
            expect(res.status).toBe(413);
        }
        aggregator.flush();
        expect(lines).toHaveLength(0);
    });

    it('받지 않는 형식·깨진 JSON 도 204 — 요약의 malformed 로만 센다', async () => {
        const app = makeApp();
        expect((await request(app).post(CSP_REPORT.PATH).set('Content-Type', 'text/plain').set('CF-Connecting-IP', freshIp()).send('hello')).status).toBe(204);
        expect((await request(app).post(CSP_REPORT.PATH).set('Content-Type', 'application/csp-report').set('CF-Connecting-IP', freshIp()).send('{oops')).status).toBe(204);
        aggregator.flush();
        expect(lines).toHaveLength(1);
        expect(JSON.parse(lines[0].slice(CSP_REPORT_AGGREGATION.SUMMARY_EVENT.length + 1))).toMatchObject({ reports: 0, malformed: 2 });
    });

    it('일반 리미터는 타지 않는다(전용 IP 리미터가 센다) — 다른 /api 경로는 그대로 탄다', async () => {
        const app = makeApp();
        await request(app).post(CSP_REPORT.PATH).set('Content-Type', 'application/csp-report').set('CF-Connecting-IP', freshIp()).send(reportUri);
        expect(mockGeneralLimiter).not.toHaveBeenCalled();
        await request(app).post('/api/other').set('CF-Connecting-IP', freshIp()).send({});
        expect(mockGeneralLimiter).toHaveBeenCalledTimes(1);
    });

    it('IP 리미터가 파서보다 앞이다 — 큰 본문 반복도 같은 예산이고, 넘으면 429', async () => {
        const app = makeApp();
        const ip = freshIp();
        const big = 'x'.repeat(CSP_REPORT_LIMITS.MAX_BODY_BYTES + 1);
        for (let i = 0; i < RL_CSP_REPORT.ipLimit; i += 1) {
            const res = await request(app).post(CSP_REPORT.PATH).set('Content-Type', 'application/csp-report').set('CF-Connecting-IP', ip).send(big);
            expect(res.status).toBe(413);
        }
        const limited = await request(app).post(CSP_REPORT.PATH).set('Content-Type', 'application/csp-report').set('CF-Connecting-IP', ip).send(reportUri);
        expect(limited.status).toBe(429);
        // 다른 IP 는 영향 없음
        expect((await request(app).post(CSP_REPORT.PATH).set('Content-Type', 'application/csp-report').set('CF-Connecting-IP', freshIp()).send(reportUri)).status).toBe(204);
    });
});
