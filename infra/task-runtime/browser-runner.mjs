/**
 * browser-runner — task 샌드박스 컨테이너 내부에서 playwright chromium 으로
 * 액션 시퀀스를 실행한다(Manus화 G2). 호스트가 아닌 컨테이너 내 격리 실행.
 *
 * 사용: node /opt/browser/browser-runner.mjs <actionsJsonPath(/workspace 상대 또는 절대)>
 * 입력 JSON: { actions: [...], allowlist?: ["example.com"], timeoutMs?: number, headless?: bool }
 * 출력(stdout): { ok, finalUrl, results: [...], error? }
 *
 * egress 제어: allowlist 가 있으면 context.route 로 비허용 호스트 요청을 abort
 *   (브라우저 레벨 도메인 화이트리스트 — 컨테이너 network=bridge 의 over-reach 를 좁힘).
 * 목적지 검사: egress 프록시(BROWSER_PROXY)가 없으면 컨테이너 안 루프백에 guard-proxy 를 띄워 chromium 의 모든
 *   연결(리다이렉트·하위 요청 포함)을 지나게 하고, 사설망·루프백·메타데이터로 풀리는 목적지를 막는다.
 *   BROWSER_GUARD_ALLOWED_HOSTS(호스트의 SSRF_ALLOWED_HOSTS)는 통과시키고, BROWSER_DEST_GUARD=off 로 끈다.
 * 확인창: 뜬 확인창을 그 액션의 결과(dialogs)에 싣는다. 기본은 confirm·prompt 취소, dialog{accept,promptText?}
 *   액션으로 이후의 것을 수락하게 바꾼다(dialog-policy.mjs).
 * 액션 실행·결과 판정(status)은 공유 브라우저 데몬과 같은 모듈(browser-actions.mjs)을 쓴다. 데몬으로 옮긴 뒤 지운다.
 */
import { chromium } from 'playwright';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createGuardProxy, parseAllowedHosts } from './guard-proxy.mjs';
import { createDialogPolicy } from './dialog-policy.mjs';
import { createLiveFrameWriter } from './live-frame.mjs';
import { condExpression, validateBrowserFlow } from './browser-flow.mjs';
import { DEFAULT_ACTION_TIMEOUT_MS, MAX_ACTIONS, createActionRunner, hostAllowedBy, runActions } from './browser-actions.mjs';

const WORKSPACE = '/workspace';
const DEFAULT_TIMEOUT = DEFAULT_ACTION_TIMEOUT_MS;

/**
 * 호출마다 새 브라우저라 goto 없이 페이지 액션을 실행하면 about:blank 에서 빈 결과가 "성공"으로 돌아간다 —
 * 모델이 goto 를 앞선 호출에 두고 추출만 따로 부르는 실수가 반복됐다(2026-06~08 실측 24건).
 */
const BLANK_PAGE_ERROR = '빈 페이지(about:blank)에서 실행됨 — browser 호출마다 새 페이지로 시작하므로(이전 호출의 페이지는 '
    + '남지 않음) 같은 actions 배열 앞에 goto 를 넣으세요';

function out(obj) { process.stdout.write(JSON.stringify(obj)); }

const argPath = process.argv[2];
if (!argPath) { out({ ok: false, error: 'actions JSON 경로 인자 필요' }); process.exit(1); }

let spec;
try {
    const abs = argPath.startsWith('/') ? argPath : resolve(WORKSPACE, argPath);
    spec = JSON.parse(readFileSync(abs, 'utf8'));
} catch (e) {
    out({ ok: false, error: `actions JSON 읽기 실패: ${e.message}` });
    process.exit(1);
}

const actions = Array.isArray(spec.actions) ? spec.actions.slice(0, MAX_ACTIONS) : [];
// 제어 흐름(if·repeat) 형태가 어긋나면 브라우저를 띄우지 않고 이유를 돌려준다.
const flowError = validateBrowserFlow(actions);
if (flowError) { out({ ok: false, error: flowError, results: [] }); process.exit(1); }
const timeout = Number(spec.timeoutMs) > 0 ? Number(spec.timeoutMs) : DEFAULT_TIMEOUT;
// 빈 배열은 "제한 없음"으로 본다 — 선택 인자를 [] 로 채운 호출이 허용 0개로 해석돼 모든 접속이 막혔고,
// 모델은 원인을 몰라 같은 호출을 반복했다(2026-09-15 라이브: 7회 반복 후 goal_incomplete).
const allowlist = Array.isArray(spec.allowlist) && spec.allowlist.length > 0 ? spec.allowlist.map(String) : null;
// 세션 지속(#2 Part A): spec.statePath 가 있으면 storageState(쿠키·localStorage)를 그 파일에서
// 복원하고 실행 후 다시 저장 → 호출 간 로그인 유지. 파일은 workspace 내(task 격리·정리와 동일 수명).
const statePath = typeof spec.statePath === 'string' && spec.statePath
    ? resolve(WORKSPACE, spec.statePath.replace(/[^A-Za-z0-9._-]/g, '_'))
    : null;
// 실시간 작업 화면: spec.live 가 있으면 실행 중 화면을 작업 폴더의 숨김 파일에 덮어쓴다(live-frame.mjs).
// 경로는 statePath 와 같은 방식으로 workspace 안으로 가둔다.
const live = spec.live && typeof spec.live === 'object' && typeof spec.live.framePath === 'string'
    && typeof spec.live.metaPath === 'string'
    ? {
        framePath: resolve(WORKSPACE, spec.live.framePath.replace(/[^A-Za-z0-9._-]/g, '_')),
        metaPath: resolve(WORKSPACE, spec.live.metaPath.replace(/[^A-Za-z0-9._-]/g, '_')),
        minIntervalMs: Number(spec.live.minIntervalMs) > 0 ? Number(spec.live.minIntervalMs) : 0,
    }
    : null;

const hostAllowed = (url) => hostAllowedBy(allowlist, url);

let results = [];
let finalUrl = '';
let browser;
let guard;
let writer;
const denied = [];
const dialogPolicy = createDialogPolicy();
try {
    // egress 프록시(BROWSER_PROXY) 가 주입되면 chromium 의 모든 트래픽을 프록시 경유 — 프록시가
    // 네트워크 레벨 도메인 allowlist 를 강제(page.route 앱-레벨 위의 이중방어).
    let proxy = process.env.BROWSER_PROXY || spec.proxy ? { server: process.env.BROWSER_PROXY || spec.proxy } : null;
    if (!proxy && process.env.BROWSER_DEST_GUARD !== 'off') {
        guard = createGuardProxy({
            exempt: parseAllowedHosts(process.env.BROWSER_GUARD_ALLOWED_HOSTS),
            onDeny: (d) => denied.push(d),
        });
        await new Promise((ok, fail) => { guard.once('error', fail); guard.listen(0, '127.0.0.1', ok); });
        // chromium 은 루프백을 프록시 없이 직접 연결한다 — <-loopback> 으로 루프백도 프록시를 지나게 한다.
        proxy = { server: `http://127.0.0.1:${guard.address().port}`, bypass: '<-loopback>' };
    }
    browser = await chromium.launch({
        headless: spec.headless !== false,
        ...(proxy ? { proxy } : {}),
    });
    // 이전 세션 상태가 있으면 복원(로그인 유지). 손상 파일은 무시하고 새 세션으로.
    const restore = statePath && existsSync(statePath) ? { storageState: statePath } : {};
    const context = await browser.newContext(restore);
    context.setDefaultTimeout(timeout);
    if (allowlist) {
        await context.route('**', (route) => {
            if (hostAllowed(route.request().url())) route.continue();
            else route.abort();
        });
    }
    context.on('dialog', async (dialog) => {
        const decision = dialogPolicy.decide(dialog.type());
        dialogPolicy.record(dialog.type(), dialog.message(), decision);
        try {
            if (decision.accept) await dialog.accept(decision.promptText);
            else await dialog.dismiss();
        } catch { /* 이미 닫힌 확인창 */ }
    });
    const page = await context.newPage();
    if (live) {
        try {
            const cdp = await context.newCDPSession(page);
            writer = createLiveFrameWriter({
                cdp, ...live,
                getMeta: async () => ({ url: page.url(), title: await page.title().catch(() => '') }),
            });
            await writer.start();
        } catch { writer = null; /* 화면 전송 없이 진행 */ }
    }

    // 단순 액션 하나 — 결과 객체(status 포함)를 돌려준다. 이 액션 동안 뜬 확인창은 그 결과에 싣는다.
    // 기본 스크린샷 이름에는 step("2.then.0")을 쓴다 — 중첩 액션은 같은 i 를 공유한다.
    const runSimple = createActionRunner({
        page: () => page, allowlist, timeout, dialogPolicy, denied,
        viaProxy: !!process.env.BROWSER_PROXY, blankPageError: BLANK_PAGE_ERROR,
        saveScreenshot: async (p, name, fullPage) => {
            await p.screenshot({ path: resolve(WORKSPACE, name), fullPage });
            return { path: name };
        },
    });
    // if·repeat 를 포함해 실행한다 — 실패·조건 오류·실행 수 상한(MAX_ACTIONS)에서 멈춘다(browser-flow.mjs).
    const run = await runActions(actions, {
        runSimple, maxSimple: MAX_ACTIONS,
        evalCond: async (cond) => !!(await page.evaluate(condExpression(cond))),
    });
    results = run.results;
    finalUrl = page.url();
    // 세션 상태 저장(로그인 등) — 액션 일부 실패로 중단됐어도 이전까지의 상태는 보존.
    if (statePath) { try { await context.storageState({ path: statePath }); } catch { /* 저장 실패는 무시 */ } }
    out({
        ok: !run.error && results.every((r) => r.ok), finalUrl, results,
        ...(run.error ? { error: run.error } : {}), ...(statePath ? { sessionPersisted: true } : {}),
    });
} catch (e) {
    out({ ok: false, error: e.message, results });
} finally {
    await writer?.stop();
    if (browser) await browser.close().catch(() => {});
    if (guard) guard.close();
}
