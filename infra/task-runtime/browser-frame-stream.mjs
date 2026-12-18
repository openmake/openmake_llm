/**
 * browser-frame-stream — 공유 브라우저의 화면을 CDP screencast 로 받아 구독자에게 흘려보낸다(실시간 화면).
 *
 * 구독자가 있을 때만 screencast 를 켠다. 프레임은 minIntervalMs 간격으로만 내보내고, 간격 안에 온 것은 가장 최근 것
 * 하나만 남겨 화면 변화가 멈춰도 마지막 장면이 나가게 한다. ack 는 늘 보낸다 — 보내야 다음 프레임이 온다.
 * 현재 탭이 바뀌면(새 창·탭 닫기·초기화) retargetMs 안에 새 탭에서 다시 켠다. 구독을 시작하거나 탭을 바꾸면
 * 지금 화면을 한 장 바로 보낸다 — screencast 는 화면이 다시 그려져야 프레임을 주기 때문이다.
 * 프레임마다 그때의 세대(epoch)와 사용자 제어 여부(paused)를 싣는다 — 받는 쪽(서버)이 제어 상태와 맞는 화면만 내보낸다.
 * 어떤 실패도 던지지 않는다(fail-open) — 화면 전송이 브라우저 조작을 막지 않는다.
 */

/** 화면 전송 규약 버전 — 스트림 첫 줄(hello)에 싣는다. 서버는 이 줄이 없으면 실시간 화면을 못 쓰는 옛 데몬으로 본다 */
export const FRAME_STREAM_VERSION = 1;

/**
 * @param {object} deps
 * @param {() => any} deps.currentPage 지금 탭(없으면 null) — 새로 만들지 않는다
 * @param {(page: any) => Promise<any>} deps.openCdp 탭의 CDP 세션
 * @param {(page: any) => Promise<string|null>} deps.capture 지금 화면 한 장(JPEG base64)
 * @param {(page: any) => { url: string, title: string }} deps.meta 주소·제목
 * @param {() => { epoch: number, paused: boolean }} deps.tag 지금 세대·사용자 제어 여부
 * @param {object} deps.screencast Page.startScreencast 인자
 * @param {number} deps.minIntervalMs 프레임 사이 최소 간격
 * @param {number} deps.retargetMs 지금 탭이 바뀌었는지 보는 간격
 */
export function createFrameStream({
    currentPage, openCdp, capture, meta, tag, screencast, minIntervalMs, retargetMs,
    timers = { setTimeout, clearTimeout, setInterval, clearInterval },
    now = Date.now,
}) {
    const subscribers = new Set();
    let watch = null;
    let attached = null; // { page, cdp, onFrame }
    let retargeting = null;
    let lastSentAt = -Infinity;
    let pending = null;
    let flushTimer = null;
    let last = null;

    function emit(frame) {
        last = frame;
        lastSentAt = now();
        for (const s of subscribers) {
            try { s(frame); } catch { /* 한 구독자의 실패가 다른 구독자를 막지 않는다 */ }
        }
    }

    function frameOf(image, page) {
        let info = { url: '', title: '' };
        try { info = meta(page); } catch { /* 닫힌 탭 */ }
        return { type: 'frame', image, url: info.url, title: info.title, ...tag(), at: now() };
    }

    function schedule() {
        if (flushTimer || !pending || subscribers.size === 0) return;
        const wait = Math.max(0, lastSentAt + minIntervalMs - now());
        flushTimer = timers.setTimeout(() => {
            flushTimer = null;
            const frame = pending;
            pending = null;
            if (frame && subscribers.size > 0) emit(frame);
        }, wait);
    }

    function offer(frame) {
        if (now() - lastSentAt >= minIntervalMs && !flushTimer) {
            emit(frame);
            return;
        }
        // 간격 안이면 가장 최근 것 하나만 남긴다
        pending = frame;
        schedule();
    }

    async function captureNow(page) {
        try {
            const image = await capture(page);
            if (image && subscribers.size > 0 && attached?.page === page) offer(frameOf(image, page));
        } catch { /* 이동 중이라 찍지 못하면 screencast 프레임을 기다린다 */ }
    }

    async function detach() {
        const was = attached;
        attached = null;
        if (!was) return;
        try { was.cdp.off?.('Page.screencastFrame', was.onFrame); } catch { /* 이미 끊긴 세션 */ }
        await was.cdp.send('Page.stopScreencast').catch(() => {});
        await was.cdp.detach?.().catch(() => {});
    }

    async function attach(page) {
        let cdp;
        try { cdp = await openCdp(page); } catch { return; }
        const entry = { page, cdp, onFrame: null };
        entry.onFrame = ({ data, sessionId }) => {
            cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
            if (attached !== entry || subscribers.size === 0) return;
            offer(frameOf(data, page));
        };
        cdp.on('Page.screencastFrame', entry.onFrame);
        attached = entry;
        try {
            await cdp.send('Page.startScreencast', screencast);
        } catch {
            // 켜지 못했다 — 다음 확인에서 다시 붙는다
            if (attached === entry) await detach();
            return;
        }
        void captureNow(page);
    }

    /** 지금 탭에 붙어 있는지 보고, 바뀌었으면 옮겨 붙는다(한 번에 하나) */
    function retarget() {
        if (retargeting) return retargeting;
        const run = (async () => {
            let page = null;
            try { page = currentPage(); } catch { page = null; }
            if (attached && attached.page === page && !page?.isClosed?.()) return;
            await detach();
            if (page && subscribers.size > 0) await attach(page);
        })();
        // 표시는 대입한 뒤에 푼다 — 탭이 그대로면 본문이 기다림 없이 끝나, 안에서 풀면 대입이 끝난 약속으로 다시 묶어
        // 그 뒤의 확인(탭 바뀜·다시 구독)이 모두 아무것도 하지 않았다
        const tracked = run.catch(() => {}).finally(() => { if (retargeting === tracked) retargeting = null; });
        retargeting = tracked;
        return tracked;
    }

    function start() {
        if (watch) return;
        watch = timers.setInterval(() => { void retarget(); }, retargetMs);
        void retarget();
    }

    async function stop() {
        if (watch) timers.clearInterval(watch);
        watch = null;
        if (flushTimer) timers.clearTimeout(flushTimer);
        flushTimer = null;
        pending = null;
        if (retargeting) await retargeting.catch(() => {});
        await detach();
    }

    return {
        /** send(frame) 를 구독한다 — 해제 함수를 돌려준다. 가장 최근 화면이 있으면 바로 한 장 보낸다 */
        subscribe(send) {
            subscribers.add(send);
            if (subscribers.size === 1) start();
            else {
                if (last) { try { send(last); } catch { /* 무시 */ } }
                if (attached) void captureNow(attached.page);
            }
            return () => {
                if (!subscribers.delete(send)) return;
                if (subscribers.size === 0) { last = null; void stop(); }
            };
        },
        /**
         * 지금 화면을 한 장 다시 보낸다 — 세대·사용자 제어가 바뀌었을 때(넘겨받기·돌려주기). 화면이 다시 그려지지 않으면
         * screencast 가 프레임을 주지 않아, 받는 쪽은 바뀐 꼬리표의 화면을 받지 못한다.
         */
        refresh() {
            if (attached && subscribers.size > 0) void captureNow(attached.page);
        },
        /** 시험·상태용 */
        get subscriberCount() { return subscribers.size; },
        retarget,
        stop,
    };
}

/**
 * 줄 단위 JSON 쓰기 — 받는 쪽이 느리면(write 가 false) 다음 drain 까지 가장 최근 프레임 하나만 남긴다.
 * 프레임이 아닌 줄(hello·ping)은 버리지 않는다.
 * @param {{ write: (chunk: string) => boolean, on: (ev: string, fn: () => void) => any }} out
 */
export function createNdjsonWriter(out) {
    let blocked = false;
    let frame = null;
    const queue = [];
    let closed = false;
    function flush() {
        while (!blocked && !closed) {
            const next = queue.length > 0 ? queue.shift() : frame;
            if (!next) return;
            if (next === frame) frame = null;
            blocked = !out.write(`${JSON.stringify(next)}\n`);
        }
    }
    out.on('drain', () => { blocked = false; flush(); });
    return {
        write(obj) {
            if (closed) return;
            if (obj?.type === 'frame') frame = obj; else queue.push(obj);
            flush();
        },
        close() { closed = true; frame = null; queue.length = 0; },
        get blocked() { return blocked; },
    };
}
