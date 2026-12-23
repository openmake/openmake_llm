/**
 * 웹 스크래퍼 2단계 — Playwright 로 페이지를 렌더링해 HTML 을 돌려준다(SPA 폴백).
 *
 * 호출마다 새 브라우저를 띄우므로 동시 실행 상한을 두고, 모든 연결을 주소를 고정하는 프록시로 보내며,
 * 요청 가드 밖의 통신 경로(서비스 워커·WebSocket)는 닫는다.
 *
 * @module utils/web-scraper-playwright
 * @see utils/web-scraper.ts - 폴백 순서와 HTML → Markdown 변환
 * @see security/pinned-forward-proxy.ts - 이름을 한 번만 풀어 검사한 주소로 연결하는 프록시
 */

import type { Browser } from 'playwright-core';
import { startPinnedForwardProxy } from '../security/pinned-forward-proxy';
import { validateOutboundUrl } from '../security/ssrf-guard';
import { SCRAPER_CONFIG } from '../config/web-scraper';
import { createLogger } from './logger';
import { createRouteGuard } from './web-scraper-route-guard';

const logger = createLogger('WebScraper');

/** 브라우저 동시 실행 수 */
const playwrightSlots = { inFlight: 0 };

/** 상한 미만이면 자리를 하나 잡고 true, 상한이면 false. 자리는 호출자가 끝날 때 돌려준다. */
export function acquirePlaywrightSlot(state: { inFlight: number }, max: number): boolean {
    if (state.inFlight >= max) return false;
    state.inFlight += 1;
    return true;
}

/**
 * 페이지를 렌더링한 HTML. 상한이면 바로 던진다 — 호출부가 다음 폴백으로 넘어간다.
 */
export async function renderPageHtml(url: string, timeoutMs: number): Promise<string> {
    if (!acquirePlaywrightSlot(playwrightSlots, SCRAPER_CONFIG.PLAYWRIGHT_MAX_CONCURRENT)) {
        throw new Error('브라우저 스크래핑 동시 실행 상한 초과');
    }
    try {
        return await renderWithBrowser(url, timeoutMs);
    } finally {
        playwrightSlots.inFlight -= 1;
    }
}

async function renderWithBrowser(url: string, timeoutMs: number): Promise<string> {
    let chromium;
    try {
        const pw = await import('playwright-core');
        chromium = pw.chromium;
    } catch {
        throw new Error('playwright-core가 설치되지 않았습니다. SPA 스크래핑을 사용하려면 npm install playwright-core를 실행하세요.');
    }

    await validateOutboundUrl(url);
    // 브라우저가 스스로 이름을 풀어 연결하는 일이 없게 한다 — 리다이렉트·iframe·하위 요청까지 모든 연결이 이 프록시를
    // 지나고, 프록시는 이름을 한 번 풀어 검사한 그 주소로 연결한다. 브라우저 실행마다 띄우고 함께 닫는다.
    const proxy = await startPinnedForwardProxy();
    try {
        const browser = await chromium.launch({
            headless: true,
            proxy: { server: proxy.url, bypass: SCRAPER_CONFIG.BROWSER_PROXY_BYPASS },
            args: [...SCRAPER_CONFIG.BROWSER_NETWORK_ARGS],
        });
        return await renderInBrowser(browser, url, timeoutMs);
    } finally {
        await proxy.close();
    }
}

/** 띄운 브라우저로 페이지를 열어 HTML 을 돌려준다. 끝나면 브라우저를 닫는다. */
async function renderInBrowser(browser: Browser, url: string, timeoutMs: number): Promise<string> {
    try {
        // 스크래핑에는 서비스 워커·WebSocket 이 필요 없다 — 요청 가드 밖의 통신 경로를 닫는다.
        const context = await browser.newContext({ serviceWorkers: 'block' });
        const page = await context.newPage();
        await page.routeWebSocket('**', (ws) => ws.close());
        // 겹방어: 연결 주소는 위 프록시가 고정한다. 여기서는 문서 네비게이션과 하위 리소스(img/css/script/fetch)
        // 요청을 validateOutboundUrl 로 한 번 더 검사해 내부 주소로 가는 요청을 브라우저 안에서 먼저 끊는다.
        const guard = createRouteGuard(validateOutboundUrl);
        await page.route('**/*', async (route) => {
            const request = route.request();
            if (!(await guard(request.url()))) {
                logger.warn(`[${url}] Playwright 네비게이션 SSRF 차단: ${request.url()}`);
                await route.abort('blockedbyclient');
                return;
            }
            await route.continue();
        });
        await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs });
        // 안전망: route 가 못 잡은 클라이언트측(JS/meta) redirect 대비 최종 URL 재검증.
        await validateOutboundUrl(page.url());
        return (await page.content()).slice(0, SCRAPER_CONFIG.MAX_BODY_BYTES);
    } finally {
        await browser.close();
    }
}
