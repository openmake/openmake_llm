/**
 * 폰에서 보기(/remote) — 진짜 브라우저에서만 볼 수 있는 것.
 * 크기 재기는 서버 없이 돈다. 방문 기록은 띄워 둔 웹 서버의 주소를 E2E_WEB_URL 로 주었을 때만 돈다.
 */
import { expect, test } from '@playwright/test';
import { holdStyles, measureScreens, serveScreens, type Measured } from './helpers/remote-screens';

/** 작은 폰, 보통 폰, 태블릿 */
const SIZES: [number, number][] = [[360, 740], [390, 844], [768, 1024]];
/** 한 번에 그리는 상태의 수 */
const BATCH = 12;

test('모든 상태가 두 말과 세 폭에서 넘치거나 잘리지 않고, 단추는 44px 이상이다', async ({ page }) => {
    test.setTimeout(120_000);
    const screens = await serveScreens();
    try {
        await page.goto(screens.url);
        const names = await page.evaluate(() => (window as unknown as { stateNames: string[] }).stateNames);
        const measured: Measured[] = [];
        for (const lang of ['ko', 'en']) {
            for (let i = 0; i < names.length; i += BATCH) measured.push(...await page.evaluate(measureScreens, { names: names.slice(i, i + BATCH), lang, sizes: SIZES }));
        }
        expect(measured).toHaveLength(names.length * 2 * SIZES.length);
        expect(measured.filter((m) => m.isBlank || m.problems.length > 0)).toEqual([]);
    } finally {
        await screens.close();
    }
});

test('스타일이 오기 전에 떠나도 방문 기록에 QR 의 값이 남지 않는다', async ({ page, browserName }) => {
    const web = process.env.E2E_WEB_URL;
    test.skip(!web, 'E2E_WEB_URL(웹 서버 주소)이 없다');
    test.skip(browserName !== 'chromium', '방문 기록은 CDP 로 읽는다');
    const held = await holdStyles(web!);
    try {
        const cdp = await page.context().newCDPSession(page);
        const visited = async () => (await cdp.send('Page.getNavigationHistory')).entries.map((e) => e.url);
        await page.goto(`${held.url}/remote#omk1.not-a-real-code`, { waitUntil: 'commit' });
        await held.asked;
        await expect.poll(async () => (await visited()).at(-1)).toBe(`${held.url}/remote`);
        await page.goto(`${held.url}/manifest.webmanifest`);
        expect((await visited()).slice(-2)).toEqual([`${held.url}/remote`, `${held.url}/manifest.webmanifest`]);
    } finally {
        held.release();
        await held.close();
    }
});
