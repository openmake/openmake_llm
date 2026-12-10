/**
 * POST CSP_REPORT.PATH (@openmake/config) — 웹 화면의 CSP 위반 보고 수신(Report-Only 단계).
 *
 * 브라우저가 보낸다: report-uri(`application/csp-report`) · Reporting API(`application/reports+json`) · 일반 JSON.
 * 인증 없음 · CSRF 면제(브라우저 보고에는 토큰 헤더가 없다 — config/security CSRF_POLICY.SKIP_POST_PATHS) · IP 당 리밋 ·
 * 전용 본문 파서(작은 상한, 넘으면 413) · 응답은 항상 204(형식이 틀린 본문도 — 요약의 malformed 로만 센다).
 * 리미터와 파서는 `/api/` JSON 파서보다 먼저 걸어야 해서 middlewares/setup 이 경로에 붙이고, 이 라우터는 받은 본문을 집계한다.
 */
import express, { Router, type Request, type RequestHandler, type Response } from 'express';
import { CSP_REPORT_LIMITS } from '../config/csp-report';
import { RL_CSP_REPORT } from '../config/rate-limits';
import { createAdvancedRateLimiter } from '../middlewares/rate-limiters';
import { getCspReportAggregator, parseCspReportBody, type CspReportAggregator } from '../security/csp-report';

/** IP 로만 센다 — 공개 수신이라 신원 해석(JWT 검증·블랙리스트 조회)을 하지 않는다. 파서보다 앞이라 큰 본문 반복도 같은 예산이다. */
export const cspReportLimiter = createAdvancedRateLimiter({
    name: 'csp-report',
    windowMs: RL_CSP_REPORT.windowMs,
    ipLimit: RL_CSP_REPORT.ipLimit,
    apiKeyActor: false,
    message: 'CSP 보고가 너무 많습니다.',
}, async () => null);

/** 전송 형식과 관계없이 상한을 넘으면 413. 허용한 형식의 본문만 라우트에서 해석한다. */
export const cspReportBodyParser: RequestHandler = express.raw({
    type: () => true,
    limit: CSP_REPORT_LIMITS.MAX_BODY_BYTES,
});

const CONTENT_TYPES = [...CSP_REPORT_LIMITS.CONTENT_TYPES];

export function createCspReportRouter(aggregator?: CspReportAggregator): Router {
    const router = Router();
    router.post('/', (req: Request, res: Response) => {
        const body: unknown = req.is(CONTENT_TYPES) ? req.body : undefined;
        (aggregator ?? getCspReportAggregator()).ingest(parseCspReportBody(body));
        res.status(204).end();
    });
    return router;
}

export const cspReportRouter = createCspReportRouter();
