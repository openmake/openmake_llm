/**
 * LocalBrowser — 사용자 PC 의 전용 프로필 Chrome 에서 브라우저 액션을 실행한다 (Companion P2, 2026-10-04).
 *
 * 서버 샌드박스의 공유 브라우저(infra/task-runtime/browser-actions.mjs)와 **같은 액션 형식·같은 결과 형식**을 쓴다 —
 * 서버의 `browser` 도구가 실행 위치만 바꿔 그대로 쓸 수 있어야 한다. 다른 점:
 *   - 호출이 끝나도 창과 로그인 상태가 남는다(작업마다 창 하나). 서버 러너는 호출마다 새 브라우저다.
 *   - 실행 직전에 **실제 탭의 주소**로 사이트 정책을 다시 판정한다(@openmake/config checkBrowserAction).
 *     서버가 본 주소와 다를 수 있다 — 리다이렉트, 페이지가 연 새 창, 사용자의 직접 조작.
 *   - 사용자가 넘겨받은 동안(setUserControl)에는 아무것도 실행하지 않는다(실행 중인 모든 작업이 멈춘다).
 *   - 같은 작업의 요청은 순서대로, 다른 작업은 BROWSER_MAX_CONCURRENT 까지 동시에 실행한다(2026-11-04). 작업마다 뒤쪽 창 하나.
 *     다운로드 폴더가 다른 작업도 함께 돈다 — Chrome 쪽 다운로드 설정은 브라우저 전역이지만 받는 곳은 늘 같은 대기 폴더이고, 어느 폴더로
 *     옮길지는 다운로드를 시작한 탭의 작업으로 정한다(2026-11-15 D-8). 탭 상한은 만드는 중인 탭도 센다(D-10).
 *   - 다운로드는 Chrome 이 연결 폴더 밖 대기 폴더(`<프로필>-downloads`)에 `<guid>` 이름으로만 받고, 완료 뒤 호출부의 저장 함수
 *     (`write` 와 같은 가드)가 이름을 판정해 옮긴다(downloads.ts·download-place.ts, 2026-11-14). 결과에 downloads 로 싣는다.
 *     다운로드는 그것을 시작한 탭(또는 그 탭이 연 창 — `Target.targetCreated` 의 openerId 로 만들어질 때 적는다)의 작업에 귀속하고
 *     그 작업이 준 저장 함수로 옮긴다. 귀속하지 못하면 저장하지 않는다(2026-11-15 D-1~D-3).
 *     CDP 설정이 없는 상태(연결이 닫힌 뒤 등)에도 연결 폴더에 직접 쓰지 않게 기동 때 프로필 기본 다운로드 폴더도 대기 폴더로 맞추고,
 *     설정이 실패하면 그 호출을 실행하지 않는다(B-8).
 *   - 쿠키·저장된 비밀번호·프로필 파일을 돌려주는 동작은 없다.
 *
 * 보안 불변식(변경 금지): http(s)·about:blank 밖으로 이동하지 않는다 · 사이트 정책 판정을 건너뛰는 경로가 없다 ·
 * 스크린샷은 호출부가 준 폴더 안에만, 다운로드는 그것을 시작한 탭(또는 그 탭이 연 창)의 작업이 준 저장 함수로만 쓴다(없으면 받지 않는다, 설정 실패면 실행하지 않는다) · 업로드는 승인된 호스트·파일 목록과 같고 호출부의 파일 검사를 통과한 것의 사본만 넣는다(upload-staging.ts).
 */
import type { ChildProcess } from 'child_process';
import { browserHostOf, checkBrowserAction, parseBrowserSitePolicy, validateBrowserFlow, type BrowserSitePolicy } from '@openmake/config';
import {
    BROWSER_ACTION_TIMEOUT_MS, BROWSER_CLICK_SETTLE_MS, BROWSER_EXIT_WAIT_MS, BROWSER_DIALOG_MESSAGE_MAX, BROWSER_DIALOG_RECORD_MAX,
    BROWSER_EXTRACT_MAX_CHARS, BROWSER_EXTRACT_READY_MS, BROWSER_INTERACTIVE_ROLES, BROWSER_MAX_ACTIONS, BROWSER_MAX_TABS, BROWSER_POLL_MS,
    BROWSER_SNAPSHOT_MAX_ELEMENTS, BROWSER_SNAPSHOT_NAME_MAX, BROWSER_WAIT_MAX_MS, BROWSER_FILL_ECHO_MAX_CHARS,
    BROWSER_DOWNLOAD_STAGING_SUFFIX, BROWSER_POPUP_TRACK_MAX, BROWSER_UPLOAD_STAGING_SUFFIX,
} from '../constants';
import { condExpression, runBrowserFlow } from './browser-flow';
import type { CdpClient } from './cdp';
import { killAndWaitSync, launchChrome } from './chrome';
import { endLeftoverChrome } from './leftover-chrome';
import { DownloadTracker, downloadTaskOf, popupTaskOf } from './downloads';
import { BrowserScheduler } from './local-browser-scheduler';
import { browserPolicyBlockOf, uploadRejectedPolicyBlock, userControlPolicyBlock } from './policy-block';
import { UploadStaging } from './upload-staging';
import type { BrowserPolicyBlock } from '../types';
import {
    type Action, type BrowserActionResult, type BrowserRunOptions, type BrowserRunResult, type BrowserSpec, type Tab,
    BLANK_PAGE_ERROR, BROWSER_USER_CONTROL_ERROR, DEFAULT_TAB, FIELD_IS_FORM_JS, FIELD_VALUE_JS, PAGE_ACTIONS, clickPointJs, fillPrepareJs, keyEventOf,
    STOPPED_ERROR, UPLOAD_HOST_CHANGED_ERROR, UPLOAD_UNSUPPORTED_ERROR, parseApprovedUploads, screenshotName, sleep, str,
} from './local-browser-defs';

// 요청·결과 형식과 상수는 local-browser-defs.ts 로 분리 — 기존 import 경로 호환을 위해 re-export.
export type { BrowserSpec, BrowserRunOptions, BrowserActionResult, BrowserRunResult } from './local-browser-defs';
export { BROWSER_USER_CONTROL_ERROR, screenshotName };

/** 정리한 인스턴스로 온 요청(호스트가 끝나는 중) — Chrome 을 띄우지 않는다(Rust 코어와 같은 글자, PR-1.7 리뷰 r1 M-1). */
export const BROWSER_DISPOSED_ERROR = '브라우저를 정리했습니다 — 호스트가 끝나는 중입니다';
/** 정리가 진행 중인 연결 시도의 끝을 기다리는 한도 — 시도는 정리 신호로 곧 끊기므로 넉넉한 상한일 뿐이다. */
const DISPOSE_CONNECT_WAIT_MS = 1000;

export class LocalBrowser {
    private static readonly instances = new Map<string, LocalBrowser>();

    /** 프로필 디렉토리마다 하나 — 여러 연결 폴더(루트)가 같은 브라우저를 공유한다. */
    static forProfile(profileDir: string): LocalBrowser {
        let b = LocalBrowser.instances.get(profileDir);
        if (!b) { b = new LocalBrowser(profileDir); LocalBrowser.instances.set(profileDir, b); }
        return b;
    }

    private static readonly lingering = new Map<string, number>();

    /** 호스트 종료 훅에서 강제로 꺼도 끝난 것을 확인하지 못한 그 프로필의 Chrome pid — 호스트의 나중 'exit' 훅이 본다. */
    static lingeringPid(profileDir: string): number | undefined {
        return LocalBrowser.lingering.get(profileDir);
    }

    private cdp: CdpClient | null = null;
    private proc: ChildProcess | null = null;
    private readonly tabs = new Map<string, Tab>();
    /** 상한 검사를 지나 만드는 중인 탭 수 — 동시에 온 새 작업들이 같은 빈자리를 보고 상한을 넘지 않게 검사에 더한다 */
    private creatingTabs = 0;
    /** 새 창 targetId → 연 탭의 작업 키(다운로드 귀속, 넣은 순서 — 상한을 넘으면 가장 오래된 것을 버린다) */
    private readonly popups = new Map<string, string>();
    private userControl = false;
    /** 작업별 실행 줄·동시 실행 자리·중지 요청(local-browser-scheduler.ts) */
    private readonly scheduler = new BrowserScheduler();
    /** 진행 중인 연결 — 동시에 들어온 첫 요청들이 Chrome 을 둘 띄우지 않게 공유한다 */
    private connecting: Promise<CdpClient> | null = null;
    /** 정리됨 — 진행 중인 기동을 끊고 이후 연결은 거부한다(PR-1.7 리뷰 r1 M-1) */
    private disposed = false;
    private readonly disposing = new AbortController();
    /** 다운로드 추적 — 대기 폴더·guid 별 저장 함수·귀속(downloads.ts) */
    private readonly downloads: DownloadTracker;
    /** 업로드할 파일의 사본 — 작업의 탭이 닫히면 지운다(upload-staging.ts) */
    private readonly uploads: UploadStaging;

    private constructor(private readonly profileDir: string) {
        this.uploads = new UploadStaging(`${profileDir}${BROWSER_UPLOAD_STAGING_SUFFIX}`);
        this.downloads = new DownloadTracker(`${profileDir}${BROWSER_DOWNLOAD_STAGING_SUFFIX}`,
            (sid, frameId) => downloadTaskOf([...this.tabs.entries()], [...this.popups.entries()], sid, frameId));
    }

    /** 사용자가 브라우저를 넘겨받았는가 — 넘겨받은 동안에는 에이전트 요청을 실행하지 않는다. */
    get isUserControl(): boolean { return this.userControl; }

    /** 제어권 전환. 넘겨받을 때는 실행 중인 요청도 멈춘다. */
    setUserControl(on: boolean): void {
        this.userControl = on;
        if (on) this.scheduler.requestStop();
    }

    /** 실행 중인 요청을 멈춘다(다음 액션부터 실행하지 않는다). taskId 를 주면 그 작업만, 없으면 모두. */
    requestStop(taskId?: string): void { this.scheduler.requestStop(taskId); }

    /** 요청 1건 실행 — 같은 작업은 순서대로(같은 탭에 두 실행 주체가 명령을 보내지 않는다), 다른 작업은 동시 실행 상한까지 함께. */
    run(spec: BrowserSpec, opts: BrowserRunOptions): Promise<BrowserRunResult> {
        return this.scheduler.run(opts.taskId || DEFAULT_TAB, () => this.runNow(spec, opts));
    }

    /** 작업이 끝났다 — 그 작업의 탭을 닫는다. */
    async closeTask(taskId: string | undefined): Promise<void> {
        const key = taskId || DEFAULT_TAB;
        this.scheduler.forgetTask(key);
        this.downloads.forget(key);
        for (const [id, k] of this.popups) if (k === key) this.popups.delete(id);
        const tab = this.tabs.get(key);
        this.tabs.delete(key);
        if (tab) await this.cdp?.send('Target.closeTarget', { targetId: tab.targetId }).catch(() => undefined);
        await this.uploads.forget(key);
    }

    /**
     * 연결을 닫고, 이 인스턴스가 띄운 Chrome 을 끈다(로그인 정보는 프로필 디렉토리에 남는다).
     * 먼저 정리됨 표식을 세운다 — 진행 중인 기동은 끊겨 띄우던 자식이 꺼지고, 그 끝을 상한까지 기다린 뒤 띄운 Chrome 을 끈다.
     * 이후 이 인스턴스로 온 요청은 Chrome 을 띄우지 않는다.
     */
    async dispose(): Promise<void> {
        this.disposed = true;
        this.disposing.abort();
        if (this.connecting) {
            let timer: NodeJS.Timeout | undefined;
            await Promise.race([
                this.connecting.catch(() => undefined),
                new Promise<void>((r) => { timer = setTimeout(r, DISPOSE_CONNECT_WAIT_MS); }),
            ]);
            clearTimeout(timer);
        }
        this.tabs.clear();
        LocalBrowser.instances.delete(this.profileDir);
        await this.stopChrome();
        this.uploads.clear();
    }

    /** 연결을 닫고 이 인스턴스가 띄운 Chrome 을 끈다 — 끝날 때까지 기다린다(프로필에 쓰는 도중에 호출부가 디렉토리를 정리하면 엇갈린다). */
    private async stopChrome(): Promise<void> {
        this.cdp?.close();
        this.cdp = null;
        const proc = this.proc;
        this.proc = null;
        if (!proc || proc.exitCode !== null || proc.signalCode) return;
        await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, BROWSER_EXIT_WAIT_MS);
            proc.once('exit', () => { clearTimeout(timer); resolve(); });
            try { proc.kill(); } catch { clearTimeout(timer); resolve(); }
        });
    }

    // ── 연결·탭 ────────────────────────────────────────────────

    private connect(): Promise<CdpClient> {
        if (this.disposed) return Promise.reject(new Error(BROWSER_DISPOSED_ERROR));
        if (this.cdp?.isOpen) return Promise.resolve(this.cdp);
        this.connecting ??= this.openConnection().finally(() => { this.connecting = null; });
        return this.connecting;
    }

    private async openConnection(): Promise<CdpClient> {
        this.tabs.clear();
        this.popups.clear();
        await this.downloads.abandon(); // 옛 연결의 받는 중 다운로드 — 완료 이벤트가 더는 오지 않는다
        await this.stopChrome(); // 연결만 끊기고 남은 Chrome — 같은 프로필로 둘을 띄울 수 없고, 파이프라 다시 붙을 수도 없다
        await this.downloads.clear();
        this.uploads.clear();
        await endLeftoverChrome(this.profileDir); // 끝나며 설정을 다시 쓰므로 아래보다 먼저
        await this.downloads.setLaunchDefaults(this.profileDir); // 기본 다운로드 폴더도 대기 폴더로 — 쓰지 못하면 띄우지 않는다
        // 호스트 프로세스가 끝나면 띄운 Chrome 도 끄고 끝난 것을 확인한다 — 파이프가 닫히면 Chrome 이 스스로 끝나지만 언제 끝났는지는 모른다.
        // 프로세스가 생긴 직후부터 건다 — 첫 답을 기다리는 중에 끝나도(Ctrl+C) 그 Chrome 을 끄고 확인한다.
        // 호스트의 다른 종료 훅보다 먼저 돌고 Chrome 이 끝날 때까지 기다린다 — CLI 는 그 뒤에 브라우저 주인 잠금을 놓는다.
        // 강제로 꺼도 끝난 것을 확인하지 못하면 그 pid 를 남긴다 — 호스트가 프로필을 넘기지 않게(lingeringPid).
        const profileDir = this.profileDir;
        const onSpawn = (proc: ChildProcess): void => {
            const onHostExit = (): void => {
                if (!killAndWaitSync(proc, BROWSER_EXIT_WAIT_MS) && proc.pid !== undefined) LocalBrowser.lingering.set(profileDir, proc.pid);
                this.uploads.clear();
            };
            process.prependOnceListener('exit', onHostExit);
            proc.once('exit', () => process.removeListener('exit', onHostExit)); // 끝난 Chrome 의 훅은 쌓이지 않게
        };
        const { cdp, proc } = await launchChrome(this.profileDir, this.disposing.signal, onSpawn).catch((e: unknown) => {
            throw this.disposed ? new Error(BROWSER_DISPOSED_ERROR) : e;
        });
        // 정리가 기다림 상한을 넘겨 먼저 끝났으면 상태에 넣지 않고 끈다
        if (this.disposed) {
            cdp.close();
            try { proc.kill(); } catch { /* noop */ }
            throw new Error(BROWSER_DISPOSED_ERROR);
        }
        this.proc = proc;
        cdp.on('Page.javascriptDialogOpening', (params, sessionId) => { void this.onDialog(cdp, params, sessionId); });
        this.downloads.listen(cdp);
        cdp.on('Target.targetCreated', (params) => this.onTargetCreated(params));
        // 새 창이 만들어질 때 연 탭을 알려면 필요하다 — 실패하면 새 창의 다운로드를 귀속하지 못해 저장하지 않을 뿐이다
        await cdp.send('Target.setDiscoverTargets', { discover: true }).catch(() => undefined);
        if (this.disposed) { cdp.close(); throw new Error(BROWSER_DISPOSED_ERROR); }
        this.cdp = cdp;
        return cdp;
    }

    /** 페이지가 연 새 창 — 연 탭(또는 적어 둔 새 창)의 작업을 적는다. 곧바로 받고 닫히는 창은 나중에 조회할 수 없어 이때만 알 수 있다. */
    private onTargetCreated(params: Record<string, unknown>): void {
        const info = (params.targetInfo ?? {}) as Record<string, unknown>;
        const targetId = str(info.targetId);
        if (info.type !== 'page' || !targetId) return;
        const key = popupTaskOf([...this.tabs.entries()], [...this.popups.entries()], str(info.openerId));
        if (key === undefined) return;
        this.popups.delete(targetId);
        this.popups.set(targetId, key);
        for (const id of this.popups.keys()) {
            if (this.popups.size <= BROWSER_POPUP_TRACK_MAX) break;
            this.popups.delete(id);
        }
    }

    private async onDialog(cdp: CdpClient, params: Record<string, unknown>, sessionId?: string): Promise<void> {
        const tab = [...this.tabs.values()].find((t) => t.sessionId === sessionId);
        const type = str(params.type);
        // alert 은 확인뿐이고 beforeunload 를 취소하면 이동이 막히므로 둘은 항상 받는다. 나머지는 dialog 액션이 정한다.
        const accept = type === 'alert' || type === 'beforeunload' || !!tab?.acceptDialogs;
        if (tab && tab.dialogs.length < BROWSER_DIALOG_RECORD_MAX) {
            tab.dialogs.push({ type, message: str(params.message).slice(0, BROWSER_DIALOG_MESSAGE_MAX), handled: accept ? 'accepted' : 'dismissed' });
        }
        await cdp.send('Page.handleJavaScriptDialog', {
            accept, ...(accept && type === 'prompt' && tab?.promptText !== undefined ? { promptText: tab.promptText } : {}),
        }, sessionId).catch(() => undefined);
    }

    private async attach(cdp: CdpClient, targetId: string): Promise<string> {
        const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
        await cdp.send('Page.enable', {}, sessionId);
        await cdp.send('Runtime.enable', {}, sessionId);
        await cdp.send('DOM.enable', {}, sessionId);
        return sessionId;
    }

    private async tabFor(cdp: CdpClient, taskId: string | undefined): Promise<Tab> {
        const key = taskId || DEFAULT_TAB;
        const found = this.tabs.get(key);
        if (found) { found.lastUsed = Date.now(); return found; }
        // 탭 수 상한 — 실행 중이 아닌 작업 중 가장 오래 쓰지 않은 작업의 창을 닫는다. 모두 실행 중이면 하나가 끝날 때까지 기다린다.
        while (this.tabs.size + this.creatingTabs >= BROWSER_MAX_TABS) {
            const idle = [...this.tabs.entries()].filter(([k]) => !this.scheduler.isRunning(k)).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
            if (idle.length === 0) { await this.scheduler.nextRelease(); continue; }
            const [oldKey, old] = idle[0];
            this.tabs.delete(oldKey);
            await cdp.send('Target.closeTarget', { targetId: old.targetId }).catch(() => undefined);
            await this.uploads.forget(oldKey);
        }
        // 작업마다 뒤쪽 창 하나 — 숨은 탭의 화면 캡처·타이머 지연을 피하고 사용자 창의 초점을 빼앗지 않는다. 안 되면 탭으로.
        this.creatingTabs++; // 검사를 지난 그 자리에서 올린다(기다림 없이) — 성공·실패 모두 내린다
        try {
            const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true, background: true })
                .catch(() => cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
            const tab: Tab = { targetId, sessionId: await this.attach(cdp, targetId), acceptDialogs: false, dialogs: [], lastUsed: Date.now() };
            this.tabs.set(key, tab);
            return tab;
        } finally {
            this.creatingTabs--;
        }
    }

    /** 페이지가 새 창을 열었으면(target=_blank 등) 그 창으로 옮겨 간다 — 이후 액션과 사이트 판정이 실제로 보이는 페이지를 따른다. */
    private async followPopup(cdp: CdpClient, tab: Tab): Promise<void> {
        const { targetInfos } = await cdp.send('Target.getTargets') as { targetInfos: Array<{ targetId: string; type: string; openerId?: string }> };
        const popup = targetInfos.find((t) => t.type === 'page' && t.openerId === tab.targetId);
        if (!popup) return;
        const old = tab.targetId;
        tab.sessionId = await this.attach(cdp, popup.targetId);
        tab.targetId = popup.targetId;
        await cdp.send('Target.closeTarget', { targetId: old }).catch(() => undefined);
    }

    // ── 페이지 조작 도우미 ──────────────────────────────────────

    private async evaluate<T>(cdp: CdpClient, tab: Tab, expression: string): Promise<T> {
        const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, tab.sessionId) as {
            result?: { value?: T }; exceptionDetails?: { exception?: { description?: string }; text?: string };
        };
        if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? '페이지 스크립트 오류').split('\n')[0]);
        return r.result?.value as T;
    }

    private async currentUrl(cdp: CdpClient, tab: Tab): Promise<string> {
        return this.evaluate<string>(cdp, tab, 'location.href').catch(() => 'about:blank');
    }

    /** 조건이 참이 될 때까지 폴링 — 이동 중이라 평가가 실패하면 다시 시도한다. 시간 초과면 마지막 오류나 timeoutMessage 로 던진다. */
    private async poll<T>(fn: () => Promise<T | null>, timeoutMessage: string, timeoutMs = BROWSER_ACTION_TIMEOUT_MS): Promise<T> {
        const deadline = Date.now() + timeoutMs;
        let lastError: Error | null = null;
        for (;;) {
            try {
                const v = await fn();
                if (v !== null && v !== undefined) return v;
                lastError = null;
            } catch (e) {
                lastError = e instanceof Error ? e : new Error(String(e));
                // 셀렉터 문법 오류는 기다려도 풀리지 않는다
                if (/is not a valid selector|SyntaxError/i.test(lastError.message)) throw lastError;
            }
            if (Date.now() >= deadline) throw lastError ?? new Error(timeoutMessage);
            await sleep(BROWSER_POLL_MS);
        }
    }

    /** 문서가 읽힐 때까지(readyState !== 'loading') 기다린다 — 시간 안에 읽혔으면 true. 시간 초과는 던지지 않고 false. */
    private async waitDocumentReady(cdp: CdpClient, tab: Tab): Promise<boolean> {
        return this.poll(async () => ((await this.evaluate<string>(cdp, tab, 'document.readyState')) !== 'loading' ? true : null),
            '페이지 읽기 시간 초과', BROWSER_EXTRACT_READY_MS).then(() => true, () => false);
    }

    private async clickAt(cdp: CdpClient, tab: Tab, x: number, y: number): Promise<void> {
        const base = { x, y, button: 'left', clickCount: 1 };
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, tab.sessionId);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base }, tab.sessionId);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base }, tab.sessionId);
        // 누르기로 이동이 시작됐으면 문서가 읽힐 때까지 기다린다 — 다음 액션이 옛 페이지에서 돌지 않게.
        await sleep(BROWSER_CLICK_SETTLE_MS);
        await this.followPopup(cdp, tab);
        await this.poll(async () => ((await this.evaluate<string>(cdp, tab, 'document.readyState')) !== 'loading' ? true : null), '페이지 읽기 시간 초과');
    }

    private async typeText(cdp: CdpClient, tab: Tab, text: string): Promise<void> {
        if (text === '') {
            // 선택된 내용을 지운다(입력 비우기)
            for (const type of ['rawKeyDown', 'keyUp']) {
                await cdp.send('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, tab.sessionId);
            }
            return;
        }
        await cdp.send('Input.insertText', { text }, tab.sessionId);
    }

    private async press(cdp: CdpClient, tab: Tab, combo: string): Promise<void> {
        const { text, common } = keyEventOf(combo);
        await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...common, ...(text ? { text } : {}) }, tab.sessionId);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...common }, tab.sessionId);
        await sleep(BROWSER_CLICK_SETTLE_MS); // Enter 로 제출되는 폼 — 이동이 시작될 틈을 준다
        await this.poll(async () => ((await this.evaluate<string>(cdp, tab, 'document.readyState')) !== 'loading' ? true : null), '페이지 읽기 시간 초과');
    }

    /** 이동 — 다운로드로 끝났으면(isDownload, 문서는 그대로) true. 파일은 다운로드 추적이 가드를 거쳐 저장한다. */
    private async goto(cdp: CdpClient, tab: Tab, url: string): Promise<boolean> {
        const loaded = cdp.waitFor('Page.domContentEventFired', (_p, sid) => sid === tab.sessionId, BROWSER_ACTION_TIMEOUT_MS);
        const r = await cdp.send('Page.navigate', { url }, tab.sessionId) as { errorText?: string; loaderId?: string; isDownload?: boolean };
        if (r.errorText && r.isDownload) return true;
        if (r.errorText) throw new Error(`이동하지 못했습니다: ${r.errorText}`);
        if (!r.loaderId) return false; // 같은 문서 안 이동(#anchor)
        if (!(await loaded)) throw new Error('페이지 이동 시간 초과');
        return false;
    }

    /**
     * 입력 뒤 결과에 실을 값 — 요소에 실제로 들어간 내용을 되돌려 준다. 결과가 ok 뿐이면 모델이 확인하려고 칸을 읽는데,
     * 타이핑한 값은 HTML 에 나타나지 않아 "안 들어갔다"고 보고 같은 입력을 되풀이했다(2026-10-05 실측, 승인도 그만큼 늘었다).
     * 비밀번호 칸은 싣지 않는다 — 결과는 모델 대화와 작업 기록에 남는다.
     */
    private echoed(value: unknown): { value?: string } {
        return typeof value === 'string' ? { value: value.slice(0, BROWSER_FILL_ECHO_MAX_CHARS) } : {};
    }

    /** 접근성 트리에서 상호작용 요소를 고른다 — snapshot·smartClick·smartFill 공용. */
    private async interactiveNodes(cdp: CdpClient, tab: Tab): Promise<Array<{ role: string; name: string; backendNodeId: number }>> {
        const { nodes } = await cdp.send('Accessibility.getFullAXTree', {}, tab.sessionId) as {
            nodes: Array<{ ignored?: boolean; role?: { value?: string }; name?: { value?: string }; backendDOMNodeId?: number }>;
        };
        const out: Array<{ role: string; name: string; backendNodeId: number }> = [];
        for (const n of nodes) {
            const role = str(n.role?.value);
            if (n.ignored || !BROWSER_INTERACTIVE_ROLES.includes(role) || typeof n.backendDOMNodeId !== 'number') continue;
            out.push({ role, name: str(n.name?.value).slice(0, BROWSER_SNAPSHOT_NAME_MAX), backendNodeId: n.backendDOMNodeId });
        }
        return out;
    }

    /** role·name(대소문자 무시 부분 일치)·nth 로 요소를 찾는다 — 나타날 때까지 기다린다. */
    private findByRole(cdp: CdpClient, tab: Tab, a: Action): Promise<number> {
        const role = str(a.role);
        const name = str(a.name).toLowerCase();
        const nth = Number(a.nth) || 0;
        return this.poll(async () => {
            const matches = (await this.interactiveNodes(cdp, tab)).filter((n) => n.role === role && n.name.toLowerCase().includes(name));
            return matches[nth]?.backendNodeId ?? null;
        }, `요소를 찾지 못했습니다: ${role} "${str(a.name)}"`);
    }

    private async centerOf(cdp: CdpClient, tab: Tab, backendNodeId: number): Promise<{ x: number; y: number }> {
        await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }, tab.sessionId).catch(() => undefined);
        const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId }, tab.sessionId) as { model: { content: number[] } };
        const q = model.content;
        return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
    }

    // ── 실행 ──────────────────────────────────────────────────

    private async runNow(spec: BrowserSpec, opts: BrowserRunOptions): Promise<BrowserRunResult> {
        if (this.userControl) {
            return { ok: false, results: [], error: BROWSER_USER_CONTROL_ERROR, userControl: true, policyBlock: userControlPolicyBlock(Array.isArray(spec.actions) ? spec.actions[0] : undefined) };
        }
        const actions = (Array.isArray(spec.actions) ? spec.actions : []).slice(0, BROWSER_MAX_ACTIONS) as Action[];
        const policy: BrowserSitePolicy = parseBrowserSitePolicy(spec.sitePolicy);
        const approvedHosts = Array.isArray(spec.approvedHosts) ? spec.approvedHosts.filter((h): h is string => typeof h === 'string') : [];
        const approvedUploads = parseApprovedUploads(spec.approvedUploads);
        const stopped = this.scheduler.stopCheck(opts.taskId || DEFAULT_TAB);
        const results: BrowserActionResult[] = [];
        let policyBlock: BrowserPolicyBlock | undefined;
        // 제어 흐름(if·repeat) 형태가 어긋나면 브라우저에 붙지 않고 이유를 돌려준다.
        const flowError = validateBrowserFlow(actions);
        if (flowError) return { ok: false, results, error: flowError };
        let cdp: CdpClient;
        let tab: Tab;
        try {
            cdp = await this.connect();
            tab = await this.tabFor(cdp, opts.taskId);
            await this.downloads.configure(cdp, opts.taskId || DEFAULT_TAB, opts.placeDownload); // 대기 폴더에 guid 이름으로만 받는다(저장 함수가 없으면 받지 않는다)
        } catch (e) {
            return { ok: false, results, error: e instanceof Error ? e.message : String(e) };
        }
        const assertRunning = (a: Action): void => {
            if (!stopped()) return;
            if (this.userControl) policyBlock = userControlPolicyBlock(a);
            throw new Error(this.userControl ? BROWSER_USER_CONTROL_ERROR : STOPPED_ERROR);
        };
        // 단순 액션 하나 — 중지·사이트 정책·빈 페이지·업로드 검사를 if·repeat 안에서도 액션마다 그대로 거친다.
        const runSimple = async (a: Action, i: number, step: string | undefined): Promise<BrowserActionResult> => {
            tab.dialogs = [];
            let r: BrowserActionResult;
            let staged: string | undefined;
            const stage = async (): Promise<string> => (staged ??= await this.uploads.create(opts.taskId || DEFAULT_TAB));
            try {
                assertRunning(a);
                const url = await this.currentUrl(cdp, tab);
                // 사이트 정책 — 실제 탭의 주소로 판정한다. 통과하지 못하면 실행하지 않는다.
                const host = browserHostOf(url);
                const denied = checkBrowserAction(a, host, policy, approvedHosts, approvedUploads);
                if (denied) {
                    policyBlock = browserPolicyBlockOf(a, host, policy);
                    throw new Error(denied);
                }
                if (PAGE_ACTIONS.has(str(a.type)) && url === 'about:blank') throw new Error(BLANK_PAGE_ERROR);
                // 업로드 — 승인을 통과한 뒤 파일을 검사하고(폴더 밖·숨김·크기·개수) 이 기기의 사용자에게 묻는다. 걸리면 감사 기록용 표식을 남긴다.
                const upload = { paths: [] as string[], host };
                if (a.type === 'uploadFile') {
                    if (!opts.resolveUploadFiles) throw new Error(UPLOAD_UNSUPPORTED_ERROR);
                    try { upload.paths = await opts.resolveUploadFiles(a.files, host, stage); } catch (e) { policyBlock = uploadRejectedPolicyBlock(host); throw e; }
                    assertRunning(a); // 사용자에게 묻는 동안 중지했거나 넘겨받았으면 올리지 않는다
                }
                r = await this.runAction(cdp, tab, a, i, opts, upload, step);
            } catch (e) {
                if (staged) await this.uploads.remove(opts.taskId || DEFAULT_TAB, staged); // 넣지 못했다
                r = { i, type: a.type, ok: false, error: e instanceof Error ? e.message : String(e) };
            }
            if (tab.dialogs.length) r.dialogs = tab.dialogs;
            return r;
        };
        try {
            // if·repeat 를 포함해 실행한다 — 실패·조건 오류·실행 수 상한에서 멈춘다(browser-flow.ts). 조건은 읽기 전용이라 정책 판정 대상이 아니다.
            results.push(...await runBrowserFlow(actions, {
                runSimple,
                evalCond: async (c) => {
                    if (stopped()) throw new Error(this.userControl ? BROWSER_USER_CONTROL_ERROR : STOPPED_ERROR);
                    return !!(await this.evaluate<boolean>(cdp, tab, condExpression(c)));
                },
            }, BROWSER_MAX_ACTIONS));
            return this.downloads.report(opts.taskId || DEFAULT_TAB, { ok: results.every((r) => r.ok), finalUrl: await this.currentUrl(cdp, tab), results, ...(policyBlock ? { policyBlock } : {}) });
        } catch (e) {
            return this.downloads.report(opts.taskId || DEFAULT_TAB, { ok: false, results, error: e instanceof Error ? e.message : String(e), ...(policyBlock ? { policyBlock } : {}) });
        }
    }

    /**
     * 파일 선택 칸(input[type=file])에 파일을 넣는다 — 페이지에는 사용자가 고른 것처럼 input·change 가 일어난다.
     * 요소를 기다리는 동안 다른 사이트로 넘어갔으면 넣지 않는다(승인은 판정 때의 호스트에 묶였다). 요소를 잡은 뒤의 이동은 그 요소를 무효로 만든다.
     */
    private async uploadFiles(cdp: CdpClient, tab: Tab, selector: string, paths: string[], approvedHost: string | null): Promise<void> {
        const sel = JSON.stringify(selector);
        await this.poll(() => this.evaluate<boolean | null>(cdp, tab, `!!document.querySelector(${sel}) || null`), `요소를 찾지 못했습니다: ${selector}`);
        const { result } = await cdp.send('Runtime.evaluate', { expression: `document.querySelector(${sel})` }, tab.sessionId) as { result?: { objectId?: string } };
        if (!result?.objectId) throw new Error(`요소를 찾지 못했습니다: ${selector}`);
        if (browserHostOf(await this.currentUrl(cdp, tab)) !== approvedHost) throw new Error(UPLOAD_HOST_CHANGED_ERROR);
        const { result: kind } = await cdp.send('Runtime.callFunctionOn', {
            objectId: result.objectId, returnByValue: true,
            functionDeclaration: 'function () { return this instanceof HTMLInputElement && this.type === "file" ? (this.multiple ? "multiple" : "single") : "other"; }',
        }, tab.sessionId) as { result?: { value?: unknown } };
        if (kind?.value === 'other') throw new Error(`파일 선택 칸(input[type=file])이 아닙니다: ${selector}`);
        if (kind?.value === 'single' && paths.length > 1) throw new Error(`여러 파일을 받지 않는 칸입니다(multiple 아님): ${selector}`);
        await cdp.send('DOM.setFileInputFiles', { files: paths, objectId: result.objectId }, tab.sessionId);
    }

    private async runAction(cdp: CdpClient, tab: Tab, a: Action, i: number, opts: BrowserRunOptions, upload: { paths: string[]; host: string | null }, step?: string): Promise<BrowserActionResult> {
        const sel = JSON.stringify(str(a.selector));
        switch (a.type) {
            case 'goto':
                // 다운로드로 끝났으면(isDownload) 이동 실패가 아니다 — 파일은 다운로드 추적이 가드를 거쳐 저장하고 결과 downloads 에 싣는다
                return { i, type: a.type, ok: true, ...(await this.goto(cdp, tab, str(a.url)) ? { download: true } : {}), url: await this.currentUrl(cdp, tab) };
            case 'click': {
                const p = await this.poll(() => this.evaluate<{ x: number; y: number } | null>(cdp, tab, clickPointJs(sel)), `요소를 찾지 못했습니다: ${str(a.selector)}`);
                await this.clickAt(cdp, tab, p.x, p.y);
                return { i, type: a.type, ok: true };
            }
            case 'fill': {
                // 요소에 초점을 주고 기존 내용을 선택한 뒤 입력한다 — input·textarea·contenteditable 공통.
                const kind = await this.poll(() => this.evaluate<string | null>(cdp, tab, fillPrepareJs(sel)), `요소를 찾지 못했습니다: ${str(a.selector)}`);
                if (kind !== 'ok') throw new Error(`입력할 수 없는 요소입니다: ${str(a.selector)}`);
                await this.typeText(cdp, tab, str(a.text));
                const entered = await this.evaluate<string | null>(cdp, tab, `(${FIELD_VALUE_JS})(document.querySelector(${sel}))`);
                return { i, type: a.type, ok: true, ...this.echoed(entered) };
            }
            case 'snapshot': {
                const elements = (await this.interactiveNodes(cdp, tab)).slice(0, BROWSER_SNAPSHOT_MAX_ELEMENTS)
                    .map((n, index) => ({ index, role: n.role, name: n.name }));
                return { i, type: a.type, ok: true, elements };
            }
            case 'smartClick': {
                const p = await this.centerOf(cdp, tab, await this.findByRole(cdp, tab, a));
                await this.clickAt(cdp, tab, p.x, p.y);
                return { i, type: a.type, ok: true };
            }
            case 'smartFill': {
                const backendNodeId = await this.findByRole(cdp, tab, a);
                await cdp.send('DOM.focus', { backendNodeId }, tab.sessionId);
                const { object } = await cdp.send('DOM.resolveNode', { backendNodeId }, tab.sessionId) as { object: { objectId: string } };
                await cdp.send('Runtime.callFunctionOn', {
                    objectId: object.objectId,
                    functionDeclaration: 'function () { if (typeof this.select === "function") this.select(); else getSelection().selectAllChildren(this); }',
                }, tab.sessionId);
                await this.typeText(cdp, tab, str(a.text));
                const { result } = await cdp.send('Runtime.callFunctionOn', {
                    objectId: object.objectId, returnByValue: true,
                    functionDeclaration: `function () { return (${FIELD_VALUE_JS})(this); }`,
                }, tab.sessionId) as { result?: { value?: unknown } };
                return { i, type: a.type, ok: true, ...this.echoed(result?.value) };
            }
            case 'dialog':
                if (typeof a.accept !== 'boolean') throw new Error('dialog 액션에는 accept(true/false)가 필요합니다');
                tab.acceptDialogs = a.accept;
                tab.promptText = a.accept && a.promptText !== undefined && a.promptText !== null ? str(a.promptText) : undefined;
                return { i, type: a.type, ok: true };
            case 'press':
                await this.press(cdp, tab, str(a.key));
                return { i, type: a.type, ok: true };
            case 'wait':
                await sleep(Math.min(Math.max(Number(a.ms) || 0, 0), BROWSER_WAIT_MAX_MS));
                return { i, type: a.type, ok: true };
            case 'waitFor':
                await this.poll(async () => ((await this.evaluate<boolean>(cdp, tab, `!!document.querySelector(${sel})`)) ? true : null),
                    `요소가 나타나지 않았습니다: ${str(a.selector)}`);
                return { i, type: a.type, ok: true };
            case 'screenshot': {
                const name = screenshotName(a.path, step ?? i); // 중첩 액션은 같은 i 를 공유한다 — 기본 이름은 step 으로 구분
                const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!a.fullPage }, tab.sessionId) as { data: string };
                await opts.saveFile(name, Buffer.from(data, 'base64'));
                return { i, type: a.type, ok: true, path: name };
            }
            case 'extractText': {
                // selector 없이 페이지 전체를 읽을 때는 문서가 읽힐 때까지 기다린다 — 로딩 중의 빈 본문을 "성공·빈 문자열"로 보고하지 않게
                const ready = a.selector ? true : await this.waitDocumentReady(cdp, tab);
                const text = await (a.selector
                    ? this.poll(() => this.evaluate<string | null>(cdp, tab, `(() => { const el = document.querySelector(${sel}); if (!el) return null; const v = (${FIELD_VALUE_JS})(el); return ${FIELD_IS_FORM_JS} ? (v ?? '') : el.innerText; })()`),
                        `요소를 찾지 못했습니다: ${str(a.selector)}`)
                    : this.evaluate<string>(cdp, tab, 'document.body ? document.body.innerText : ""'));
                return { i, type: a.type, ok: true, text: str(text).slice(0, BROWSER_EXTRACT_MAX_CHARS), ...(ready ? {} : { loading: true }) };
            }
            case 'extractHtml': {
                const ready = a.selector ? true : await this.waitDocumentReady(cdp, tab);
                const html = await (a.selector
                    ? this.poll(() => this.evaluate<string | null>(cdp, tab, `(() => { const el = document.querySelector(${sel}); return el ? el.innerHTML : null; })()`),
                        `요소를 찾지 못했습니다: ${str(a.selector)}`)
                    : this.evaluate<string>(cdp, tab, 'document.documentElement.outerHTML'));
                return { i, type: a.type, ok: true, html: str(html).slice(0, BROWSER_EXTRACT_MAX_CHARS), ...(ready ? {} : { loading: true }) };
            }
            case 'uploadFile':
                await this.uploadFiles(cdp, tab, str(a.selector), upload.paths, upload.host);
                return { i, type: a.type, ok: true, files: (a.files as string[]) };
            default:
                // 모르는 액션은 사이트 정책에서 쓰기로 분류돼 이미 판정을 거쳤다 — 실행할 수 없으니 실패로 돌린다.
                throw new Error('알 수 없는 action');
        }
    }
}
