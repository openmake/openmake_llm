/**
 * 연결 하나 — 방에 앉고, PC 와 맺고, 그 뒤의 메시지를 차례대로 주고받는다. 끝나면 다시 쓰지 않는다.
 *
 * 온 것은 하나씩 온 차례대로 한다. 무엇이든 어긋나면 비밀을 모두 버리고 소켓을 닫는다(규격 3.8).
 */
import { type PhoneSession, type PhoneWaiting, RemoteError, type ToDesk, type ToPhone } from "@/lib/remote";
import type { Dial, RelayLine } from "./relay";

/** PC 가 방에 있다는 말을 들을 때까지 */
const SEAT_MS = 15_000;
/** 맺기(규격 3.8) */
const SHAKE_MS = 10_000;

export type Over =
  /** 짝지은 PC 가 아니다. 저절로 다시 잇지 않는다 */
  | { why: "other" }
  | { why: "broken" | "late" }
  /** 중계가 닫았거나, 붙지 못했거나, PC 가 떠났다 */
  | { why: "closed"; code: number };

/** PC 가 방에 없다(중계의 번호) */
export const NO_DESK = 4404;

export class Connection {
  private readonly line: RelayLine;
  private waiting: PhoneWaiting | null = null;
  private deskHello: Uint8Array | null = null;
  private session: PhoneSession | null = null;
  private turn: Promise<void> = Promise.resolve();
  private isOver = false;
  private clock: ReturnType<typeof setTimeout>;

  constructor(
    dial: Dial,
    room: Uint8Array,
    private readonly start: () => Promise<PhoneWaiting>,
    private readonly on: {
      /** 맺었다. PC 가 이 폰을 받아들였는지는 그다음 첫 메시지로 안다 */
      linked(session: PhoneSession): void;
      said(message: ToPhone): void | Promise<void>;
      over(why: Over): void;
    },
  ) {
    this.clock = setTimeout(() => this.end({ why: "late" }), SEAT_MS);
    this.line = dial(room, {
      peer: (isHere) => void this.inTurn(() => this.peer(isHere)),
      frame: (data) => void this.inTurn(() => this.frame(data)),
      closed: (code) => void this.inTurn(async () => this.end({ why: "closed", code })),
    });
  }

  /** 온 것을 다 다룬 뒤에 보낸다. 그때도 보낼 것인지 `isStill` 로 다시 본다 — 그 사이에 잠겼을 수 있다 */
  tell(message: ToDesk, isStill: () => boolean): Promise<void> {
    return this.inTurn(async () => {
      if (isStill()) await this.say(message);
    });
  }

  /** 바로 보낸다. `said` 안에서만 부른다 */
  async say(message: ToDesk): Promise<void> {
    const sealed = await this.session?.tell(message);
    if (sealed && !this.isOver) this.line.send(sealed);
  }

  /** 이쪽에서 그만둔다. `over` 를 부르지 않는다 */
  close(): void {
    this.isOver = true;
    clearTimeout(this.clock);
    this.waiting?.close();
    this.session?.close();
    this.line.close();
  }

  private inTurn(work: () => Promise<void>): Promise<void> {
    this.turn = this.turn.then(async () => {
      if (!this.isOver) await work();
    }).catch((e: unknown) => this.end({ why: e instanceof RemoteError && e.isOtherDesk ? "other" : "broken" }));
    return this.turn;
  }

  /** PC 가 떠나면 이 연결의 비밀은 쓸모가 없다. PC 가 바뀌어 앉았어도 새로 맺는다 */
  private async peer(isHere: boolean): Promise<void> {
    if (!isHere || this.waiting || this.session) return this.end({ why: "closed", code: NO_DESK });
    this.limit(SHAKE_MS);
    const waiting = await this.start();
    if (this.isOver) return waiting.close();
    this.waiting = waiting;
    this.line.send(waiting.hello);
  }

  private async frame(data: Uint8Array): Promise<void> {
    if (this.session) return this.on.said(await this.session.hear(data));
    if (!this.waiting) return this.end({ why: "broken" });
    if (!this.deskHello) {
      this.deskHello = data;
      return;
    }
    const { auth, session } = await this.waiting.finish(this.deskHello, data);
    if (this.isOver) return session.close();
    clearTimeout(this.clock);
    this.session = session;
    this.line.send(auth);
    this.on.linked(session);
  }

  private limit(ms: number): void {
    clearTimeout(this.clock);
    this.clock = setTimeout(() => this.end({ why: "late" }), ms);
  }

  private end(why: Over): void {
    if (this.isOver) return;
    this.close();
    this.on.over(why);
  }
}
