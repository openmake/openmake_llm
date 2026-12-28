/**
 * BridgeConnection — 브리지 WS 프로토콜 상태기계 (hello/디스패치/reqId 상관/재연결).
 *
 * 인증 방식은 호스트가 다르다(데스크톱=세션 쿠키+Origin+주기 refresh, CLI=API key 헤더) —
 * headers()/onOpen 훅으로 주입하고 프로토콜 골격만 공유한다.
 *
 * 서버→디바이스 프레임은 bridge_exec(요청)·bridge_notice(단방향 알림) 두 가지만 처리하고 나머지는
 * 무시한다. 알림은 검증을 통과한 것만 호스트(onNotice)에 넘길 뿐 아무 동작도 일으키지 않는다.
 */
import { randomUUID } from 'crypto';
import WebSocket from 'ws';
import {
    AUTH_CLOSE_REASONS, AUTH_CLOSE_TEXT, AUTH_RETRY_MS, BROWSER_KIND, DEVICE_CONFLICT_REASON, DEVICE_CONFLICT_TEXT, HANDSHAKE_TIMEOUT_MS, HELLO_DELAY_MS, LIVENESS_PING_MS, LIVENESS_TIMEOUT_MS,
    NOTICE_KINDS, NOTICE_QUESTION_EXCERPT_MAX, NOTICE_QUESTION_FALLBACK, NOTICE_QUESTION_KINDS, NOTICE_TOOL_NAME_MAX, PLAIN_REMOTE_REFUSED_ERROR, RECONNECT_MAX_MS, RECONNECT_MS, TASK_ID_RE,
} from './constants';
import { isPlainRemoteBridge } from './endpoints';
import { RequestGuard } from './request-guard';
import { folderNameOf } from './platform';
import type { BridgeCore } from './core';
import type { BridgeAuthCloseReason, BridgeMsg, BridgeNotice, BridgeResult, BridgeStatusCode, NoticeQuestion } from './types';

export interface BridgeConnectionOptions {
    /** 서버 http(s) URL — ws(s) 로 변환해 접속한다 (서버 WSS 는 { server } 라 경로 무관). */
    serverUrl: string;
    /** 이 PC 밖의 서버에 암호화 없이(http·ws) 붙는 것을 허용한다 — 사용자가 명시했을 때만 true. 기본은 거절(2026-12-23 보안 점검 B-6). */
    allowInsecureHttp?: boolean;
    core: BridgeCore;
    deviceId: string;
    /**
     * 이 연결이 속한 PC 의 식별자 — 폴더(루트)마다 연결을 따로 만드는 호스트는 같은 값을 준다.
     * 서버가 기기 상한을 PC 단위로 센다. 생략하면 서버가 deviceId 를 PC 로 본다.
     */
    hostId?: string;
    label: string;
    /** 접속 헤더 — 호출 시점마다 재평가(데스크톱은 최신 세션 쿠키를 읽는다). */
    headers: () => Promise<Record<string, string>> | Record<string, string>;
    /** 상태 알림 — s 는 한국어 고정 문구, code·arg 는 호스트 다국어 표시용(CLI 는 s 만 쓴다). */
    onStatus?: (s: string, code?: BridgeStatusCode, arg?: string) => void;
    /** 서버 단방향 알림(검증 통과분만) — 컴패니언은 네이티브 알림으로 띄운다. 미지정이면 무시. */
    onNotice?: (n: BridgeNotice) => void;
    /** open 직후 훅 — 데스크톱의 주기 refresh 타이머 등. 반환한 cleanup 은 close 시 호출. */
    onOpen?: (ws: WebSocket) => (() => void) | void;
    /** 재연결 여부 — 데스크톱은 폴더 연결 상태, CLI 는 disconnect() 호출 여부로 판단. */
    shouldReconnect?: () => boolean;
    /** 재연결 기준 간격(ms) — 기본 RECONNECT_MS. 실제 대기는 reconnectDelayMs 로 흩고 늘린다. */
    reconnectMs?: number;
    /** 재연결 간격 상한(ms) — 기본 RECONNECT_MAX_MS */
    reconnectMaxMs?: number;
    /** 인증 사유(AUTH_CLOSE_REASONS)로 닫혔을 때의 재시도 간격(ms) — 기본 AUTH_RETRY_MS */
    authRetryMs?: number;
    /** 접속(핸드셰이크) 시간 제한(ms) — 기본 HANDSHAKE_TIMEOUT_MS */
    handshakeTimeoutMs?: number;
    /** 생존 확인 ping 간격(ms) — 기본 LIVENESS_PING_MS */
    livenessPingMs?: number;
    /** 서버 무응답을 죽은 연결로 보는 시간(ms) — 기본 LIVENESS_TIMEOUT_MS */
    livenessTimeoutMs?: number;
    /** 간격 분산용 난수(0 이상 1 미만) — 테스트 주입용, 기본 Math.random */
    random?: () => number;
    /** 재연결 대기를 건 직후 알림(ms) — 진단·테스트용 */
    onReconnectScheduled?: (delayMs: number) => void;
}

/**
 * 재연결 대기 시간(ms). 서버가 재시작하면 모든 디바이스가 같은 순간에 끊기므로, 고정 간격이면 정확히 같은 시각에
 * 한꺼번에 재접속한다. 구간 [d/2, d] 안에서 흩고(equal jitter), 실패가 이어지면 d 를 두 배씩 늘려 상한에서 멈춘다.
 * attempt 는 연속 실패 횟수(0 부터) — 연결에 성공하면 0 으로 되돌린다.
 */
export function reconnectDelayMs(attempt: number, baseMs: number, maxMs: number, random: () => number = Math.random): number {
    const cap = Math.max(baseMs, maxMs);
    const exp = Math.min(Math.max(0, attempt), 30); // 2^30 이후는 어차피 상한 — 넘침 방지
    const d = Math.min(cap, baseMs * 2 ** exp);
    const r = Math.min(1, Math.max(0, random()));
    return Math.round(d / 2 + (d / 2) * r);
}

/** 제어문자(0x00~0x1f, 0x7f) 제거 — 서버 발 텍스트를 알림에 그대로 싣지 않는다. */
function stripControl(s: string): string {
    let out = '';
    for (const ch of s) {
        const c = ch.charCodeAt(0);
        if (c >= 0x20 && c !== 0x7f) out += ch;
    }
    return out;
}

/** 서버 발 표시 텍스트 정리 — 제어문자 제거 → 앞뒤 공백 제거 → 상한(UTF-16 단위)에서 자른다. 글이 아니면 ''. */
function displayText(v: unknown, max: number): string {
    return typeof v === 'string' ? stripControl(v).trim().slice(0, max) : '';
}

/**
 * bridge_notice 검증 — 화이트리스트 종류·taskId 형식·표시 텍스트 정리. 부적합하면 null.
 * 질문 정보(question·questionExcerpt, 2026-12-20 추가)는 선택이다 — 글이 아니거나 비면 없는 것으로 보고(종전 알림),
 * 모르는 질문 종류는 NOTICE_QUESTION_FALLBACK 으로 읽는다. 질문 앞부분은 question 이 있을 때만 남긴다.
 */
export function parseNotice(m: BridgeMsg): BridgeNotice | null {
    if (!NOTICE_KINDS.includes(m.notice ?? '')) return null;
    if (typeof m.taskId !== 'string' || !TASK_ID_RE.test(m.taskId)) return null;
    if (typeof m.toolName !== 'string') return null;
    const toolName = displayText(m.toolName, NOTICE_TOOL_NAME_MAX);
    if (!toolName) return null;
    const n: BridgeNotice = { notice: 'approval_pending', taskId: m.taskId, toolName };
    const q = typeof m.question === 'string' ? stripControl(m.question).trim() : '';
    if (!q) return n;
    n.question = (NOTICE_QUESTION_KINDS.includes(q) ? q : NOTICE_QUESTION_FALLBACK) as NoticeQuestion;
    const excerpt = displayText(m.questionExcerpt, NOTICE_QUESTION_EXCERPT_MAX);
    if (excerpt) n.questionExcerpt = excerpt;
    return n;
}

/** 서버가 인증 사유로 닫는 코드 — 정책 위반(1008). 서버의 #1164·#1168 종료와 같다. 같은 기기 id 충돌도 이 코드다. */
const AUTH_CLOSE_CODE = 1008;

/**
 * 이 프로세스의 난수(2026-11-19) — bridge_hello.instanceId. 프로세스가 시작할 때 한 번 만들고 재연결해도 같다.
 * 서버는 같으면 같은 프로세스의 재연결로 보고 확인 없이 대체한다(다르면 기존 연결의 응답을 확인한다).
 */
const PROCESS_INSTANCE_ID = randomUUID();

export class BridgeConnection {
    private ws: WebSocket | null = null;
    private reconnectTimer: NodeJS.Timeout | null = null;
    private openCleanup: (() => void) | null = null;
    private livenessTimer: NodeJS.Timeout | null = null;
    /** open 뒤 hello 전송 대기 — 소켓이 닫히거나 연결을 새로 만들면 취소한다(다음 소켓에 새지 않게). */
    private helloTimer: NodeJS.Timeout | null = null;
    private closed = false;
    /** 연속 재연결 실패 횟수 — bridge_ready 를 받으면 0 */
    private reconnectAttempt = 0;
    /** 만료·중복 판정 — 재연결해도 유지한다(끊기기 전에 처리한 요청이 다시 오는 경우를 막는다) */
    private readonly guard = new RequestGuard();

    /** 이 기기의 사용자에게 마지막으로 알린 주의 — 다시 붙어도 같은 글은 되풀이하지 않는다. */
    private told: string | null = null;

    constructor(private readonly opts: BridgeConnectionOptions) {}

    private status(s: string, code?: BridgeStatusCode, arg?: string): void { this.opts.onStatus?.(s, code, arg); }

    /** 다 지키지 못하는 것이 있으면 이 기기의 사용자에게 한 번 알린다 — 서버로는 보내지 않는다. */
    private caution(): void {
        const now = this.opts.core.notice();
        if (now !== null && now !== this.told) this.status(`주의: ${now}`, 'caution', now);
        this.told = now;
    }

    async connect(): Promise<void> {
        this.closed = false;
        // 소켓도 헤더도 만들지 않고 멈춘다 — 접속 헤더에 API key·세션이 실린다. 주소가 바뀌지 않는 한 결과가 같아 재연결도 걸지 않는다.
        if (!this.opts.allowInsecureHttp && isPlainRemoteBridge(this.opts.serverUrl)) {
            this.status(PLAIN_REMOTE_REFUSED_ERROR, 'auth_error', PLAIN_REMOTE_REFUSED_ERROR);
            return;
        }
        this.opts.core.prepare();
        const wsUrl = this.opts.serverUrl.replace(/^http/, 'ws');
        this.stopLiveness();
        this.cancelHello();
        this.opts.core.cancelPendingExecs(); // 앞 소켓으로 온 요청 — 아래에서 리스너를 떼므로 close 핸들러가 불리지 않는다
        try { if (this.ws) { this.ws.removeAllListeners(); this.ws.close(); } } catch { /* noop */ }
        // headers() 실패(예: 데스크톱 세션 토큰 부재)는 소켓 생성 전이므로 재연결 루프를
        // 걸지 않고 멈춘다 — 종전 데스크톱 의미(로그인 후 사용자가 다시 연결) 보존.
        let headers: Record<string, string>;
        try {
            headers = await this.opts.headers();
        } catch (e) {
            const msg = String((e as Error).message || e);
            this.status(msg, 'auth_error', msg);
            return;
        }
        const ws = new WebSocket(wsUrl, { headers, handshakeTimeout: this.opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS });
        this.ws = ws;
        this.status('연결 중…', 'connecting');
        const folderName = folderNameOf(this.opts.core.folderRoot);

        this.ws.on('open', () => this.startLiveness(ws));
        this.ws.on('open', () => {
            this.cancelHello();
            // 서버가 연결을 등록하고 메시지 리스너를 부착할 때까지 대기(HELLO_DELAY_MS).
            // 연 소켓(ws)을 붙잡아 둔다 — 그 소켓이 끊기고 재연결로 새 소켓이 열렸으면 보내지 않는다(중복 hello 방지).
            this.helloTimer = setTimeout(() => {
                this.helloTimer = null;
                if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
                ws.send(JSON.stringify({
                    type: 'bridge_hello',
                    deviceId: this.opts.deviceId,
                    label: this.opts.label,
                    folderName,
                    ...(this.opts.hostId ? { hostId: this.opts.hostId } : {}),
                    instanceId: PROCESS_INSTANCE_ID,
                    capabilities: this.opts.core.capabilities(),
                    // 인증 실패를 사유와 함께 닫아도 된다는 표시(2026-10-06) — 서버는 이 표시가 없는 구버전에는 종전대로 오류만 보낸다.
                    authClose: true,
                }));
                this.openCleanup = this.opts.onOpen?.(ws) ?? null;
            }, HELLO_DELAY_MS);
        });

        this.ws.on('message', (d: WebSocket.RawData) => {
            let m: BridgeMsg;
            try { m = JSON.parse(d.toString()) as BridgeMsg; } catch { return; }
            if (m.type === 'bridge_ready') {
                this.reconnectAttempt = 0;
                this.status(`연결됨: ${folderName}`, 'connected', folderName);
                this.caution();
                // 끊긴 동안 제어권이 바뀌었을 수 있다 — 브라우저를 쓰는 기기는 지금 상태를 다시 알린다.
                if (this.opts.core.capabilities().includes(BROWSER_KIND)) this.notifyBrowserControl(this.opts.core.browserUserControl);
                return;
            }
            if (m.type === 'error') { this.status(`서버 오류: ${m.message ?? ''}`, 'server_error', m.message ?? ''); return; }
            if (m.type === 'bridge_notice') {
                const n = parseNotice(m);
                if (n) this.opts.onNotice?.(n);
                return; // 단방향 — 응답 프레임을 보내지 않는다
            }
            if (m.type !== 'bridge_exec') return;
            const t0 = Date.now();
            const done = (result: BridgeResult): void => {
                try {
                    this.ws!.send(JSON.stringify({
                        type: 'bridge_result', reqId: m.reqId,
                        result: { durationMs: Date.now() - t0, ...result },
                    }));
                } catch { /* noop */ }
            };
            const rejected = this.guard.check(m);
            if (rejected) { done(rejected); return; }
            // handleExec 는 async(exec 승인 대기) — sync/async 예외를 모두 done 으로 흡수.
            Promise.resolve().then(() => this.opts.core.handleExec(m, done))
                .catch((e) => done({ ok: false, error: String((e as Error).message || e) }));
        });

        this.ws.on('close', (code: number, reasonBuf: Buffer) => {
            this.stopLiveness();
            this.cancelHello();
            this.openCleanup?.(); this.openCleanup = null;
            this.opts.core.cancelPendingExecs(); // 서버는 연결이 끊기면 이 기기의 요청을 모두 포기한다 — 확인 창에 늦게 답해도 실행하지 않는다
            const reconnect = !this.closed && (this.opts.shouldReconnect?.() ?? true);
            if (!reconnect) {
                if (this.closed) this.status('종료', 'closed'); else this.status('미연결', 'idle');
                return;
            }
            // 인증 사유로 닫혔으면(키 폐기·만료, 계정 비활성 등) 사유를 보여 주고 긴 간격으로만 다시 시도한다 —
            // 사용자가 키를 바꾸면 앱이 연결을 새로 만들고, 관리자가 되살리면 다음 재시도에 붙는다.
            const reason = String(reasonBuf ?? '');
            const authReason = code === AUTH_CLOSE_CODE && (AUTH_CLOSE_REASONS as readonly string[]).includes(reason) ? reason as BridgeAuthCloseReason : null;
            // 같은 기기 id 로 다른 프로세스가 붙어 있어 거절됐다 — 그쪽을 끄면 1분 안에 붙도록 재연결 상한 간격으로만 다시 시도한다.
            const conflict = !authReason && code === AUTH_CLOSE_CODE && reason === DEVICE_CONFLICT_REASON;
            if (authReason) this.status(AUTH_CLOSE_TEXT[authReason], authReason);
            else if (conflict) this.status(DEVICE_CONFLICT_TEXT, 'device_conflict');
            else this.status('끊김 — 재연결 대기', 'reconnecting');
            if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
            const delay = authReason ? (this.opts.authRetryMs ?? AUTH_RETRY_MS)
                : conflict ? (this.opts.reconnectMaxMs ?? RECONNECT_MAX_MS)
                    : reconnectDelayMs(this.reconnectAttempt, this.opts.reconnectMs ?? RECONNECT_MS, this.opts.reconnectMaxMs ?? RECONNECT_MAX_MS, this.opts.random);
            if (!authReason && !conflict) this.reconnectAttempt += 1;
            this.reconnectTimer = setTimeout(() => { void this.connect(); }, delay);
            this.opts.onReconnectScheduled?.(delay);
        });
        this.ws.on('error', () => { /* close 가 후속 처리 */ });
    }

    /**
     * 생존 확인 — 주기적으로 ping 을 보내고, 서버에서 아무 프레임도 오지 않은 지 오래면 연결을 끊는다(close → 재연결).
     * 반쯤 죽은 연결은 OS 가 알려 주지 않아 close 이벤트가 오지 않는다 — 여기서 끊지 않으면 재연결이 시작되지 않는다.
     */
    private startLiveness(ws: WebSocket): void {
        this.stopLiveness();
        let lastSeen = Date.now();
        const seen = (): void => { lastSeen = Date.now(); };
        ws.on('message', seen);
        ws.on('ping', seen);
        ws.on('pong', seen);
        const timeoutMs = this.opts.livenessTimeoutMs ?? LIVENESS_TIMEOUT_MS;
        this.livenessTimer = setInterval(() => {
            if (Date.now() - lastSeen > timeoutMs) { try { ws.terminate(); } catch { /* noop */ } return; }
            try { if (ws.readyState === WebSocket.OPEN) ws.ping(); } catch { /* noop */ }
        }, this.opts.livenessPingMs ?? LIVENESS_PING_MS);
        this.livenessTimer.unref?.();
    }

    private stopLiveness(): void {
        if (this.livenessTimer) { clearInterval(this.livenessTimer); this.livenessTimer = null; }
    }

    private cancelHello(): void {
        if (this.helloTimer) { clearTimeout(this.helloTimer); this.helloTimer = null; }
    }

    disconnect(): void {
        this.closed = true;
        this.stopLiveness();
        this.cancelHello();
        this.reconnectAttempt = 0;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.opts.core.clearAutoApprove(); // 연결이 끊기면 일괄 승인도 회수한다(다음 연결로 새지 않게).
        this.opts.core.cancelPendingExecs();
        try { if (this.ws) this.ws.close(); } catch { /* noop */ }
        this.ws = null;
    }

    /**
     * 브라우저 제어권 알림(기기→서버 단방향, 2026-10-05 추가 프레임) — 사용자가 넘겨받거나(user=true) 돌려줄 때(false) 보낸다.
     * 서버는 돌려받으면 넘겨받기로 멈춘 작업을 재개한다. 연결돼 있지 않으면 보내지 않는다(다시 연결되면 bridge_ready 때 알린다).
     */
    notifyBrowserControl(user: boolean): void {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        try { this.ws.send(JSON.stringify({ type: 'bridge_event', kind: 'browser_control', user })); } catch { /* noop */ }
    }

    /** 현재 소켓 — 호스트 전용 프레임(refresh 등) 전송용. */
    socket(): WebSocket | null { return this.ws; }
}
