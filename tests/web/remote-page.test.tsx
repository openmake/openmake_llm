/**
 * 폰 화면(apps/web/app/remote) — 그린 것과 그 얇은 층. 진짜 시계로 돌고, 물음 하나의 단추는 0.7초 뒤에 열린다.
 */
import { mount } from './install-harness';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { NextIntlClientProvider } from 'next-intl';
import React, { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { FRAME_MAX, makeIdentity } from '@/lib/remote';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';
import { TIMES } from '../../apps/web/app/remote/link';
import { missing, passkey } from '../../apps/web/app/remote/passkey';
import { dial } from '../../apps/web/app/remote/relay';
import { store } from '../../apps/web/app/remote/store';
import { RemoteViewer } from '../../apps/web/app/remote/viewer';
import { commandAsk, FakeDesk, FakePasskey, FakeStore, fill, hex } from './remote-desk';

const ROOM = fill(16, 7);
/** 화면의 칸. 카드의 자리와 높이를 시험이 정하고, `move` 가 구른 것을 알린다 */
class Port {
    static height = 600;
    static card = { top: 0, height: 300 };
    private static all = new Set<Port>();
    private readonly seen = new Set<Element>();
    constructor(private readonly on: (e: unknown[]) => void) { Port.all.add(this); }
    observe(el: Element): void {
        this.seen.add(el);
        setImmediate(() => {
            if (!this.seen.has(el)) return;
            const { top, height } = Port.card;
            const [from, to] = [Math.max(0, top), Math.min(Port.height, top + height)];
            const isIntersecting = to > from;
            this.on([{ isIntersecting, boundingClientRect: { top, height }, intersectionRect: isIntersecting ? { top: from, bottom: to, height: to - from } : { top: 0, bottom: 0, height: 0 } }]);
        });
    }
    unobserve(el: Element): void { this.seen.delete(el); }
    disconnect(): void { this.seen.clear(); Port.all.delete(this); }
    static get watching(): number { return Port.all.size; }
    static reset(): void { Port.card = { top: 0, height: 300 }; Port.all.clear(); }
}
const LINES = readFileSync('tests/web/remote-talk/from-desk.jsonl', 'utf8').trimEnd().split('\n');

async function show(t: TestContext, { hash, isPaired = true, text = ko, isStrict = false, onWindow }: {
    hash?: (desk: FakeDesk) => Promise<string>; isPaired?: boolean; text?: typeof ko; isStrict?: boolean; onWindow?: (w: Window & typeof globalThis) => void;
} = {}) {
    const desk = await FakeDesk.make();
    const kept = new FakeStore();
    const key = new FakePasskey();
    if (isPaired) kept.keep(await makeIdentity(), desk, ROOM);
    desk.first = desk.ready;
    const said = hash ? `#${await hash(desk)}` : '';
    const g = globalThis as unknown as Record<string, unknown>;
    Port.reset();
    g.IntersectionObserver = Port;
    const ui = <RemoteViewer deps={{ dial: desk.dial, store: kept, passkey: key, missing: () => null, host: () => 'omk.example.com' }} />;
    const v = await mount(isStrict ? <div id="strict" /> : ui, {}, {
        messages: { remote: text.remote }, locale: text === ko ? 'ko' : 'en', url: `https://omk.example.com/remote${said}`,
        beforeRender: (w) => { Object.assign(g, { location: w.location, history: w.history }); onWindow?.(w as unknown as Window & typeof globalThis); },
    });
    // 효과를 두 번 도는 것은 뿌리에 둔 StrictMode 뿐이다. Next 의 개발 서버가 그렇다
    const root = isStrict ? createRoot(v.window.document.getElementById('strict')!) : null;
    await act(async () => root?.render(
        <StrictMode><NextIntlClientProvider locale="ko" messages={{ remote: text.remote }} timeZone="Asia/Seoul">{ui}</NextIntlClientProvider></StrictMode>,
    ));
    t.after(async () => {
        await act(async () => root?.unmount());
        await v.cleanup();
        assert.deepEqual(v.calls, []); // 계정 API 를 부르지 않는다
        assert.deepEqual(v.intlErrors, []);
        delete g.location;
        delete g.history;
        assert.equal(Port.watching, 0);
        delete g.IntersectionObserver;
    });
    const doc = v.window.document;
    const scroll = async (top: number) => {
        Port.card = { ...Port.card, top };
        doc.querySelector('.body')!.dispatchEvent(new v.window.Event('scroll'));
        await v.settle(60);
    };
    const look = async (visibilityState: 'visible' | 'hidden') => {
        Object.defineProperty(doc, 'visibilityState', { value: visibilityState, configurable: true });
        doc.dispatchEvent(new v.window.Event('visibilitychange'));
        await v.settle(60);
    };
    return { desk, kept, key, v, scroll, look };
}

test('화면: 주소의 # 뒤를 바로 지우고, 두 번 도는 효과에서도 QR 을 한 번만 쓴다', async (t) => {
    const { v, desk } = await show(t, { isPaired: false, isStrict: true, hash: (d) => { d.first = null; return d.qr(ROOM, fill(32, 3)); } });
    assert.equal(v.window.location.href, 'https://omk.example.com/remote');
    assert.equal(v.window.history.length, 1);
    await v.until(() => /\d{6}/.test(v.text()), '여섯 자리');
    await v.until(() => desk.digits !== '', 'PC 가 맺음');
    assert.ok(v.text().includes(desk.digits));
    assert.ok(!v.text().includes(ko.remote.pairedT));
    assert.equal(desk.dialed.length, 1);
    await desk.enroll();
    await v.until(() => v.text().includes(ko.remote.enrollT), '등록');
    assert.ok(!v.text().includes(desk.digits));
    await v.click(v.button(ko.remote.enrollOk));
    await v.until(() => desk.of('enrolled').length === 1, '등록함');
    const room = fill(16, 8);
    desk.seats.set(hex(room), undefined);
    desk.first = desk.ready;
    await desk.paired(room);
    await v.until(() => v.text().includes(ko.remote.pairedT), '짝지음');
    await v.click(v.button(ko.remote.goNow));
    assert.ok(v.text().includes(ko.remote.nowCap));
});

test('화면: 물음을 모두 그린 뒤에 그렸다고 하고, 단추는 그 뒤에 열리며, 답을 들은 뒤에야 허락했다고 한다', async (t) => {
    const { v, desk } = await show(t);
    await v.until(() => v.text().includes(ko.remote.linked), '이어짐');
    const evil = '<img src=x onerror=alert(1)>';
    const doc = v.window.document;
    /** n 번째로 그렸다고 한 그때 화면에 있던 것 */
    const drawn = async (n: number, ask: Awaited<ReturnType<FakeDesk['ask']>>, wanted: string[]) => {
        let there = '';
        await v.until(() => {
            if (desk.of('drawn').length < n) return false;
            there ||= doc.querySelector('.ask')?.textContent ?? '';
            return true;
        }, '그림');
        desk.drew(desk.of('drawn')[n - 1], ask);
        for (const w of wanted) assert.ok(there.includes(w), w);
        assert.equal(v.button(ko.remote.allow).disabled, true);
    };
    const edit = await desk.ask(commandAsk(1, '', {
        title: '파일을 고치려고 합니다', command: null,
        detail: { notes: ['먼저 읽을 것'], lines: ['파일: a.ts'], blocks: [{ mark: 'add', text: `+ ${evil}` }, { mark: 'odd', text: '모르는 꼴' }, { mark: 'same', text: '· 그대로' }] },
    }));
    await drawn(1, edit, ['파일을 고치려고 합니다', '먼저 읽을 것', '파일: a.ts', `+ ${evil}`, '[odd] 모르는 꼴', '· 그대로']);
    assert.ok(!doc.querySelector('.ask')?.textContent?.includes('[same]'));
    const ask = await desk.ask(commandAsk(1, `ls ${evil}`, {
        title: '명령', body: '몸글',
        command: { text: `ls ${evil}`, notes: ['여러 줄'], skill: 'skill: run.sh', folder: '/work/omk', sandbox: true, sandboxNote: '네트워크 없음' },
    }));
    await drawn(2, ask, ['명령', '몸글', evil, '여러 줄', 'skill: run.sh', '/work/omk', ko.remote.sandboxOn, '네트워크 없음']);
    assert.ok(doc.querySelector('.ask img') === null);
    await v.until(() => !v.button(ko.remote.allow).disabled, '단추');
    await v.click(v.button(ko.remote.allow));
    await v.until(() => desk.of('approve').length === 1, '보냄');
    await desk.approved(desk.of('approve')[0], ask);
    assert.ok(v.text().includes(ko.remote.sent));
    assert.ok(!v.text().includes('허용했습니다') && !v.text().includes(ko.remote.note.allowedCommand));
    await desk.result(ask, true);
    await v.until(() => v.text().includes(ko.remote.note.allowedCommand), '허락됨');
    assert.equal(doc.querySelectorAll('.ask .btn').length, 0);
});

test('화면: 그렸다는 말은 그린 것이 나간 뒤, 두 번째 그리기 차례에 한다', async (t) => {
    const frames: (() => void)[] = [];
    const { v, desk } = await show(t, { onWindow: () => Object.assign(globalThis, { requestAnimationFrame: (f: () => void) => frames.push(f) }) });
    await v.until(() => v.text().includes(ko.remote.linked), '이어짐');
    await desk.ask(commandAsk(1, 'ls'));
    await v.until(() => v.text().includes(ko.remote.askCap), '물음');
    for (const n of [1, 2]) {
        await v.settle(20);
        assert.equal(desk.of('drawn').length, 0, `${n}번째 앞`);
        assert.equal(frames.length, n);
        frames[n - 1]();
    }
    await v.until(() => desk.of('drawn').length === 1, '그림');
});

test('화면: 카드가 화면 밖에 있으면 그렸다고 하지 않고, 들어오면 그때부터 센다', async (t) => {
    const { v, desk, scroll } = await show(t);
    await v.until(() => v.text().includes(ko.remote.linked), '이어짐');
    Port.card = { top: 700, height: 300 };
    await desk.ask(commandAsk(1, 'ls'));
    await v.until(() => v.text().includes(ko.remote.askCap), '물음');
    await v.settle(900);
    await scroll(400); // 아래가 잘린다
    assert.equal(desk.of('drawn').length, 0);
    assert.equal(v.button(ko.remote.allow).disabled, true);
    await scroll(300);
    await v.until(() => desk.of('drawn').length === 1, '그림');
    assert.equal(v.button(ko.remote.allow).disabled, true);
    await v.until(() => !v.button(ko.remote.allow).disabled, '단추');
});

test('화면: 화면보다 긴 카드는 위에서 아래까지 이어서 보아야 그렸다고 한다', async (t) => {
    const { v, desk, scroll } = await show(t);
    await v.until(() => v.text().includes(ko.remote.linked), '이어짐');
    Port.card = { top: 0, height: 2_000 };
    await desk.ask(commandAsk(1, 'ls'));
    await v.until(() => v.text().includes(ko.remote.askCap), '물음');
    await scroll(-1_400); // 가운데를 건너뛰고 맨 아래로
    assert.equal(desk.of('drawn').length, 0);
    for (const top of [-500, -1_000]) await scroll(top);
    assert.equal(desk.of('drawn').length, 0);
    await scroll(-1_400);
    await v.until(() => desk.of('drawn').length === 1, '그림');
});

for (const [how, hint] of [['거부', ko.remote.refusedAsk], ['시간이 지남', ko.remote.unsureAsk]] as const) {
    test(`화면: 앞 물음이 끝난 채(${how}) 둘이 남았다가 그것만 사라지면, 다음 물음을 처음부터 그리고 본다`, async (t) => {
        const times = TIMES as { RESULT: number };
        const { RESULT } = times;
        t.after(() => { times.RESULT = RESULT; });
        if (how === '시간이 지남') times.RESULT = 50;
        const { v, desk, scroll } = await show(t);
        await v.until(() => v.text().includes(ko.remote.linked), '이어짐');
        const first = await desk.ask(commandAsk(1, 'first', { title: '앞 물음' }));
        const second = await desk.ask(commandAsk(2, 'second', { title: '다음 물음' }));
        await v.until(() => v.text().includes('앞 물음') && !v.button(ko.remote.allow).disabled, '단추');
        await v.click(v.button(ko.remote.reject));
        await v.until(() => desk.of('deny').length === 1, '보냄');
        if (how === '거부') await desk.result(first, false);
        await v.until(() => v.text().includes(hint), how);
        assert.ok(!v.text().includes('다음 물음'));
        assert.equal(v.window.document.querySelectorAll('.ask .btn').length, 0);
        Port.card = { top: 0, height: 2_000 }; // 다음 물음은 화면보다 길다
        await desk.now({ asks: [2] });
        await v.until(() => v.text().includes('다음 물음'), '다음 물음');
        // 결과를 모르는 앞 물음은 알림으로 남지만, 답할 카드에는 다음 물음만 있다
        const card = v.window.document.querySelector(`.ask[aria-label="${ko.remote.askCap}"]`)!.textContent!;
        for (const s of ['앞 물음', hint]) assert.ok(!card.includes(s), s);
        await v.settle(900);
        // 앞 물음을 다 본 것은 세지 않는다
        assert.deepEqual(desk.of('drawn').map((h) => h.id), [1]);
        assert.equal(v.button(ko.remote.allow).disabled, true);
        for (const top of [-500, -1_000, -1_400]) await scroll(top);
        await v.until(() => desk.of('drawn').length === 2, '그림');
        desk.drew(desk.of('drawn')[1], second);
        assert.equal(v.button(ko.remote.allow).disabled, true);
        await v.until(() => !v.button(ko.remote.allow).disabled, '단추');
        assert.equal(desk.of('deny').length, 1);
    });
}

test('화면: 문서가 가려져 있으면 그렸다고 하지 않고, 다시 보이면 처음부터 본다', async (t) => {
    const frames: (() => void)[] = [];
    const { v, desk, look, scroll } = await show(t, { onWindow: () => Object.assign(globalThis, { requestAnimationFrame: (f: () => void) => frames.push(f) }) });
    await v.until(() => v.text().includes(ko.remote.linked), '이어짐');
    await look('hidden');
    await desk.ask(commandAsk(1, 'ls'));
    await v.until(() => v.text().includes(ko.remote.askCap), '물음');
    await v.settle(60);
    assert.equal(frames.length, 0);
    await look('visible');
    assert.equal(frames.length, 1);
    frames[0]();
    // 그림이 나가기 전에 가려졌다. 남은 차례가 돌아도 보내지 않는다
    Object.defineProperty(v.window.document, 'visibilityState', { value: 'hidden', configurable: true });
    frames[1]();
    await v.settle(60);
    assert.equal(desk.of('drawn').length, 0);
    // 다 보였지만 그림이 나가기 전에 화면 밖으로 밀렸다
    await look('visible');
    const pushed = frames.length;
    await scroll(700);
    for (let i = pushed - 1; i < frames.length; i++) frames[i]();
    await v.settle(60);
    assert.equal(desk.of('drawn').length, 0);
    // 긴 카드의 위쪽만 보고 가렸다가 아래쪽에서 다시 열면, 위쪽부터 다시 본다
    Port.card = { top: 0, height: 1_000 };
    await look('visible');
    const before = frames.length;
    await look('hidden');
    Port.card = { top: -400, height: 1_000 };
    await look('visible');
    assert.equal(frames.length, before);
    await scroll(0);
    await scroll(-400);
    assert.equal(frames.length, before + 1);
    frames[before]();
    frames[before + 1]();
    await v.until(() => desk.of('drawn').length === 1, '그림');
});

test('화면: 짝짓는 동안 이 화면을 서버가 내준다는 것을 알린다', async (t) => {
    const pairing = await show(t, { isPaired: false, hash: (d) => { d.first = null; return d.qr(ROOM, fill(32, 3)); } });
    await pairing.v.until(() => /\d{6}/.test(pairing.v.text()), '여섯 자리');
    assert.ok(pairing.v.text().includes(ko.remote.trust));
    await pairing.v.until(() => pairing.desk.digits !== '', 'PC 가 맺음'); // 폰의 숫자가 PC 보다 먼저 보인다
    await pairing.desk.enroll();
    await pairing.v.until(() => pairing.v.text().includes(ko.remote.enrollT), '등록');
    assert.ok(pairing.v.text().includes(ko.remote.trust));
});

test('화면: 결과를 들은 물음도 잠기면 사라진다', async (t) => {
    const { v, desk } = await show(t);
    await v.until(() => v.text().includes(ko.remote.linked), '이어짐');
    const ask = await desk.ask(commandAsk(1, 'ls', { title: '이 물음의 제목' }));
    await v.until(() => v.text().includes(ko.remote.askCap) && !v.button(ko.remote.allow).disabled, '단추');
    await v.click(v.button(ko.remote.allow));
    await v.until(() => desk.of('approve').length === 1, '보냄');
    await desk.result(ask, true);
    await v.until(() => v.text().includes(ko.remote.note.allowedCommand), '허락됨');
    assert.ok(v.text().includes('이 물음의 제목'));
    await desk.locked();
    await v.until(() => v.text().includes(ko.remote.relockT), '잠김');
    for (const s of ['이 물음의 제목', ko.remote.note.allowedCommand]) assert.ok(!v.text().includes(s), s);
});

test('화면: PC 에서만 답하는 물음에는 단추가 없고, 대화의 조각을 모두 글자로 그린다', async (t) => {
    const { v, desk } = await show(t);
    await v.until(() => v.text().includes(ko.remote.linked), '이어짐');
    await desk.json(LINES[1]);
    await v.until(() => v.text().includes('무엇을 할지 고르세요'), 'PC 에서만');
    assert.ok(v.text().includes(ko.remote.pcOnlyT));
    assert.ok(v.text().includes('2개'));
    assert.equal(v.window.document.querySelectorAll('button').length, 0);
    await desk.json(LINES[4]);
    await v.until(() => v.text().includes('테스트를 고쳐 줘'), '대화');
    for (const s of ['omk', '고쳤습니다', 'const a = 1;', '넘친 줄', 'src/new.ts', '그 뒤에 바뀜', 'timeout', ko.remote.long, ko.remote.held.stopped, ko.remote.writing]) {
        assert.ok(v.text().includes(s), s);
    }
    const row = [...v.window.document.querySelectorAll('.row > button')].find((b) => b.textContent!.includes('npm test'))!;
    await v.click(row);
    assert.ok(v.text().includes('1 failed'));
    assert.ok(v.text().includes('42.0초'));
    await v.click(v.button(ko.remote.stop));
    await v.until(() => desk.of('json').some((h) => (h.json as { type: string }).type === 'stop'), '멈춤');
});

test('화면: PC 에서만 답하는 물음은 목록을 되풀이해 받아도 쌓이지 않고, 번호가 겹친 목록은 그리지 않는다', async (t) => {
    const { v, desk } = await show(t);
    await v.until(() => v.text().includes(ko.remote.linked), '이어짐');
    const now = { ...JSON.parse(LINES[1]), asks: [] };
    const rows = () => [...v.window.document.querySelectorAll('.pconly pre')].map((e) => e.textContent);
    const list = (...ids: number[]) => desk.json(JSON.stringify({ ...now, deskOnly: ids.map((id) => ({ id, title: `물음 ${id}` })) }));
    for (let i = 0; i < 4; i += 1) {
        await list(1, 2);
        await v.until(() => rows().join() === '물음 1,물음 2', '첫 목록');
        await list(3);
        await v.until(() => rows().join() === '물음 3', '둘째 목록');
    }
    await list(4, 4);
    await v.until(() => desk.closes.length === 1, '끊음');
    assert.deepEqual(rows(), []);
});

test('화면: 잠기거나 끊기면 대화가 남지 않고, 영어로도 모두 그려진다', async (t) => {
    const { v, desk } = await show(t, { text: en as typeof ko });
    await v.until(() => v.text().includes(en.remote.linked), 'linked');
    await desk.json(LINES[1]);
    await desk.json(LINES[4]);
    await v.until(() => v.text().includes('테스트를 고쳐 줘'), 'talk');
    await desk.locked();
    await v.until(() => v.text().includes(en.remote.relockT), 'locked');
    assert.ok(!v.text().includes('테스트를 고쳐 줘'));
    await v.click(v.button(en.remote.relockOk));
    await v.until(() => desk.of('unlock').length === 1, 'unlock');
    desk.drop(4409);
    await v.until(() => v.text().includes(en.remote.off.elsewhere), 'off');
    await v.click(v.button(en.remote.reconnect));
    await v.until(() => v.text().includes(en.remote.linked), 'again');
});

test('글: 한국어와 영어의 항목이 같다', () => {
    const keys = (x: object, at = ''): string[] => Object.entries(x).flatMap(([k, y]) => (typeof y === 'object' ? keys(y as object, `${at}${k}.`) : [`${at}${k}`]));
    assert.deepEqual(keys(ko.remote), keys(en.remote));
});

// ── 얇은 층 ──

function swap(t: TestContext, over: Record<string, unknown>) {
    for (const [name, value] of Object.entries(over)) {
        const before = Object.getOwnPropertyDescriptor(globalThis, name);
        Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
        t.after(() => { if (before) Object.defineProperty(globalThis, name, before); else Reflect.deleteProperty(globalThis, name); });
    }
}

test('소켓: 방의 값은 주소가 아니라 첫 묶음으로 가고, 틀린 묶음과 글에는 까닭 없이 4000 으로 닫는다', (t) => {
    const made: FakeSocket[] = [];
    class FakeSocket {
        OPEN = 1; readyState = 1; binaryType = ''; sent: string[] = []; closed: unknown[] = [];
        onopen = () => undefined; onclose = (_: object) => undefined; onmessage = (_: object) => undefined;
        constructor(readonly url: string, ...rest: unknown[]) { assert.deepEqual(rest, []); made.push(this); }
        send(b: Uint8Array) { this.sent.push(hex(b)); }
        close(...why: unknown[]) { this.closed.push(why); }
    }
    swap(t, { WebSocket: FakeSocket, location: { protocol: 'https:', host: 'omk.example.com' } });
    const begin = () => {
        const heard: unknown[] = [];
        const line = dial(fill(16, 7), { peer: (x) => heard.push(x), frame: (x) => heard.push(hex(x)), closed: (x) => heard.push(x) });
        const ws = made.at(-1)!;
        ws.onopen();
        return { heard, line, ws, say: (b: number[] | string) => ws.onmessage({ data: typeof b === 'string' ? b : new Uint8Array(b).buffer }) };
    };
    const a = begin();
    assert.equal(a.ws.url, 'wss://omk.example.com/api/remote/ws');
    assert.equal(a.ws.binaryType, 'arraybuffer');
    assert.deepEqual(a.ws.sent, [`018000000010${'07'.repeat(16)}`]);
    a.say([1, 0x81, 0, 0, 0, 1, 1]);
    a.say([1, 0x10, 0, 0, 0, 1, 9]);
    a.say([1, 0x81, 0, 0, 0, 1, 0]);
    a.ws.onclose({ code: 4404 });
    a.ws.onclose({ code: 1006 });
    a.say([1, 0x10, 0, 0, 0, 1, 9]);
    assert.deepEqual(a.heard, [true, '01100000000109', false, 4404]);
    for (const bad of ['{}', [1, 0x10], [2, 0x10, 0, 0, 0, 1, 9], [1, 0x81, 0, 0, 0, 1, 2], [1, 0x81, 0, 0, 0, 2, 1, 1],
        [1, 0x10, ...new Uint8Array(FRAME_MAX - 1)]]) {
        const b = begin();
        b.say(bad);
        assert.deepEqual([b.heard, b.ws.closed], [[4000], [[4000, '']]], String(bad).slice(0, 40));
    }
    const c = begin();
    c.line.close();
    c.line.send(fill(1, 1));
    c.ws.onclose({ code: 4000 });
    assert.deepEqual([c.heard, c.ws.closed, c.ws.sent.length], [[], [[4000, '']], 1]);
});

test('화면: 열기 바로 앞에 주소가 QR 로 바뀌면 그것으로 한 번만 연다', async (t) => {
    let qr = '';
    const { v } = await show(t, {
        isPaired: false,
        hash: async (d) => { d.first = null; qr = await d.qr(ROOM, fill(32, 3)); return ''; },
        onWindow: (w) => {
            const real = w.addEventListener.bind(w);
            w.addEventListener = ((name: string, ...rest: [EventListener]) => {
                real(name, ...rest);
                if (name !== 'hashchange') return;
                // 듣기 시작한 바로 그 박자다. 여는 것은 아직이다
                queueMicrotask(() => { w.location.hash = qr; w.dispatchEvent(new w.Event('hashchange')); });
            }) as typeof w.addEventListener;
        },
    });
    await v.until(() => v.window.document.querySelector('.digits') !== null, '숫자');
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(v.window.document.querySelector('.digits'));
    assert.equal(v.window.location.hash, '');
});

test('적기: 다 적힌 뒤에 끝나고, 온전하지 않은 것은 없는 것과 같다', async (t) => {
    const kept = new Map<string, unknown>();
    let isFull = false;
    const ask = <T,>(result: T) => {
        const r = { result, error: null, onsuccess: null as null | (() => void) };
        queueMicrotask(() => r.onsuccess?.());
        return r;
    };
    swap(t, { indexedDB: { open: () => ask({
        close: () => undefined,
        transaction: () => {
            const tx = {
                error: new Error('꽉 참'), oncomplete: null as null | (() => void), onabort: null as null | (() => void),
                objectStore: () => ({
                    get: (k: string) => ask(kept.get(k)), delete: (k: string) => ask(kept.delete(k)),
                    put: (v: unknown, k: string) => { if (!isFull) kept.set(k, v); return ask(k); },
                }),
            };
            setImmediate(() => (isFull ? tx.onabort?.() : tx.oncomplete?.()));
            return tx;
        },
    }) } });
    const pair = { identity: await makeIdentity(), desk: fill(65, 4), credential: fill(20, 1), room: ROOM };
    assert.equal(await store.load(), null);
    await store.save(pair);
    assert.deepEqual(await store.load(), pair);
    assert.equal(pair.identity.secret.extractable, false);
    for (const bad of [{ ...pair, room: fill(15, 1) }, { ...pair, identity: undefined }, { ...pair, desk: 'x' }]) {
        kept.set('now', bad);
        assert.equal(await store.load(), null);
    }
    await store.save(pair);
    await store.clear(fill(16, 1));
    assert.deepEqual(await store.load(), pair); // 그 뒤에 적은 다른 짝은 지우지 않는다
    await store.clear(ROOM);
    assert.equal(kept.size, 0);
    await store.clear(ROOM);
    isFull = true;
    await assert.rejects(store.save(pair));
});

test('패스키: 받은 바이트를 그대로 넘기고, 함수가 있는지와 주소로 쓸 수 있는지를 가른다', async (t) => {
    const buf = (x: number) => fill(3, x).buffer;
    const fn = () => undefined;
    class Attestation { getAuthenticatorData() { return buf(2); } }
    const credentials = {
        create: async () => ({ rawId: buf(1), response: Object.assign(new Attestation(), { clientDataJSON: buf(3) }) }),
        get: async () => ({ rawId: buf(1), response: { authenticatorData: buf(2), clientDataJSON: buf(3), signature: buf(4), userHandle: null } }),
    };
    const at = { hostname: 'omk.example.com' };
    swap(t, {
        window: { isSecureContext: true }, location: at, navigator: { credentials }, indexedDB: { open: fn }, WebSocket: fn,
        PublicKeyCredential: { isUserVerifyingPlatformAuthenticatorAvailable: async () => true }, AuthenticatorAttestationResponse: Attestation,
    });
    const { signal } = new AbortController();
    assert.deepEqual(await passkey.create({} as never, signal), { credential: fill(3, 1), auth: fill(3, 2), client: fill(3, 3) });
    assert.deepEqual(await passkey.get({} as never, signal), { credential: fill(3, 1), auth: fill(3, 2), client: fill(3, 3), signature: fill(3, 4), user: fill(0, 0) });
    assert.equal(missing(), null);
    for (const host of ['10.0.0.2', '[::1]']) { at.hostname = host; assert.equal(missing(), 'address', host); }
    at.hostname = 'localhost';
    assert.equal(missing(), null);
    swap(t, { AuthenticatorAttestationResponse: class {} });
    assert.equal(missing(), 'browser');
    swap(t, { window: { isSecureContext: false } });
    assert.equal(missing(), 'address');
});
