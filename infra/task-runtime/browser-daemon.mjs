/**
 * browser-daemon — 작업마다 하나인 공유 샌드박스 브라우저. 컨테이너의 주 프로세스로 돌며 context·page 를 호출 사이에 유지한다.
 *
 * 사용: docker run -d … openmake-task-runtime node /opt/browser/browser-daemon.mjs (작업 폴더를 붙이지 않는다)
 * 통신: 컨테이너 루프백 HTTP 하나(POST /cmd, JSON). 서버는 `docker exec -i … curl` 의 stdin 으로 본문을 넣는다.
 *   명령 처리·세대 검사는 browser-daemon-core.mjs, 액션 실행은 browser-actions.mjs(러너와 같은 판정).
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
    DEFAULT_ACTION_TIMEOUT_MS, MAX_ACTIONS, createActionRunner, hostAllowedBy, isNavigableUrl, readScreen, runActions,
} from './browser-actions.mjs';
import { createDaemonCore } from './browser-daemon-core.mjs';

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
const DENIED_MAX = 50;
const DOWNLOADS_MAX = 20;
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

/** 지금 탭 — 닫혔거나 죽었으면 남은 마지막 탭, 없으면 새 탭 */
async function cur() {
    if (!context) throw new Error('브라우저가 열려 있지 않습니다');
    if (current && !current.isClosed() && !pageCrashState(current).crashed) return current;
    const rest = context.pages().filter((p) => !p.isClosed() && !pageCrashState(p).crashed);
    if (rest.length) current = rest[rest.length - 1];
    else {
        const page = await context.newPage();
        adoptPage(context, page);
        current = page;
    }
    return current;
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
        const run = await runActions(actions, {
            runSimple, shouldStop, maxSimple: MAX_ACTIONS,
            evalCond: async (c) => !!(await (await cur()).evaluate(condExpression(c))),
        });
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

async function input(op) {
    const page = await cur();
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
            if (!KEY_PATTERN.test(key)) throw new Error('키 이름이 올바르지 않습니다');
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

async function releaseHeld() {
    const pending = held;
    held = { mouse: false, keys: [] };
    const page = current;
    if (!page || page.isClosed()) return;
    if (pending.mouse) await page.mouse.up().catch(() => {});
    for (const key of [...pending.keys].reverse()) await page.keyboard.up(key).catch(() => {});
}

let shuttingDown = false;
async function shutdown(code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    await browser.close().catch(() => {});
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
            await old?.close().catch(() => {});
            return openContext(storageState);
        },
        executeCall,
        input,
        releaseHeld,
        async shot() {
            const page = await cur();
            const buf = await page.screenshot({ type: 'jpeg', quality: JPEG_QUALITY });
            return { image: buf.toString('base64'), url: page.url(), title: await page.title().catch(() => '') };
        },
        async observe() { return readScreen(await cur()); },
        async state() {
            if (!context) throw new Error('브라우저가 열려 있지 않습니다');
            return context.storageState();
        },
        async status() {
            return { browserAlive, tabs: context ? context.pages().filter((p) => !p.isClosed()).length : 0 };
        },
    },
});

const server = http.createServer((req, res) => {
    const send = (code, body) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
    };
    const h = req.headers;
    if (req.method !== 'POST' || req.url !== '/cmd') return send(404, { ok: false, error: 'not_found' });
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
        core.handle(cmd).then((out) => send(200, out), () => send(500, { ok: false, error: 'internal' }));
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
