/**
 * browser-daemon — 작업마다 하나인 공유 샌드박스 브라우저. 컨테이너의 주 프로세스로 돌며 context·page 를 호출 사이에 유지한다.
 *
 * 사용: docker run -d … openmake-task-runtime node /opt/browser/browser-daemon.mjs (작업 폴더를 붙이지 않는다)
 * 통신: 컨테이너 루프백 HTTP 하나(POST /cmd, JSON). 서버는 `docker exec -i … curl` 의 stdin 으로 본문을 넣는다.
 *   명령 처리·세대 검사는 browser-daemon-core.mjs, 액션 실행은 browser-actions.mjs(러너와 같은 판정).
 *   실시간 화면은 POST /stream — 연결을 열어 둔 채 화면을 줄 단위 JSON 으로 흘려보낸다(browser-frame-stream.mjs).
 * 페이지가 이 포트로 보내는 요청은 받지 않는다 — Host 가 루프백 주소가 아니거나 브라우저 머리글(Origin·Sec-Fetch-*)이 있으면 거절.
 * 목적지 검사: egress 프록시(BROWSER_PROXY)가 없으면 루프백에 guard-proxy 를 띄워 모든 연결(리다이렉트·하위 요청 포함)을
 *   지나게 하고, 띄우지 못하면 시작하지 않는다. BROWSER_DEST_GUARD=off 는 존중한다. 이동은 http·https·about:blank 만.
 * 상태 파일은 쓰지 않는다 — 로그인 상태는 `state` 로 서버가 받아 간다. 명령이 OMK_DAEMON_IDLE_EXIT_MS 동안 없으면 스스로 끝난다.
 */
import { chromium } from 'playwright';
import http from 'node:http';
import { createGuardProxy, parseAllowedHosts } from './guard-proxy.mjs';
import { createDialogPolicy } from './dialog-policy.mjs';
import { condExpression, validateBrowserFlow } from './browser-flow.mjs';
import {
    DEFAULT_ACTION_TIMEOUT_MS, HANG_MARGIN_MS, MAX_ACTIONS, createActionRunner, hostAllowedBy, isKnownKey, isNavigableUrl, readScreen, runActions,
} from './browser-actions.mjs';
import { BROWSER_DAEMON_PROTOCOL, createDaemonCore } from './browser-daemon-core.mjs';
import { FRAME_STREAM_VERSION, createFrameStream, createNdjsonWriter } from './browser-frame-stream.mjs';

const env = process.env;
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const PORT = num(env.OMK_DAEMON_PORT, 9334);
const IDLE_EXIT_MS = num(env.OMK_DAEMON_IDLE_EXIT_MS, 40 * 60_000);
const VIEWPORT = { width: num(env.OMK_VIEW_W, 1280), height: num(env.OMK_VIEW_H, 800) };
const JPEG_QUALITY = num(env.OMK_JPEG_QUALITY, 60);
/** 액션 하나의 상한 — 인계는 진행 중 액션이 끝나야 넘어가므로 호출이 더 길게 주어도 여기서 자른다 */
const ACTION_TIMEOUT_MAX_MS = num(env.OMK_ACTION_TIMEOUT_MS, DEFAULT_ACTION_TIMEOUT_MS);
const NAV_TIMEOUT_MS = 20000;
/** 한 호출의 스크린샷 총량(base64 글자) — 결과 한 번에 실려 가므로 크기를 묶는다 */
const SHOT_BUDGET_CHARS = num(env.OMK_SCREENSHOT_BUDGET_CHARS, 6 * 1024 * 1024);
const TAB_MAX = 5;
const BODY_MAX_BYTES = 8 * 1024 * 1024;
const TEXT_MAX = 2000;
const SCROLL_MAX = 5000;
const KEY_PATTERN = /^[A-Za-z0-9]+(\+[A-Za-z0-9]+){0,3}$/;
// 멈춘 페이지(while(true) 등)에서는 evaluate·키·마우스·storageState 가 끝나지 않는다(실측) — 명령마다 상한을 두고
// 넘으면 그 명령만 실패로 답한다. 차례대로 처리하는 명령이 막혀 pause·resume·reset·close 가 밀리지 않게.
/** 액션 상한 위에 더 기다리는 여유 — 넘기면 멈춘 페이지로 본다 */
const HANG_MARGIN = num(env.OMK_HANG_MARGIN_MS, HANG_MARGIN_MS);
/** 사용자 입력(클릭·키·스크롤) 하나의 상한. 글자 입력은 글자 수만큼 더 준다, 이동은 NAV_TIMEOUT_MS 를 따른다 */
const INPUT_TIMEOUT_MS = num(env.OMK_INPUT_TIMEOUT_MS, 5000);
const TYPE_PER_CHAR_MS = 10;
/** 화면·로그인 상태 읽기(observe·state·shot)의 상한 */
const READ_TIMEOUT_MS = num(env.OMK_READ_TIMEOUT_MS, 10000);
/** 탭·context·브라우저 닫기의 상한 */
const CLOSE_TIMEOUT_MS = 5000;
const DENIED_MAX = 50;
const DOWNLOADS_MAX = 20;
/** 실시간 화면 — 프레임 사이 최소 간격, 지금 탭이 바뀌었는지 보는 간격, 연결이 살아 있음을 알리는 간격, 동시 연결 상한 */
const STREAM_MIN_INTERVAL_MS = num(env.OMK_STREAM_MIN_INTERVAL_MS, 200);
const STREAM_RETARGET_MS = 500;
const STREAM_PING_MS = num(env.OMK_STREAM_PING_MS, 5000);
const STREAM_MAX = 4;
/** 실시간 화면에 싣는 제목을 다시 읽는 간격 — 제목 읽기도 페이지 안에서 돌아 프레임마다 묻지 않는다 */
const TITLE_REFRESH_MS = 1000;
const BLANK_PAGE_ERROR = '빈 페이지(about:blank)에서 실행됨 — 아직 연 페이지가 없습니다. 같은 actions 배열 앞에 goto 를 넣어 페이지를 여세요'
    + '(브라우저는 호출 사이에 유지되므로 한 번 연 페이지는 다음 호출에서도 그대로입니다)';

// 데몬이 죽으면 받아 둔 결과도 사라진다 — 예상 밖 오류로 프로세스를 내리지 않는다.
process.on('unhandledRejection', () => {});
// 오류 문구에는 주소·선택자가 섞일 수 있어 남기지 않는다.
process.on('uncaughtException', () => { process.stderr.write('browser-daemon: 예상 밖 오류(무시하고 계속)\n'); });

const denied = [];
let guard = null;
let proxy = env.BROWSER_PROXY ? { server: env.BROWSER_PROXY } : null;
if (!proxy && env.BROWSER_DEST_GUARD !== 'off') {
    try {
        guard = createGuardProxy({
            exempt: parseAllowedHosts(env.BROWSER_GUARD_ALLOWED_HOSTS),
            onDeny: (d) => { if (denied.length < DENIED_MAX) denied.push(d); },
        });
        await new Promise((ok, fail) => { guard.once('error', fail); guard.listen(0, '127.0.0.1', ok); });
        proxy = { server: `http://127.0.0.1:${guard.address().port}` };
    } catch (e) {
        process.stderr.write(`browser-daemon: 목적지 검사 프록시를 띄우지 못해 시작하지 않습니다 (${e.message})\n`);
        process.exit(1);
    }
}
// chromium 은 루프백을 프록시 없이 직접 연결한다 — 페이지가 이 데몬의 포트에 닿지 않게 루프백도 프록시를 지나게 한다.
if (proxy) proxy.bypass = '<-loopback>';
const browser = await chromium.launch({ headless: true, ...(proxy ? { proxy } : {}) });
let browserAlive = true;
browser.on('disconnected', () => { browserAlive = false; });

let context = null;
let current = null;
const defaultDialogs = createDialogPolicy();
let callDialogs = null;
let downloads = [];
const crashes = new WeakMap();
let held = { mouse: false, keys: [] };
/** 멈춰서 버린 탭 — 닫기가 늦어도 다시 현재 탭으로 고르지 않는다 */
const discarded = new WeakSet();

class TimeLimitError extends Error {
    constructor(what) {
        super(`${what}: 페이지가 응답하지 않습니다(시간 상한 초과)`);
        this.timedOut = true;
    }
}

/** work 가 ms 안에 끝나지 않으면 TimeLimitError — work 자체는 멈추지 않으므로 늦은 결과는 버려진다 */
async function withinLimit(work, ms, what) {
    let timer = null;
    const p = Promise.resolve().then(typeof work === 'function' ? work : () => work);
    p.catch(() => {});
    try {
        return await Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new TimeLimitError(what)), ms); })]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 멈춘 탭을 버린다 — 끝나지 않은 입력·조작이 나중에 그 탭에 닿지 않게 닫고, 새 빈 탭을 현재 탭으로 둔다
 * (다른 탭으로 넘어가 엉뚱한 화면에 이어 쓰지 않게). 눌린 키 기록도 그 탭과 함께 버린다.
 */
async function discardPage(page) {
    if (!page) return;
    discarded.add(page);
    held = { mouse: false, keys: [] };
    if (current === page) current = null;
    await withinLimit(() => page.close(), CLOSE_TIMEOUT_MS, '탭 닫기').catch(() => {});
    if (context && !current) {
        const ctx = context;
        const fresh = await withinLimit(() => ctx.newPage(), CLOSE_TIMEOUT_MS, '새 탭').catch(() => null);
        if (fresh) adoptPage(ctx, fresh);
    }
}

function pageCrashState(page) {
    let s = crashes.get(page);
    if (!s) { s = { crashed: false, listeners: new Set() }; crashes.set(page, s); }
    return s;
}

function watchCrash(page) {
    const s = pageCrashState(page);
    let fire;
    const crashed = new Promise((_, reject) => { fire = () => reject(new Error('탭이 비정상 종료됐습니다(crash)')); });
    crashed.catch(() => {});
    if (s.crashed) fire(); else s.listeners.add(fire);
    return { crashed, isCrashed: () => s.crashed, dispose: () => s.listeners.delete(fire) };
}

const adopted = new WeakSet();
function adoptPage(ctx, page) {
    if (ctx !== context || adopted.has(page)) return;
    adopted.add(page);
    page.on('crash', () => {
        const s = pageCrashState(page);
        s.crashed = true;
        for (const fire of s.listeners) fire();
        // 죽은 탭의 남은 조작이 상한까지 붙잡지 않게 닫는다
        void page.close().catch(() => {});
    });
    page.on('download', (d) => {
        if (downloads.length < DOWNLOADS_MAX) downloads.push({ blocked: true, filename: String(d.suggestedFilename()).slice(0, 200) });
    });
    page.on('close', () => { if (current === page) current = null; });
    // 새 창은 현재 탭이 되고, 넘치면 오래된 탭부터 닫는다
    current = page;
    const open = ctx.pages().filter((p) => !p.isClosed());
    for (const old of open.slice(0, Math.max(0, open.length - TAB_MAX))) void old.close().catch(() => {});
}

async function handleDialog(dialog) {
    const policy = callDialogs ?? defaultDialogs;
    const decision = policy.decide(dialog.type());
    if (callDialogs) callDialogs.record(dialog.type(), dialog.message(), decision);
    try {
        if (decision.accept) await dialog.accept(decision.promptText);
        else await dialog.dismiss();
    } catch { /* 이미 닫힌 확인창 */ }
}

async function openContext(storageState) {
    const base = { viewport: VIEWPORT, acceptDownloads: false };
    let ctx = null;
    let stateRestored = false;
    if (storageState && typeof storageState === 'object') {
        // 깨진 상태는 버리고 새 세션으로 연다
        try { ctx = await browser.newContext({ ...base, storageState }); stateRestored = true; } catch { ctx = null; }
    }
    if (!ctx) ctx = await browser.newContext(base);
    ctx.setDefaultTimeout(ACTION_TIMEOUT_MAX_MS);
    ctx.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
    ctx.on('dialog', handleDialog);
    context = ctx;
    current = null;
    ctx.on('page', (p) => adoptPage(ctx, p));
    adoptPage(ctx, await ctx.newPage());
    return { stateRestored };
}

const usablePage = (p) => !p.isClosed() && !pageCrashState(p).crashed && !discarded.has(p);

/** 지금 탭 — 닫혔거나 죽었으면 남은 마지막 탭, 없으면 새 탭 */
async function cur() {
    if (!context) throw new Error('브라우저가 열려 있지 않습니다');
    if (current && usablePage(current)) return current;
    const rest = context.pages().filter(usablePage);
    if (rest.length) current = rest[rest.length - 1];
    else {
        const page = await context.newPage();
        adoptPage(context, page);
        current = page;
    }
    return current;
}

/** 실시간 화면이 볼 탭 — cur() 와 같은 탭을 고르되 새로 만들지 않는다(보기만 하는 쪽이 탭을 늘리지 않게) */
function peekPage() {
    if (!context) return null;
    if (current && usablePage(current)) return current;
    const rest = context.pages().filter(usablePage);
    return rest.length ? rest[rest.length - 1] : null;
}

const titles = new WeakMap();
/**
 * 주소는 그 자리에서, 제목은 TITLE_REFRESH_MS 마다 뒤에서 읽어 둔 것을 준다(멈춘 페이지에서도 프레임을 막지 않게).
 * 읽어 둔 제목은 읽은 주소의 것만 쓴다 — 이동한 직후엔 빈 제목을 주고 바로 다시 읽는다(뒤로 가 about:blank 가 된 화면에 앞 페이지의
 * 제목이 남았다). 다시 읽은 제목이 달라졌으면 한 장 다시 보낸다 — 화면이 그대로면 screencast 가 프레임을 더 주지 않는다.
 */
function pageMeta(page) {
    const url = page.url();
    const seen = titles.get(page);
    const known = seen?.url === url;
    if (!known || Date.now() - seen.at >= TITLE_REFRESH_MS) {
        const shown = known ? seen.title : '';
        titles.set(page, { title: shown, url, at: Date.now() });
        withinLimit(() => page.title(), CLOSE_TIMEOUT_MS, '제목').then((title) => {
            if (page.url() !== url) return;
            const text = String(title ?? '');
            titles.set(page, { title: text, url, at: Date.now() });
            if (text !== shown) frames.refresh();
        }, () => {});
        return { url, title: shown };
    }
    return { url, title: seen.title };
}

async function gotoChecked(page, url) {
    if (!isNavigableUrl(url)) throw new Error('http(s) 주소만 열 수 있습니다');
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    if (res?.headers()['x-guard-proxy'] === 'denied') throw new Error('이동하지 못했습니다(목적지 차단)');
}

async function executeCall(call, { shouldStop }) {
    const actions = Array.isArray(call.actions) ? call.actions.slice(0, MAX_ACTIONS) : [];
    const flowError = validateBrowserFlow(actions);
    if (flowError) return { ok: false, finalUrl: '', error: flowError, results: [] };
    const ctx = context;
    if (!ctx) return { ok: false, finalUrl: '', error: '브라우저가 열려 있지 않습니다', results: [] };
    const allowlist = Array.isArray(call.allowlist) && call.allowlist.length > 0 ? call.allowlist.map(String) : null;
    const timeout = Math.min(num(call.timeoutMs, ACTION_TIMEOUT_MAX_MS), ACTION_TIMEOUT_MAX_MS);
    const dialogPolicy = createDialogPolicy();
    let route = null;
    let shotChars = 0;
    callDialogs = dialogPolicy;
    downloads = [];
    try {
        // 호출마다 걷는 것: allowlist route, 확인창 정책·기록, 기본 시간 제한(finally)
        ctx.setDefaultTimeout(timeout);
        if (allowlist) {
            route = (r) => (hostAllowedBy(allowlist, r.request().url()) ? r.continue() : r.abort()).catch(() => {});
            await ctx.route('**', route);
        }
        const runSimple = createActionRunner({
            page: cur, allowlist, timeout, dialogPolicy, denied, viaProxy: !!env.BROWSER_PROXY, blankPageError: BLANK_PAGE_ERROR,
            watchCrash,
            hangGuard: { marginMs: HANG_MARGIN, onHang: discardPage },
            drainDownloads: () => { const out = downloads; downloads = []; return out; },
            saveScreenshot: async (page, name, fullPage) => {
                const buf = await page.screenshot({ type: /\.jpe?g$/i.test(name) ? 'jpeg' : 'png', fullPage });
                const image = buf.toString('base64');
                if (shotChars + image.length > SHOT_BUDGET_CHARS) {
                    throw new Error('한 호출의 스크린샷 크기 상한을 넘었습니다 — fullPage 를 끄거나 호출을 나누세요');
                }
                shotChars += image.length;
                return { path: name, image };
            },
        });
        // 조건 평가도 페이지 안에서 돌아 멈춘 페이지에서는 끝나지 않는다 — 넘기면 그 탭을 버리고 조건 오류(failed)로 둔다
        const evalCond = async (c) => {
            const page = await cur();
            try {
                return !!(await withinLimit(() => page.evaluate(condExpression(c)), timeout + HANG_MARGIN, '조건 평가'));
            } catch (e) {
                if (e?.timedOut) await discardPage(page);
                throw e;
            }
        };
        const run = await runActions(actions, { runSimple, shouldStop, maxSimple: MAX_ACTIONS, evalCond });
        const finalUrl = current && !current.isClosed() ? current.url() : '';
        return {
            ok: !run.error && !run.interrupted && run.results.every((r) => r.ok),
            finalUrl,
            results: run.results,
            ...(run.interrupted ? { interrupted: run.interrupted, notRun: run.notRun } : {}),
            ...(run.error ? { error: run.error } : {}),
        };
    } finally {
        callDialogs = null;
        downloads = [];
        if (route) await ctx.unroute('**', route).catch(() => {});
        try { ctx.setDefaultTimeout(ACTION_TIMEOUT_MAX_MS); } catch { /* 닫힌 context */ }
    }
}

/** 사용자 입력 하나의 상한(ms) */
function inputLimitMs(op) {
    if (op?.op === 'goto' || op?.op === 'back') return NAV_TIMEOUT_MS + HANG_MARGIN;
    return INPUT_TIMEOUT_MS + (op?.op === 'type' ? String(op.text ?? '').length * TYPE_PER_CHAR_MS : 0);
}

/**
 * 상한을 넘긴 입력은 그 탭을 버린 뒤에 실패로 답한다 — 남은 입력이 페이지에 닿은 채로 에이전트가 이어받지 않게.
 * 서버가 남은 응답 시간(budgetMs)을 주면 그 안에서 끝낸다 — 서버가 실패로 답한 뒤에 이동·입력이 끝나지 않게
 */
async function input(op, { budgetMs } = {}) {
    const page = await cur();
    const limit = budgetMs > 0 ? Math.min(inputLimitMs(op), budgetMs) : inputLimitMs(op);
    try {
        return await withinLimit(() => applyInput(page, op), limit, '입력');
    } catch (e) {
        if (e?.timedOut) await discardPage(page);
        throw e;
    }
}

async function applyInput(page, op) {
    switch (op?.op) {
        case 'click': {
            const x = Number(op.x);
            const y = Number(op.y);
            if (!(x >= 0 && x <= VIEWPORT.width && y >= 0 && y <= VIEWPORT.height)) throw new Error('화면 밖 좌표입니다');
            await page.mouse.move(x, y);
            held.mouse = true;
            await page.mouse.down();
            await page.mouse.up();
            held.mouse = false;
            return {};
        }
        case 'type': {
            const text = String(op.text ?? '');
            if (!text || text.length > TEXT_MAX) throw new Error('글자 수가 범위를 벗어났습니다');
            await page.keyboard.type(text);
            return {};
        }
        case 'key': {
            const key = String(op.key ?? '');
            // 조합키의 뒤 토큰에서 거절되면 앞 키가 눌린 채 남는다 — 누르기 전에 모든 토큰을 본다
            if (!KEY_PATTERN.test(key) || !isKnownKey(key)) throw new Error('키 이름이 올바르지 않습니다');
            held.keys = key.split('+');
            await page.keyboard.press(key);
            held.keys = [];
            return {};
        }
        case 'scroll':
            await page.mouse.wheel(0, Math.max(-SCROLL_MAX, Math.min(SCROLL_MAX, Number(op.dy) || 0)));
            return {};
        case 'goto':
            await gotoChecked(page, String(op.url ?? ''));
            return {};
        case 'back':
            await page.goBack({ waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
            return {};
        default:
            throw new Error('알 수 없는 입력');
    }
}

/** 눌린 키·마우스를 놓는다. 멈춘 탭이라 놓지 못하면 그 탭을 버린다(돌려주기는 막지 않는다) */
async function releaseHeld() {
    const pending = held;
    held = { mouse: false, keys: [] };
    const page = current;
    if (!page || page.isClosed() || (!pending.mouse && pending.keys.length === 0)) return { released: true };
    try {
        await withinLimit(async () => {
            if (pending.mouse) await page.mouse.up().catch(() => {});
            for (const key of [...pending.keys].reverse()) await page.keyboard.up(key).catch(() => {});
        }, INPUT_TIMEOUT_MS, '키 놓기');
        return { released: true };
    } catch {
        await discardPage(page);
        return { released: false };
    }
}

let shuttingDown = false;
async function shutdown(code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    await withinLimit(() => browser.close(), CLOSE_TIMEOUT_MS, '브라우저 닫기').catch(() => {});
    guard?.close();
    process.exit(code);
}

let idleTimer = null;
function touch() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { void shutdown(0); }, IDLE_EXIT_MS);
}

const core = createDaemonCore({
    onActivity: touch,
    onClose: () => shutdown(0),
    adapter: {
        async init({ storageState, url }) {
            const { stateRestored } = await openContext(storageState);
            let opened = false;
            if (typeof url === 'string' && url) {
                // 다시 열 주소로 못 가도 세션은 연다(about:blank 에서 시작)
                opened = await gotoChecked(await cur(), url).then(() => true, () => false);
            }
            return { stateRestored, opened };
        },
        async reset({ storageState }) {
            const old = context;
            context = null;
            current = null;
            held = { mouse: false, keys: [] };
            // 멈춘 탭이 있어도 닫기는 상한 안에서 끝난다(못 닫아도 새 context 로 연다)
            if (old) await withinLimit(() => old.close(), CLOSE_TIMEOUT_MS, '이전 브라우저 닫기').catch(() => {});
            return openContext(storageState);
        },
        executeCall,
        input,
        releaseHeld,
        async shot() {
            const page = await cur();
            return withinLimit(async () => {
                const buf = await page.screenshot({ type: 'jpeg', quality: JPEG_QUALITY, timeout: READ_TIMEOUT_MS });
                const title = await withinLimit(() => page.title(), CLOSE_TIMEOUT_MS, '제목').catch(() => '');
                return { image: buf.toString('base64'), url: page.url(), title };
            }, READ_TIMEOUT_MS + CLOSE_TIMEOUT_MS, '화면');
        },
        async observe() {
            const page = await cur();
            return withinLimit(() => readScreen(page), READ_TIMEOUT_MS, '화면 읽기');
        },
        async state() {
            const ctx = context;
            if (!ctx) throw new Error('브라우저가 열려 있지 않습니다');
            return withinLimit(() => ctx.storageState(), READ_TIMEOUT_MS, '로그인 상태');
        },
        async status() {
            return { browserAlive, tabs: context ? context.pages().filter((p) => !p.isClosed()).length : 0 };
        },
    },
});

/** 화면 꼬리표(세대·사용자 제어) — 명령 앞뒤로 비교해 바뀌었으면 화면을 한 장 다시 보낸다 */
function frameTagKey() {
    const s = core.snapshot();
    return `${s.epoch}:${s.paused}`;
}

const frames = createFrameStream({
    currentPage: peekPage,
    openCdp: (page) => page.context().newCDPSession(page),
    capture: async (page) => {
        const buf = await withinLimit(() => page.screenshot({ type: 'jpeg', quality: JPEG_QUALITY, timeout: READ_TIMEOUT_MS }), READ_TIMEOUT_MS, '화면');
        return buf.toString('base64');
    },
    meta: pageMeta,
    tag: () => { const s = core.snapshot(); return { epoch: s.epoch, paused: s.paused }; },
    // 뷰포트 크기 그대로 — 화면의 클릭 좌표를 이미지 크기로 바꾸기 때문이다
    screencast: { format: 'jpeg', quality: JPEG_QUALITY, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height },
    minIntervalMs: STREAM_MIN_INTERVAL_MS,
    retargetMs: STREAM_RETARGET_MS,
});

let streams = 0;
/** 실시간 화면 연결 — 첫 줄은 hello, 이어 frame·ping 을 줄 단위 JSON 으로 쓴다. 명령이 아니므로 유휴 시각을 늘리지 않는다 */
function openStream(req, res, cmd, send) {
    if (cmd?.protocol !== BROWSER_DAEMON_PROTOCOL) return send(409, { ok: false, error: 'protocol' });
    if (streams >= STREAM_MAX) return send(429, { ok: false, error: 'too_many_streams' });
    streams += 1;
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    const out = createNdjsonWriter(res);
    out.write({ type: 'hello', version: FRAME_STREAM_VERSION });
    const unsubscribe = frames.subscribe((frame) => out.write(frame));
    const ping = setInterval(() => out.write({ type: 'ping' }), STREAM_PING_MS);
    let ended = false;
    res.on('close', () => {
        if (ended) return;
        ended = true;
        streams -= 1;
        clearInterval(ping);
        unsubscribe();
        out.close();
    });
    return undefined;
}

const ROUTES = new Set(['/cmd', '/stream']);

const server = http.createServer((req, res) => {
    const send = (code, body) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
    };
    const h = req.headers;
    if (req.method !== 'POST' || !ROUTES.has(req.url)) return send(404, { ok: false, error: 'not_found' });
    // 페이지(브라우저)가 보낸 요청은 받지 않는다 — curl 은 이 머리글들을 싣지 않고 Host 는 루프백 주소다(DNS 재바인딩 차단)
    if (h.host !== `127.0.0.1:${PORT}` || h.origin !== undefined || h.referer !== undefined
        || h['sec-fetch-site'] !== undefined || h['sec-fetch-mode'] !== undefined) {
        return send(403, { ok: false, error: 'forbidden' });
    }
    if (!String(h['content-type'] ?? '').startsWith('application/json')) return send(415, { ok: false, error: 'content_type' });
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
        size += chunk.length;
        if (size > BODY_MAX_BYTES) { send(413, { ok: false, error: 'too_large' }); req.destroy(); return; }
        chunks.push(chunk);
    });
    req.on('end', () => {
        if (size > BODY_MAX_BYTES) return;
        let cmd;
        // 조각을 모아 한 번에 디코드한다 — 경계에 걸린 한글이 깨지지 않게
        try { cmd = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return send(400, { ok: false, error: 'bad_json' }); }
        if (req.url === '/stream') return openStream(req, res, cmd, send);
        const tagBefore = frameTagKey();
        core.handle(cmd).then((out) => {
            send(200, out);
            // 넘겨받기·돌려주기로 꼬리표가 바뀌었다 — 화면이 그대로면 screencast 가 프레임을 주지 않으니 한 장 다시 보낸다
            if (frameTagKey() !== tagBefore) frames.refresh();
        }, () => send(500, { ok: false, error: 'internal' }));
    });
});
server.on('error', (e) => {
    process.stderr.write(`browser-daemon: 포트를 열지 못했습니다 (${e.message})\n`);
    void shutdown(1);
});
server.listen(PORT, '127.0.0.1', () => {
    touch();
    process.stderr.write('browser-daemon: 준비됨\n');
});
process.on('SIGTERM', () => { void shutdown(0); });
process.on('SIGINT', () => { void shutdown(0); });
