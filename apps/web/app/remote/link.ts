/**
 * 폰 화면의 상태 — 짝짓기, 다시 잇기, 잠김, 대화, 물음. 그리는 것은 viewer.tsx 이고, 여기에는 화면이 없다.
 *
 * 지키는 것(규격 2, 3.6, 5절):
 * - 새 방에서 PC 가 이 폰을 받아들일 때까지 "짝지었다"고 하지 않는다.
 * - `DRAWN` 은 물음이 정말 보였을 때만, 보내는 순간에도 보일 때만 보내고, 단추는 그 뒤에 연다.
 * - `RESULT` 를 듣기 전에는 허락되었다고 하지 않는다. 오지 않으면 PC 에서 확인하라고 한다.
 * - 잠기거나 끊기면 대화와 물음을 모두 놓는다.
 */
import {
  approveOptions, type Ask, enrollOptions, type Identity, makeIdentity, pair, type PairingQr, type PhoneSession,
  readQr, readShown, resume, type Shown, type ToDesk, type ToPhone, unlockOptions,
} from "@/lib/remote";
import { Connection, NO_DESK, type Over } from "./connection";
import type { Passkey } from "./passkey";
import type { Dial } from "./relay";
import { isSame } from "./same";
import type { Pair, Store } from "./store";
import { type FromDesk, join, type Kept, readTalk, type ToDeskTalk } from "./talk";

export const TIMES = {
  /** 맺은 때부터 기기 잠금을 등록해 새 방을 받을 때까지(규격 2.2) */
  PAIR: 120_000,
  /** 새 방을 받은 때부터 적었다고 말할 때까지(규격 2.2). 넘으면 PC 는 이 짝을 버린다 */
  SAVE: 30_000,
  /** 새 방이 없다는 답을 믿기까지(규격 2.2) */
  NEW_ROOM: 30_000,
  /** 그동안 다시 붙는 사이(규격 11.5). 잇달아 두 번 짝지어도 중계가 받는 한 주소 1분 30번 안이다 */
  NEW_ROOM_EVERY: 3_000,
  /** 맺은 뒤나 푼 뒤 PC 의 첫 말까지 */
  FIRST_WORD: 10_000,
  /** DRAWN 에서 단추까지. PC 는 받은 때부터 0.5초를 재므로 조금 더 기다린다 */
  ARM: 700,
  /** 답을 보낸 뒤 RESULT 까지 */
  RESULT: 15_000,
  /** 대화를 다시 읽는 사이. 중계는 방향마다 10초에 100개까지 나른다 */
  READ_EVERY: 500,
  RETRY_FIRST: 1_000,
  RETRY_MOST: 30_000,
} as const;

/** 함께 쥐는 물음의 수. 넘게 내는 PC 와는 잇지 않는다 */
export const ASKS_MOST = 64;

/** 저절로 다시 붙지 않는 번호: 자리를 잃음, 다른 계정의 방, 키나 계정이 끝남 */
const STAY_OFF: Record<number, "elsewhere" | "refused"> = { 4409: "elsewhere", 4403: "refused", 1008: "refused" };

export interface Card {
  readonly ask: Ask;
  readonly shown: Shown;
  /** 그리는 중 → 잠깐 잠김 → 답할 수 있음 → 기기 잠금을 확인하는 중 → 보냈음 → 받지 않음, 또는 답이 오지 않음 */
  readonly step: "drawing" | "armed" | "open" | "checking" | "sent" | "refused" | "unsure";
  /** 기기 잠금을 확인하지 못했다. 다시 누를 수 있다 */
  readonly isMissed: boolean;
}

/** 끝난 물음 하나의 결과 */
export interface Note {
  readonly how: "allowed" | "denied" | "unsure";
  /** 잠기면 제목은 놓으므로, 그 앞의 물음에는 없다 */
  readonly title: string | null;
  readonly isCommand: boolean;
}

export type State =
  | { at: "loading" | "joining" }
  | { at: "unsupported"; why: "browser" | "address" | "lock" | "store" }
  | { at: "pairing"; step: "joining" | "digits" | "enroll" | "enrolling" | "saving"; digits: string | null; isMissed: boolean }
  | { at: "failed"; why: "qr" | "late" | "other" | "broken" }
  /** 짝을 다시 지어야 한다: 열쇠가 없다, 그 PC 가 아니다, PC 에 새 방이 없다 */
  | { at: "repair"; why: "nokey" | "other" | "gone" }
  | { at: "off"; why: "lost" | "elsewhere" | "refused"; note: Note | null }
  | { at: "locked"; step: "ask" | "checking" | "sent"; isMissed: boolean }
  | {
      at: "open";
      /** 방금 짝지었다 */
      isNew: boolean;
      now: Extract<FromDesk, { type: "now" }> | null;
      talk: Kept | null;
      /** 열린 대화를 한 번은 읽었나 */
      isRead: boolean;
      isStopping: boolean;
      card: Card | null;
      /** 그 뒤에 기다리는 물음의 수 */
      more: number;
      /** 틀이 달라 여기서 그릴 수 없는 물음 */
      unreadable: number;
      note: Note | null;
    };
type Open = Extract<State, { at: "open" }>;

export interface Deps {
  readonly dial: Dial;
  readonly store: Store;
  readonly passkey: Passkey;
  readonly missing: () => "browser" | "address" | null;
  /** 패스키의 `rpId`. 서버의 호스트 이름 그대로 */
  readonly host: () => string;
}

type Checked<T> = { got: T } | "missed" | "stopped";

/**
 * 기기 잠금을 부르는 일 하나. 그만두면 늦게 온 답은 쓰지 않는다.
 * 답이 부른 쪽에 닿기까지도 한 박자가 있어서, 부른 쪽은 제가 쥔 것이 아직 그것인지 다시 본다.
 */
class Check {
  private readonly stopper = new AbortController();

  async run<T>(call: (signal: AbortSignal) => Promise<T>): Promise<Checked<T>> {
    const { signal } = this.stopper;
    try {
      const got = await call(signal);
      return signal.aborted ? "stopped" : { got };
    } catch {
      return signal.aborted ? "stopped" : "missed";
    }
  }

  stop(): void {
    this.stopper.abort();
  }
}

export class Link {
  private state: State = { at: "loading" };
  private readonly listeners = new Set<() => void>();
  private readonly clocks = new Map<string, ReturnType<typeof setTimeout>>();
  /** `open` 과 `close` 마다 오른다. 앞의 것이 기다리던 일은 버린다 */
  private turn = 0;

  private connection: Connection | null = null;
  private session: PhoneSession | null = null;
  private paired: Pair | null = null;
  /** 짝지은 뒤 새 방에서 아직 받아들여지지 않았다. 그때까지 해 볼 때 */
  private newUntil = 0;
  private tries = 0;
  /** 결과를 듣지 못한 답이 잠기기 앞에 있었다. 제목은 놓고 이것만 쥐었다가 풀린 뒤에 알린다 */
  private isOwed = false;
  private isHidden = false;
  /** `DRAWN` 을 보내는 중인 물음 */
  private telling: Ask | null = null;
  private check: Check | null = null;
  /** 등록, 풀기, 허락에 넣을 값. 누른 그 자리에서 부를 수 있게 미리 만든다 */
  private enrolling: { n: Uint8Array; options: PublicKeyCredentialCreationOptions; identity: Identity } | null = null;
  private unlocking: { n: Uint8Array; options: PublicKeyCredentialRequestOptions } | null = null;
  private credential: Uint8Array | null = null;
  /** 온 차례대로. 그릴 수 없는 것은 `card` 가 null */
  private readonly asks = new Map<number, { card: Card | null; options: PublicKeyCredentialRequestOptions }>();
  /** 답을 보내고 결과를 기다리는 물음 */
  private answered: { ask: Ask; isAllow: boolean } | null = null;
  private reading: { at: number; isWaiting: boolean; isStale: boolean } = { at: 0, isWaiting: false, isStale: false };

  constructor(private readonly deps: Deps) {}

  readonly get = (): State => this.state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** 화면이 열렸다. `fragment` 는 주소의 `#` 뒤에 있던 것이고, 있으면 짝짓기를 한다 */
  async open(fragment: string): Promise<void> {
    this.close();
    const { turn } = this;
    const isLate = () => turn !== this.turn;
    this.set({ at: "loading" });
    const why = this.deps.missing();
    if (why) return this.set({ at: "unsupported", why });
    if (fragment) return this.pair(fragment, isLate);
    try {
      const paired = await this.deps.store.load();
      if (isLate()) return;
      this.paired = paired;
    } catch {
      if (!isLate()) this.set({ at: "unsupported", why: "store" });
      return;
    }
    if (!this.paired) return this.set({ at: "repair", why: "nokey" });
    this.join();
  }

  /** 화면을 떠난다 */
  close(): void {
    this.turn++;
    this.hangUp();
    this.paired = null;
    this.newUntil = 0;
    this.tries = 0;
    this.isOwed = false;
  }

  /** 끊긴 것을 지금 다시 붙인다 */
  retry(): void {
    if (this.state.at !== "off") return;
    this.tries = 0;
    this.join();
  }

  /** 화면이 가려졌다. 단추가 열릴 때까지는 보이는 동안만 센다 */
  hide(): void {
    this.isHidden = true;
    this.stop("arm");
  }

  /** 화면이 다시 보인다. 저절로 다시 붙던 중이면 기다리지 않는다 */
  wake(): void {
    this.isHidden = false;
    const card = this.top();
    if (card?.step === "armed") this.arm(card.ask);
    if (this.state.at === "off" && this.state.why === "lost") this.retry();
  }

  /** 짝지었다는 것을 보았다 */
  seen(): void {
    if (this.state.at === "open") this.set({ ...this.state, isNew: false });
  }

  // ── 짝짓기 ──

  private async pair(fragment: string, isLate: () => boolean): Promise<void> {
    let qr: PairingQr;
    try {
      qr = readQr(fragment);
    } catch {
      return this.set({ at: "failed", why: "qr" });
    }
    // 잠금이 없는 기기는 붙지 않는다. QR 은 한 번만 쓸 수 있다
    const isReady = await this.deps.passkey.isReady().catch(() => false);
    if (isLate() || !isReady) {
      qr.secret.fill(0);
      if (!isLate()) this.set({ at: "unsupported", why: "lock" });
      return;
    }
    const identity = await makeIdentity();
    if (isLate()) return void qr.secret.fill(0);
    this.set({ at: "pairing", step: "joining", digits: null, isMissed: false });
    const fail = (why: "late" | "other" | "broken") => {
      qr.secret.fill(0);
      this.hangUp();
      this.set({ at: "failed", why });
    };
    this.connection = new Connection(this.deps.dial, qr.room, () => pair(qr, identity), {
      linked: (session) => {
        this.session = session;
        this.after("pair", TIMES.PAIR, () => fail("late"));
        this.set({ at: "pairing", step: "digits", digits: session.digits, isMissed: false });
      },
      said: async (m) => {
        if (m.kind === "enroll") return this.asked(m, identity);
        if (m.kind !== "paired") return;
        this.after("pair", TIMES.SAVE, () => fail("late"));
        return this.save(m.room, identity, () => fail("broken"));
      },
      over: (o) => fail(o.why === "closed" || o.why === "left" ? "broken" : o.why),
    });
  }

  /** PC 에서 숫자를 맞게 쳤다. 기기 잠금은 사람이 누른 자리에서 부른다 */
  private async asked(m: Extract<ToPhone, { kind: "enroll" }>, identity: Identity): Promise<void> {
    const { session } = this;
    if (!session) return;
    const options = await enrollOptions(this.deps.host(), session.conn, m);
    if (session !== this.session) return;
    this.enrolling = { n: m.n, options, identity };
    this.set({ at: "pairing", step: "enroll", digits: null, isMissed: false });
  }

  async enroll(): Promise<void> {
    const { enrolling, connection } = this;
    if (this.state.at !== "pairing" || this.state.step !== "enroll" || !enrolling || !connection) return;
    this.set({ ...this.state, step: "enrolling", isMissed: false });
    const made = await this.ask((signal) => this.deps.passkey.create(enrolling.options, signal));
    if (made === "stopped" || this.enrolling !== enrolling) return;
    if (made === "missed") return this.set({ at: "pairing", step: "enroll", digits: null, isMissed: true });
    this.enrolling = null;
    this.credential = made.got.credential;
    this.set({ at: "pairing", step: "saving", digits: null, isMissed: false });
    await connection.tell({ kind: "enrolled", n: enrolling.n, auth: made.got.auth, client: made.got.client }, () => true);
  }

  /** 다 적은 뒤에야 적었다고 말한다. 그러고는 새 방에서 다시 맺는다 */
  private async save(room: Uint8Array, identity: Identity, fail: () => void): Promise<void> {
    const { connection, credential, session } = this;
    if (!connection || !credential || !session) return fail();
    const paired: Pair = { identity, desk: session.desk, credential, room };
    try {
      await this.deps.store.save(paired);
    } catch {
      if (connection === this.connection) fail();
      return;
    }
    // 그 사이에 끝나서 적었다고 말하지 못했으면 PC 는 이 짝을 적지 않는다. 없는 방을 가리키는 것은 남기지 않는다
    const isSaid = connection === this.connection && await connection.say({ kind: "paired_ok" }).catch(() => false);
    if (!isSaid) void this.deps.store.clear(room).catch(() => undefined);
    if (connection !== this.connection) return;
    if (!isSaid) return fail();
    this.hangUp();
    this.paired = paired;
    this.newUntil = Date.now() + TIMES.NEW_ROOM;
    this.join();
  }

  // ── 다시 잇기 ──

  private join(): void {
    const { paired } = this;
    if (!paired) return;
    this.hangUp();
    if (this.newUntil) this.set({ at: "pairing", step: "saving", digits: null, isMissed: false });
    else if (this.state.at !== "off") this.set({ at: "joining" });
    this.connection = new Connection(this.deps.dial, paired.room, () => resume(paired.room, paired.desk, paired.identity), {
      linked: (session) => {
        this.session = session;
        this.after("word", TIMES.FIRST_WORD, () => this.lost({ why: "late" }));
      },
      said: (m) => this.said(m, paired),
      over: (o) => this.lost(o),
    });
  }

  private lost(over: Over): void {
    const note = this.unsure();
    this.hangUp();
    if (over.why === "other") return this.set({ at: "repair", why: "other" });
    const stay = over.why === "closed" ? STAY_OFF[over.code] : undefined;
    if (stay) this.newUntil = 0;
    if (this.newUntil) {
      if (Date.now() < this.newUntil) return this.after("retry", TIMES.NEW_ROOM_EVERY, () => this.join());
      this.newUntil = 0;
      // PC 가 짝을 적지 못했다. 없는 방을 가리키는 것은 남기지 않는다
      if (over.why === "closed" && over.code === NO_DESK) {
        const room = this.paired?.room;
        this.paired = null;
        this.set({ at: "repair", why: "gone" });
        return void (room && this.deps.store.clear(room).catch(() => undefined));
      }
    }
    const why = stay ?? "lost";
    this.set({ at: "off", why, note });
    if (why === "lost") this.after("retry", Math.min(TIMES.RETRY_MOST, TIMES.RETRY_FIRST * 2 ** this.tries++), () => this.join());
  }

  // ── 맺은 뒤 ──

  private async said(m: ToPhone, paired: Pair): Promise<void> {
    switch (m.kind) {
      case "ready": return this.ready();
      case "locked": return this.locked(m.n, paired);
      case "ask": return this.put(m, paired);
      case "result": return this.result(m);
      case "json": return this.json(m.value);
      // 짝짓기의 말은 라이브러리가 이미 거절했다
      case "enroll":
      case "paired": return;
    }
  }

  private accepted(): void {
    this.stop("word");
    this.tries = 0;
  }

  private ready(): void {
    this.accepted();
    const isNew = this.newUntil > 0;
    this.newUntil = 0;
    const note: Note | null = this.isOwed ? { how: "unsure", title: null, isCommand: false } : this.state.at === "off" ? this.state.note : null;
    this.isOwed = false;
    this.set({
      at: "open", isNew, now: null, talk: null, isRead: false, isStopping: false, card: null, more: 0, unreadable: 0, note,
    });
  }

  /** 대화와 물음을 그 자리에서 모두 놓는다 */
  private async locked(n: Uint8Array, paired: Pair): Promise<void> {
    const { session } = this;
    if (!session) return;
    this.accepted();
    this.newUntil = 0;
    const note = this.unsure() ?? (this.state.at === "off" || this.state.at === "open" ? this.state.note : null);
    this.isOwed ||= note?.how === "unsure";
    this.forget();
    this.set({ at: "locked", step: "sent", isMissed: false });
    const options = await unlockOptions(this.deps.host(), paired.credential, session.conn, n);
    if (session !== this.session) return;
    this.unlocking = { n, options };
    this.set({ at: "locked", step: "ask", isMissed: false });
  }

  async unlock(): Promise<void> {
    const { unlocking, connection, state } = this;
    if (state.at !== "locked" || state.step !== "ask" || !unlocking || !connection) return;
    this.set({ ...state, step: "checking", isMissed: false });
    const answer = await this.ask((signal) => this.deps.passkey.get(unlocking.options, signal));
    if (answer === "stopped" || this.unlocking !== unlocking) return;
    if (answer === "missed") return this.set({ ...state, step: "ask", isMissed: true });
    this.unlocking = null;
    this.set({ ...state, step: "sent", isMissed: false });
    this.after("word", TIMES.FIRST_WORD, () => this.lost({ why: "late" }));
    await connection.tell({ kind: "unlock", n: unlocking.n, answer: answer.got }, () => this.state.at === "locked");
  }

  // ── 물음 ──

  /** 같은 물음이 다시 오면 처음부터 그린다. 하던 확인은 버린다 */
  private async put(ask: Ask, paired: Pair): Promise<void> {
    const { session } = this;
    if (!session) return;
    if (!this.asks.has(ask.id) && this.asks.size >= ASKS_MOST) return this.lost({ why: "broken" });
    const options = await approveOptions(this.deps.host(), paired.credential, session.conn, ask);
    if (session !== this.session) return;
    this.dropCheck(ask.id);
    const shown = readShown(ask);
    this.asks.set(ask.id, { card: shown && { ask, shown, step: "drawing", isMissed: false }, options });
    this.lay({ note: null });
  }

  /** 이 물음이 다 보였다. 먼저 온 것을 다룬 뒤, 보내는 순간에 `isSeen` 을 다시 본다. 알렸으면 참이다 */
  async drawn(ask: Ask, isSeen: () => boolean): Promise<boolean> {
    const card = this.top();
    if (!card || card.ask !== ask || this.telling === ask) return false;
    if (card.step !== "drawing") return true;
    this.telling = ask;
    let isSent = false;
    await this.connection?.tell({ kind: "drawn", id: ask.id, n: ask.n, shown: ask.shown }, () => {
      isSent = this.top()?.ask === ask && isSeen();
      return isSent;
    });
    if (this.telling === ask) this.telling = null;
    const now = this.top();
    if (!isSent || now?.ask !== ask) return isSent;
    this.step(now, "armed");
    this.arm(ask);
    return true;
  }

  private arm(ask: Ask): void {
    if (this.isHidden) return;
    this.after("arm", TIMES.ARM, () => {
      const now = this.top();
      if (now?.ask === ask && now.step === "armed") this.step(now, "open");
    });
  }

  /** `ask` 는 누른 단추가 달린 물음이다. 그사이 다른 것으로 바뀌었으면 아무것도 하지 않는다 */
  async approve(ask: Ask): Promise<void> {
    const card = this.top();
    const options = this.asks.get(ask.id)?.options;
    if (card?.ask !== ask || card.step !== "open" || !options) return;
    this.step(card, "checking");
    const answer = await this.ask((signal) => this.deps.passkey.get(options, signal));
    const now = this.top();
    if (answer === "stopped" || now?.ask !== ask || now.step !== "checking") return;
    if (answer === "missed") return this.step(now, "open", true);
    await this.answer(now, { kind: "approve", id: ask.id, n: ask.n, answer: answer.got });
  }

  async deny(ask: Ask): Promise<void> {
    const card = this.top();
    if (card?.ask === ask && card.step === "open") await this.answer(card, { kind: "deny", id: card.ask.id, n: card.ask.n });
  }

  private async answer(card: Card, m: Extract<ToDesk, { kind: "approve" | "deny" }>): Promise<void> {
    this.step(card, "sent");
    this.after("result", TIMES.RESULT, () => {
      const now = this.top();
      if (now?.ask === card.ask && now.step === "sent") this.step(now, "unsure");
    });
    this.answered = { ask: card.ask, isAllow: m.kind === "approve" };
    await this.connection?.tell(m, () => {
      const now = this.top();
      return now?.ask === card.ask && now.step === "sent";
    });
  }

  private result(m: Extract<ToPhone, { kind: "result" }>): void {
    const at = this.asks.get(m.id);
    const { answered } = this;
    if (!at?.card || !answered || answered.ask !== at.card.ask || !isSame(m.n, answered.ask.n)) return;
    this.stop("result");
    this.answered = null;
    if (!m.taken) return this.step(at.card, "refused");
    this.asks.delete(m.id);
    const { shown } = at.card;
    this.lay({ note: { how: answered.isAllow ? "allowed" : "denied", title: shown.title, isCommand: shown.command !== null } });
  }

  /** 답을 보냈는데 결과를 듣지 못한 채 물음이 사라지면 그렇다고 남긴다 */
  private unsure(): Note | null {
    const card = this.answered && this.asks.get(this.answered.ask.id)?.card;
    return card ? { how: "unsure", title: card.shown.title, isCommand: card.shown.command !== null } : null;
  }

  /**
   * 지금 답할 물음. 그리기·단추·보내기가 모두 이것을 본다. 보이던 물음은 답할 수 있는 동안 자리를 지키고, 없어지면 답할 수 있는 첫 물음이다.
   * 그래서 앞에 쥐고 있던 물음이 답할 것이 되어도 하던 확인과 보낸 답이 끊기지 않는다
   */
  private top(cards = this.cards()): Card | null {
    const shown = this.state.at === "open" ? this.state.card?.ask.id : undefined;
    return cards.find(({ ask }) => ask.id === shown) ?? cards[0] ?? null;
  }

  private cards(asks = this.answerable()): Card[] {
    return asks.flatMap(({ card }) => card ?? []);
  }

  /**
   * PC 에서만 답한다고 들은 물음을 뺀 것. 그런 번호로 물음이 와도 어느 쪽이 맞는지 알 수 없으니, 다음 목록이 맞게 올 때까지 쥐고만 있는다.
   * 그때 폰에서 답할 것이라고 하면 처음부터 그리고, 아니면 버린다
   */
  private answerable(now = this.state.at === "open" ? this.state.now : null): { card: Card | null }[] {
    if (this.state.at !== "open") return [];
    return [...this.asks].filter(([id]) => !now?.deskOnly.some((d) => d.id === id)).map(([, ask]) => ask);
  }

  private step(card: Card, step: Card["step"], isMissed = false): void {
    const at = this.asks.get(card.ask.id);
    if (at?.card?.ask !== card.ask) return;
    at.card = { ...card, step, isMissed };
    this.lay({});
  }

  /** 가진 물음으로 화면을 다시 낸다. 한 번에 하나만 보인다 — 사라진 것의 자리로 다음 단추가 올라오지 않게 */
  private lay(more: Partial<Open>): void {
    if (this.state.at !== "open") return;
    const asks = this.answerable(more.now ?? this.state.now);
    const cards = this.cards(asks);
    this.set({ ...this.state, ...more, card: this.top(cards), more: Math.max(0, cards.length - 1), unreadable: asks.length - cards.length });
  }

  private dropCheck(id: number): void {
    if (this.top()?.ask.id === id) {
      this.check?.stop();
      this.stop("arm");
      this.stop("result");
    }
    if (this.answered?.ask.id === id) this.answered = null;
  }

  // ── 대화 ──

  private json(value: unknown): void {
    if (this.state.at !== "open") return;
    const said = readTalk(value);
    // 모르는 말을 하는 PC 와는 잇지 않는다
    if (!said) return this.lost({ why: "broken" });
    if (said.type === "now") return this.heardNow(said);
    if (said.type === "changed") return said.parts.includes("work") ? this.read() : undefined;
    if (said.session !== this.state.now?.session) return;
    this.reading.isWaiting = false;
    const talk = said.chat && join(this.state.talk, said.chat);
    const isQuiet = !talk || talk.state === "idle" || talk.state === "none";
    // "돌고 있습니다"는 도는 동안에만 맞는 말이다
    const note = isQuiet && this.state.note?.how !== "unsure" ? null : this.state.note;
    this.set({ ...this.state, talk, note, isRead: true, isStopping: this.state.isStopping && !!talk?.canStop });
    if (this.reading.isStale) this.read();
  }

  private heardNow(now: Extract<FromDesk, { type: "now" }>): void {
    if (this.state.at !== "open") return;
    let note = this.state.note;
    for (const id of [...this.asks.keys()].filter((id) => !now.asks.includes(id))) {
      if (this.answered?.ask.id === id) note = this.unsure();
      this.dropCheck(id);
      this.asks.delete(id);
    }
    const isOther = now.session !== this.state.now?.session;
    if (isOther) this.reading = { at: 0, isWaiting: false, isStale: false };
    this.lay({ now, note, ...(isOther ? { talk: null, isRead: now.session === null, isStopping: false } : {}) });
    if (isOther) this.read();
  }

  /** 바뀐 대화를 읽는다. 답을 기다리는 동안 또 바뀌면 그 뒤에 한 번만 더 읽는다 */
  private read(): void {
    if (this.state.at !== "open" || !this.state.now?.session) return;
    const wait = this.reading.at + TIMES.READ_EVERY - Date.now();
    if (this.reading.isWaiting || wait > 0) {
      this.reading.isStale = true;
      if (!this.reading.isWaiting) this.after("read", wait, () => this.read());
      return;
    }
    this.reading = { at: Date.now(), isWaiting: true, isStale: false };
    this.tellDesk({ type: "chat", session: this.state.now.session, since: this.state.talk?.seq ?? 0 });
  }

  stopWork(): void {
    if (this.state.at !== "open" || !this.state.now?.session || !this.state.talk?.canStop || this.state.isStopping) return;
    this.set({ ...this.state, isStopping: true });
    this.tellDesk({ type: "stop", session: this.state.now.session });
  }

  private tellDesk(value: ToDeskTalk): void {
    void this.connection?.tell({ kind: "json", text: JSON.stringify(value) }, () => this.state.at === "open");
  }

  // ── 함께 쓰는 것 ──

  private ask<T>(call: (signal: AbortSignal) => Promise<T>): Promise<Checked<T>> {
    this.check?.stop();
    this.check = new Check();
    return this.check.run(call);
  }

  /** 대화, 물음, 하던 확인을 놓는다 */
  private forget(): void {
    for (const clock of this.clocks.values()) clearTimeout(clock);
    this.clocks.clear();
    this.check?.stop();
    this.check = null;
    this.asks.clear();
    this.answered = null;
    this.telling = null;
    this.unlocking = null;
    this.reading = { at: 0, isWaiting: false, isStale: false };
  }

  private hangUp(): void {
    this.forget();
    this.connection?.close();
    this.connection = null;
    this.session = null;
    this.enrolling = null;
    this.credential = null;
  }

  private after(name: string, ms: number, work: () => void): void {
    this.stop(name);
    this.clocks.set(name, setTimeout(() => {
      this.clocks.delete(name);
      work();
    }, ms));
  }

  private stop(name: string): void {
    clearTimeout(this.clocks.get(name));
    this.clocks.delete(name);
  }

  private set(state: State): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}
