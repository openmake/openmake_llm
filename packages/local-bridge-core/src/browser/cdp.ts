/**
 * CDP(Chrome DevTools Protocol) 최소 클라이언트 — Chrome 이 상속한 파이프 둘(fd 3 명령, fd 4 답·이벤트)로 JSON 을 NUL 로 끊어 주고받는다.
 * 루프백 포트를 쓰지 않는다 — 포트에는 인증이 없어, 사용자가 허용한 셸 명령이 붙어 로그인 쿠키를 읽을 수 있었다(2026-12-24 보안 점검 F-1).
 * 탭은 `Target.attachToTarget({flatten:true})` 로 붙고 이후 명령에 sessionId 를 실어 구분한다.
 * 외부 자동화 라이브러리를 쓰지 않는다 — 헬퍼 번들(esbuild 단일 파일)에 그대로 들어가야 한다.
 */
import type { Readable, Writable } from 'stream';
import { BROWSER_CDP_MAX_MESSAGE_BYTES, BROWSER_CDP_TIMEOUT_MS } from '../constants';

/** Chrome 과 잇는 두 파이프 — toChrome 은 Chrome 의 fd 3, fromChrome 은 fd 4. */
export interface CdpPipes { toChrome: Writable; fromChrome: Readable }

type Handler = (params: Record<string, unknown>, sessionId?: string) => void;

interface Pending {
    resolve: (v: Record<string, unknown>) => void;
    reject: (e: Error) => void;
    timer: NodeJS.Timeout;
}

export class CdpClient {
    private nextId = 1;
    private readonly pending = new Map<number, Pending>();
    private readonly handlers = new Map<string, Set<Handler>>();
    private closed = false;

    /** 아직 끝(NUL)이 오지 않은 메시지의 조각들과 그 크기 */
    private parts: Buffer[] = [];
    private partBytes = 0;

    constructor(private readonly pipes: CdpPipes) {
        pipes.fromChrome.on('data', (d: Buffer) => this.onData(d));
        for (const s of [pipes.toChrome, pipes.fromChrome]) {
            s.on('close', () => this.failAll('브라우저 연결이 끊어졌습니다'));
            s.on('error', () => { /* close 가 후속 처리 */ });
        }
    }

    get isOpen(): boolean { return !this.closed && this.pipes.toChrome.writable; }

    send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = BROWSER_CDP_TIMEOUT_MS): Promise<Record<string, unknown>> {
        if (!this.isOpen) return Promise.reject(new Error('브라우저 연결이 닫혀 있습니다'));
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`브라우저 응답 시간 초과 (${method})`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            try {
                this.pipes.toChrome.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
            } catch (e) {
                clearTimeout(timer);
                this.pending.delete(id);
                reject(e instanceof Error ? e : new Error(String(e)));
            }
        });
    }

    /** 이벤트 구독 — 해제 함수를 돌려준다. */
    on(event: string, handler: Handler): () => void {
        let set = this.handlers.get(event);
        if (!set) { set = new Set(); this.handlers.set(event, set); }
        set.add(handler);
        return () => { set!.delete(handler); };
    }

    /** 이벤트 한 번을 기다린다 — 조건(pred)에 맞는 것만. 시간 초과면 null. */
    waitFor(event: string, pred: (params: Record<string, unknown>, sessionId?: string) => boolean, timeoutMs: number): Promise<Record<string, unknown> | null> {
        return new Promise((resolve) => {
            const off = this.on(event, (params, sessionId) => {
                if (!pred(params, sessionId)) return;
                clearTimeout(timer); off(); resolve(params);
            });
            // 프로세스 종료를 붙잡지 않는다 — goto 가 다운로드로 끝나면(isDownload) 기다리던 문서 이벤트가 오지 않아 시간 초과까지 남는다
            const timer = setTimeout(() => { off(); resolve(null); }, timeoutMs).unref();
        });
    }

    /** 연결을 닫는다 — 파이프가 닫히면 Chrome 도 스스로 끝난다(다시 붙을 길이 없다). */
    close(): void {
        if (this.closed) return;
        this.failAll('브라우저 연결을 닫았습니다');
        this.destroyPipes();
    }

    private destroyPipes(): void {
        this.pipes.toChrome.destroy();
        this.pipes.fromChrome.destroy();
    }

    /** 받은 바이트를 NUL 에서 끊는다 — 글자가 조각 사이에서 잘릴 수 있어 한 메시지를 다 모은 뒤 글로 바꾼다. */
    private onData(chunk: Buffer): void {
        let start = 0;
        for (let at = chunk.indexOf(0); at !== -1; at = chunk.indexOf(0, start)) {
            const whole = Buffer.concat([...this.parts, chunk.subarray(start, at)]).toString('utf8');
            this.parts = [];
            this.partBytes = 0;
            start = at + 1;
            this.onMessage(whole);
        }
        if (start === chunk.length) return;
        this.parts.push(chunk.subarray(start));
        this.partBytes += chunk.length - start;
        if (this.partBytes <= BROWSER_CDP_MAX_MESSAGE_BYTES) return;
        this.parts = [];
        this.failAll('브라우저 응답이 너무 커 연결을 끊었습니다');
        this.destroyPipes();
    }

    private onMessage(raw: string): void {
        let m: { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message?: string }; sessionId?: string };
        try { m = JSON.parse(raw); } catch { return; }
        if (typeof m.id === 'number') {
            const p = this.pending.get(m.id);
            if (!p) return;
            clearTimeout(p.timer);
            this.pending.delete(m.id);
            if (m.error) p.reject(new Error(m.error.message ?? 'CDP 오류')); else p.resolve(m.result ?? {});
            return;
        }
        if (typeof m.method !== 'string') return;
        const set = this.handlers.get(m.method);
        if (!set) return;
        for (const h of [...set]) {
            try { h(m.params ?? {}, m.sessionId); } catch { /* 구독자 오류가 수신 루프를 죽이지 않게 */ }
        }
    }

    private failAll(reason: string): void {
        this.closed = true;
        for (const [id, p] of this.pending) {
            clearTimeout(p.timer);
            this.pending.delete(id);
            p.reject(new Error(reason));
        }
    }
}
