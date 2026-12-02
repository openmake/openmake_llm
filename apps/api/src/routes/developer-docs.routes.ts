/**
 * ============================================================
 * Developer Docs Routes - 개발자 문서 API 라우트
 * ============================================================
 *
 * API 문서 콘텐츠를 서버 사이드에서 제공합니다.
 * 마크다운 원문 반환, SPA 리다이렉트, Quick Start 가이드 등
 * 외부 개발자를 위한 문서화 엔드포인트입니다.
 *
 * @module routes/developer-docs.routes
 * @description
 * - GET /api/docs/developer      - Developer 문서 페이지 리다이렉트 (302 → /developer)
 * - GET /api/docs/api-reference   - API Reference 위치(OpenAPI·Swagger UI) 안내
 * - GET /api/docs/quickstart      - Quick Start 가이드 (인라인 JSON)
 *
 */

import { Router, Request, Response } from 'express';
import { developerQuickStartCommands } from '@openmake/shared-types';
import { success } from '../utils/api-response';

const router = Router();

/**
 * 문서에 찍히는 예시 주소 — 요청 호스트에서 유도한다.
 * 플레이스홀더(`https://your-domain`)를 내려주면 사용자가 그대로 복사해 실패한다
 * (2026-09-13 라이브 점검에서 확인). 프록시(Caddy/CF) 뒤라 x-forwarded-* 를 먼저 본다.
 */
function publicBaseUrl(req: Request): string {
    const envUrl = process.env.OMK_APP_URL?.trim().replace(/\/$/, '');
    if (envUrl) return envUrl;
    // req.protocol / req.host 은 `trust proxy` 설정(TRUSTED_PROXIES)에 따라서만 x-forwarded-* 를
    // 반영한다 — 헤더를 직접 읽으면 신뢰하지 않는 클라이언트도 문서의 예시 주소를 바꿔 넣을 수 있다.
    const proto = req.protocol === 'http' ? 'http' : 'https';
    const rawHost = req.host || 'localhost';
    const host = /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/i.test(rawHost) ? rawHost : 'localhost';
    return `${proto}://${host}`;
}

/**
 * GET /api/docs/developer
 * Developer 문서 SPA 페이지로 리다이렉트
 */
router.get('/developer', (_req: Request, res: Response) => {
    // 구 정적 페이지(/developer.html)는 Next.js 이전으로 사라졌다 — 실제 페이지로 보낸다.
    res.redirect(302, '/developer');
});

/**
 * GET /api/docs/api-reference
 * API Reference 마크다운 원문 제공 (JSON 래핑)
 */
router.get('/api-reference', (req: Request, res: Response) => {
    // 구현: 레포에 없는 마크다운(docs/api/*.md)을 읽어 늘 404 였다 — 실제로 제공 중인
    // OpenAPI 계약과 Swagger UI 를 가리킨다(2026-09-13 라이브 점검).
    const base = publicBaseUrl(req);
    res.json(success({
        title: 'OpenMake LLM API Reference',
        format: 'openapi',
        openapiUrl: `${base}/api/openapi.json`,
        swaggerUiUrl: `${base}/api-docs`,
        quickstartUrl: `${base}/api/docs/quickstart`,
        docsPageUrl: `${base}/developer`,
    }));
});

/**
 * GET /api/docs/quickstart
 * Quick Start 가이드 (인라인 JSON)
 */
router.get('/quickstart', (req: Request, res: Response) => {
    const base = publicBaseUrl(req);
    const examples = developerQuickStartCommands(base);
    res.json(success({
        title: 'Quick Start Guide',
        baseUrl: base,
        steps: [
            { step: 1, title: 'OpenMake API 키 발급', description: '개발자 메뉴에서 API 키를 발급합니다.', href: '/api-access' },
            { step: 2, title: '모델 목록 조회', description: 'GET /api/v1/models 로 사용할 모델을 확인합니다.', curl: examples.models },
            { step: 3, title: '채팅 요청', description: '모델 목록의 id를 예제의 MODEL_ID_FROM_LIST 자리에 넣고 POST /api/v1/chat/completions 로 응답을 요청합니다.', curl: examples.chatCompletion },
            { step: 4, title: '스트리밍 응답', description: 'stream: true 로 토큰을 실시간으로 받습니다.', curl: examples.streaming },
        ],
        documentation_url: `${base}/developer`,
    }));
});

export default router;
