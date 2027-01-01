/**
 * 진짜 PC 와 잇는 시험의 폰·중계 쪽. 진짜 중계를 이 컴퓨터의 임시 포트에 열고, 폰 화면의 `Link` 가 PC 의 QR 로 짝짓는다.
 * 첫 물음은 허락하고 둘째부터는 거절하며, 잠기면 푼다. 2분이 지나거나 할 일이 끝나면 닫는다.
 * 기록에는 열쇠·방의 값을 적지 않는다: 오간 것의 종류와 길이, 화면에 보이는 글만.
 */
import { randomBytes } from 'node:crypto';
import { PhoneSession } from '@/lib/remote/session';
import { Link, type Note, type State } from '../../apps/web/app/remote/link';
import { dial } from '../../apps/web/app/remote/relay';
import { Authenticator } from './remote-authenticator';
import { add, clean, FILES, put, type RelayFile, wait } from './remote-cross-files';
import { FakeStore } from './remote-desk';
import { browserSocket, openRelay } from './remote-real-relay';

const LIMIT_MS = Number(process.env.OMK_CROSS_MS) || 120_000;
/** PC 가 떠난 뒤 돌아오기를 기다리는 때 */
const GONE_MS = 10_000;
const SITE = process.env.OMK_CROSS_SITE || 'https://desk.example';

const began = performance.now();
const log = (what: string, more: object = {}) => add('phone.log', `${JSON.stringify({ ms: Math.round(performance.now() - began), what, ...more })}\n`);

/** 푼 것과 보낸 것의 종류. 라이브러리의 안쪽을 지켜보기만 한다 */
function watch(): void {
    const about = (m: { kind: string; id?: number }, value?: unknown) =>
        ({ kind: m.kind, ...(m.id === undefined ? {} : { id: m.id }), ...(m.kind === 'json' ? { type: (value as { type?: unknown } | null)?.type } : {}) });
    const { hear, tell } = PhoneSession.prototype;
    PhoneSession.prototype.hear = async function (data) {
        const m = await hear.call(this, data);
        log('heard', { ...about(m, m.kind === 'json' ? m.value : null), bytes: data.length });
        return m;
    };
    PhoneSession.prototype.tell = async function (m) {
        const sealed = await tell.call(this, m);
        log('told', { ...about(m, m.kind === 'json' ? JSON.parse(m.text) : null), bytes: sealed.length });
        return sealed;
    };
}

async function main(): Promise<void> {
    clean(FILES);
    const key = `omk_live_${randomBytes(24).toString('hex')}`;
    const { base, close } = await openRelay(key);
    globalThis.WebSocket = browserSocket(base) as typeof WebSocket;
    watch();

    const seen = { paired: false, allowed: 0, denied: 0, unlocked: 0 };
    let over = '';
    let gone: NodeJS.Timeout | undefined;
    const isDone = () => seen.paired && seen.allowed > 0 && seen.denied > 0;
    const limit = setTimeout(() => { over ||= 'limit'; }, LIMIT_MS);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { over ||= signal; });

    const store = new FakeStore();
    const link = new Link({ dial, store, passkey: new Authenticator(SITE), missing: () => null, host: () => new URL(SITE).hostname });
    let last = '';
    /** 사람이 할 일. 화면이 바뀔 때마다 부른다 */
    const act = (s: State): void => {
        if (s.at === 'pairing' && s.step === 'digits' && s.digits) put('digits.txt', s.digits);
        if (s.at === 'pairing' && s.step === 'enroll') void link.enroll();
        if (s.at === 'locked' && s.step === 'ask') void link.unlock();
        if (s.at === 'failed' || s.at === 'repair' || s.at === 'unsupported') over ||= `${s.at}: ${s.why}`;
        if (s.at !== 'open') return;
        if (s.isNew) { seen.paired = true; link.seen(); return; }
        if (s.card?.step === 'drawing') void link.drawn(s.card.ask, () => true);
        if (s.card?.step === 'open') void (seen.allowed === 0 ? link.approve(s.card.ask) : link.deny(s.card.ask));
    };
    let before: State = link.get();
    let note: Note | null = null;
    link.subscribe(() => {
        const s = link.get();
        if (s.at === 'open' && before.at === 'locked') seen.unlocked += 1;
        if (s.at === 'open' && s.note && s.note !== note) {
            note = s.note; // 잠겼다 풀려도 같은 것이 남아 있다
            if (note.how !== 'unsure') seen[note.how] += 1;
        }
        before = s;
        // 보이는 글만. 물음의 원문과 한 번 쓰는 값, 숫자는 빼고 적는다
        const shown = JSON.stringify(s, (name, value: unknown) => (name === 'ask' || name === 'digits' ? undefined : value));
        if (shown !== last) log('screen', JSON.parse(shown) as object);
        last = shown;
        clearTimeout(gone);
        if (s.at === 'off') gone = setTimeout(() => { over ||= 'PC 가 떠남'; }, GONE_MS);
        // 알리는 동안에 상태를 또 바꾸지 않는다
        queueMicrotask(() => { if (!over && link.get() === s) act(s); });
    });

    const at: RelayFile = { url: `ws://${base}/api/remote/ws`, key, site: SITE };
    put('relay.json', `${JSON.stringify(at)}\n`);
    log('ready');
    console.log(`중계를 열었다. PC 의 qr.txt 를 기다린다(${LIMIT_MS / 1000}초까지)`);
    try {
        const qr = await wait('qr.txt', () => over !== '');
        if (qr) await link.open(qr.slice(qr.indexOf('#') + 1));
        while (!over) await new Promise((go) => setTimeout(go, 50));
    } finally {
        clearTimeout(limit);
        clearTimeout(gone);
        link.close();
        await close();
        clean(['relay.json', 'qr.txt', 'digits.txt']);
        log('end', { ok: isDone(), why: over, ...seen });
    }
    console.log(JSON.stringify({ ok: isDone(), why: over, ...seen }));
    process.exitCode = isDone() ? 0 : 1;
}

main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
});
