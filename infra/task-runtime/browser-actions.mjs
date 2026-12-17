/**
 * browser-actions — 샌드박스 브라우저의 액션 실행(공용: browser-daemon·browser-runner).
 *
 * 액션 하나를 실행해 결과마다 status 를 붙이고(done·failed·unknown, 실행하지 않은 것은 not_run), 호출 하나의 액션 목록을
 * if·repeat 를 포함해 실행한다(browser-flow.mjs). 두 실행기가 같은 판정을 쓰게 하려고 따로 둔다.
 *
 * status 판정 — "외부에 쓰기가 나갔을 수 있는가":
 *   - 클릭류(click·smartClick)는 trial 로 요소를 먼저 확인한다. 여기서 실패하면 failed, 본 클릭의 오류는 unknown.
 *   - press 의 오류는 unknown. fill 류·읽기·이동의 오류는 failed.
 *   - 진행 중에 탭이 죽으면(crash) 쓰기 액션은 unknown — 죽은 탭의 액션은 상한까지 끝나지 않으므로(실측) crash 와 겨룬다.
 */
import { filledValue, readTextOrValue } from './field-value.mjs';
import { runBrowserFlow } from './browser-flow.mjs';

/** 한 호출에서 실행할 수 있는 단순 액션 수 */
export const MAX_ACTIONS = 40;
/** 액션 하나의 기본 상한(ms) */
export const DEFAULT_ACTION_TIMEOUT_MS = 20000;
const WORKSPACE = '/workspace';
const TEXT_MAX = 8000;
const ELEMENTS_MAX = 100;

/** 페이지가 있어야 의미 있는 액션 — about:blank 에서는 빈 결과가 "성공"으로 돌아가므로 실패로 돌린다. */
export const PAGE_ACTIONS = new Set([
    'click', 'fill', 'snapshot', 'smartClick', 'smartFill', 'press', 'waitFor', 'screenshot', 'extractText', 'extractHtml',
]);
/** 진행 중에 탭이 죽으면 결과 불명인 쓰기 액션(@openmake/config 의 classifyBrowserAction 의 write·click 과 같다, dialog 는 정책만 바꾼다). */
export const WRITE_ACTIONS = new Set(['click', 'smartClick', 'fill', 'smartFill', 'press']);

// a11y 폴백 — CSS 셀렉터가 실패하는 페이지에서 상호작용 요소를 {role,name} 으로 재해석한다.
const INTERACTIVE_ROLES = new Set([
    'button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'menuitem',
    'tab', 'switch', 'searchbox', 'slider', 'spinbutton', 'option',
]);

/** ariaSnapshot() YAML(줄당 `- role "name" [attrs]`)에서 상호작용 요소만 {role,name} 으로 추출(playwright 1.61 은 page.accessibility 가 없다). */
export function parseAriaSnapshot(yaml) {
    const acc = [];
    for (const line of String(yaml).split('\n')) {
        const m = line.match(/^\s*-\s+([a-z]+)\s+"([^"]*)"/);
        if (m && INTERACTIVE_ROLES.has(m[1])) acc.push({ role: m[1], name: m[2].slice(0, 120) });
    }
    return acc;
}

/** 상호작용 요소 목록({index,role,name}) */
export async function readElements(page) {
    const yaml = await page.locator('body').ariaSnapshot();
    return parseAriaSnapshot(yaml).slice(0, ELEMENTS_MAX).map((e, index) => ({ index, ...e }));
}

/** 현재 화면 — 주소·제목·상호작용 요소. 요소를 못 읽어도 주소·제목은 준다. */
export async function readScreen(page) {
    return {
        url: page.url(),
        title: await page.title().catch(() => ''),
        elements: await readElements(page).catch(() => []),
    };
}

/** screenshot 파일명 — 컨테이너 표기(/workspace/x.png)·./ 접두는 벗긴다(벗기지 않으면 `_workspace_x.png` 가 된다). */
export function screenshotName(path, key) {
    let name = String(path || '');
    if (name.startsWith(`${WORKSPACE}/`)) name = name.slice(WORKSPACE.length + 1);
    return name.replace(/^(\.\/)+/, '').replace(/[^A-Za-z0-9._-]/g, '_') || `screenshot-${key}.png`;
}

/** 이동해도 되는 주소 — http(s) 와 빈 페이지만. */
export function isNavigableUrl(url) {
    if (typeof url !== 'string') return false;
    if (url.trim() === 'about:blank') return true;
    try { return ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; }
}

/** allowlist(null 이면 제한 없음) 안의 호스트인가 */
export function hostAllowedBy(allowlist, url) {
    if (!allowlist) return true;
    try {
        const h = new URL(url).hostname;
        return allowlist.some((d) => h === d || h.endsWith('.' + d));
    } catch { return false; }
}

/** 목적지 검사에 걸린 연결을 액션 오류에 덧붙인다 — 브라우저 오류(ERR_TUNNEL_CONNECTION_FAILED)만으로는 이유를 알 수 없다. */
export function withDenied(message, denied, viaProxy) {
    if (viaProxy && /ERR_TUNNEL_CONNECTION_FAILED/.test(message)) {
        return `${message} — egress 프록시가 연결을 거절했습니다(허용 도메인·허용 포트 밖이거나 사설 주소)`;
    }
    if (denied.length === 0) return message;
    return `${message} — 목적지 차단: ${[...new Set(denied.map((d) => d.reason))].slice(0, 3).join(' / ')}`;
}

const errorText = (e) => String((e && e.message) || e);

/**
 * 단순 액션 하나를 실행하는 함수를 만든다. 돌려준 함수는 던지지 않고 결과({i,type,ok,status,...})를 돌려준다.
 *   page()            — 지금 탭(Promise 가능)
 *   allowlist, timeout, dialogPolicy, denied(목적지 차단 기록 — 액션마다 비운다), viaProxy, blankPageError
 *   saveScreenshot(page, name, fullPage) — 결과에 덧붙일 필드({path} 또는 {path,image})
 *   watchCrash(page)  — 선택. { crashed: Promise(거절), isCrashed(), dispose() }
 *   drainDownloads()  — 선택. 이 액션 동안 막힌 다운로드 목록
 */
export function createActionRunner(opts) {
    const { allowlist, timeout, dialogPolicy, denied, viaProxy, blankPageError, saveScreenshot } = opts;

    const runAction = async (page, a, i, key, progress) => {
        if (PAGE_ACTIONS.has(a?.type) && page.url() === 'about:blank') throw new Error(blankPageError);
        switch (a?.type) {
            case 'goto': {
                if (!isNavigableUrl(a.url)) throw new Error(`이동할 수 없는 주소입니다(http·https·about:blank 만): ${String(a.url).slice(0, 200)}`);
                if (!hostAllowedBy(allowlist, a.url)) throw new Error(`allowlist 차단: ${a.url} — 허용 목록(${allowlist.join(', ')})에 없는 호스트입니다. 목록에 도메인을 추가하거나 allowlist 인자를 생략하세요`);
                const res = await page.goto(a.url, { waitUntil: a.waitUntil || 'domcontentloaded', timeout });
                // 평문 HTTP 는 검사 프록시의 403 본문이 페이지로 뜬다 — 성공으로 돌리지 않는다.
                if (res?.headers()['x-guard-proxy'] === 'denied') throw new Error(`이동하지 못했습니다: ${page.url()}`);
                return { i, type: a.type, ok: true, url: page.url() };
            }
            case 'click':
                await page.click(a.selector, { timeout, trial: true });
                progress.committed = true;
                await page.click(a.selector, { timeout });
                return { i, type: a.type, ok: true };
            case 'fill':
                await page.fill(a.selector, String(a.text ?? ''), { timeout });
                // 실제 값을 돌려준다 — 확인하려고 같은 입력을 되풀이하지 않게(field-value.mjs).
                return { i, type: a.type, ok: true, ...(await filledValue(page.locator(a.selector).first())) };
            case 'snapshot':
                return { i, type: a.type, ok: true, elements: await readElements(page) };
            case 'smartClick': {
                const target = page.getByRole(a.role, { name: a.name }).nth(Number(a.nth) || 0);
                await target.click({ timeout, trial: true });
                progress.committed = true;
                await target.click({ timeout });
                return { i, type: a.type, ok: true };
            }
            case 'smartFill': {
                const field = page.getByRole(a.role, { name: a.name }).nth(Number(a.nth) || 0);
                await field.fill(String(a.text ?? ''), { timeout });
                return { i, type: a.type, ok: true, ...(await filledValue(field)) };
            }
            case 'dialog':
                dialogPolicy.set(a);
                return { i, type: a.type, ok: true };
            case 'press':
                progress.committed = true;
                await page.keyboard.press(a.key);
                return { i, type: a.type, ok: true };
            case 'wait':
                await page.waitForTimeout(Math.min(Number(a.ms) || 0, 10000));
                return { i, type: a.type, ok: true };
            case 'waitFor':
                await page.waitForSelector(a.selector, { timeout });
                return { i, type: a.type, ok: true };
            case 'screenshot':
                return { i, type: a.type, ok: true, ...(await saveScreenshot(page, screenshotName(a.path, key), !!a.fullPage)) };
            case 'extractText': {
                const text = a.selector
                    ? await page.locator(a.selector).first().evaluate(readTextOrValue, undefined, { timeout }) // 입력 칸은 현재 값
                    : await page.evaluate(() => document.body.innerText);
                return { i, type: a.type, ok: true, text: String(text).slice(0, TEXT_MAX) };
            }
            case 'extractHtml': {
                const html = a.selector
                    ? await page.locator(a.selector).first().innerHTML({ timeout })
                    : await page.content();
                return { i, type: a.type, ok: true, html: String(html).slice(0, TEXT_MAX) };
            }
            default:
                return { i, type: a?.type, ok: false, error: '알 수 없는 action' };
        }
    };

    return async (a, i, step) => {
        denied.length = 0;
        const progress = { committed: false };
        let watch = null;
        let r;
        try {
            const page = await opts.page();
            watch = opts.watchCrash ? opts.watchCrash(page) : null;
            const work = runAction(page, a, i, step ?? i, progress);
            work.catch(() => { /* crash 와 겨뤄 진 쪽 — 결과는 아래에서 정한다 */ });
            r = await (watch ? Promise.race([work, watch.crashed]) : work);
            r.status = r.ok ? 'done' : 'failed';
        } catch (e) {
            const crashed = !!watch?.isCrashed();
            const unknown = progress.committed || (crashed && WRITE_ACTIONS.has(a?.type));
            r = { i, type: a?.type, ok: false, status: unknown ? 'unknown' : 'failed', error: withDenied(errorText(e), denied, viaProxy) };
            if (crashed) r.pageCrashed = true;
        } finally {
            watch?.dispose();
        }
        const dialogs = dialogPolicy.drain();
        if (dialogs.length) r.dialogs = dialogs;
        const downloads = opts.drainDownloads ? opts.drainDownloads() : [];
        if (downloads.length) r.downloads = downloads;
        return r;
    };
}

const RANK = { done: 0, failed: 1, unknown: 2 };
const labelOf = (r) => r.step ?? String(r.i);

/** if·repeat 결과의 status — 조건 평가 오류는 failed, 그 밖에는 실행된 안쪽 결과 중 가장 나쁜 것(없으면 done). */
function assignControlStatus(results) {
    for (let k = results.length - 1; k >= 0; k--) {
        const r = results[k];
        if (r.status || (r.type !== 'if' && r.type !== 'repeat')) continue;
        if (r.error) { r.status = 'failed'; continue; }
        const prefix = `${labelOf(r)}.`;
        let worst = 'done';
        for (const x of results) {
            if (x.step && x.step.startsWith(prefix) && x.status in RANK && RANK[x.status] > RANK[worst]) worst = x.status;
        }
        r.status = worst;
    }
    // 실행 수 상한에 걸려 실행하지 않은 액션
    for (const r of results) if (!r.status) r.status = 'not_run';
}

/**
 * 호출 하나의 액션 목록을 실행한다. runSimple 은 createActionRunner 의 결과. shouldStop() 이 이유(문자열)를 돌려주면
 * 새 액션을 시작하지 않는다. 실행 흐름 자체가 던져도 이미 실행한 결과는 남긴다.
 * 돌려줌: { results, notRun(단계 표기), interrupted(멈춘 이유 또는 null), error? }
 */
export async function runActions(actions, { runSimple, evalCond, shouldStop, maxSimple = MAX_ACTIONS }) {
    const executed = [];
    let reason = null;
    const simple = async (a, i, step) => {
        let r;
        try {
            r = await runSimple(a, i, step);
        } catch (e) {
            r = { i, type: a?.type, ok: false, status: WRITE_ACTIONS.has(a?.type) ? 'unknown' : 'failed', error: errorText(e) };
        }
        executed.push(r);
        return r;
    };
    let results;
    try {
        results = await runBrowserFlow(actions, {
            runSimple: simple,
            evalCond,
            shouldStop: () => {
                if (!reason && shouldStop) reason = shouldStop() || null;
                return !!reason;
            },
        }, maxSimple);
    } catch (e) {
        return { results: executed, notRun: [], interrupted: null, error: `실행 흐름 오류: ${errorText(e)}` };
    }
    assignControlStatus(results);
    const notRun = results.filter((r) => r.status === 'not_run').map(labelOf);
    // 반복 회차 사이에서 멈추면 남은 회차는 펼치지 않아 notRun 이 빌 수 있다 — 그래도 멈춘 것은 알린다(repeat 의 rounds·stoppedBy)
    return { results, notRun, interrupted: reason };
}
