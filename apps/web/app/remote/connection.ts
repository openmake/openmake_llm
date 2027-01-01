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

/** 아직 다루지 못한 묶음의 바이트. 묶음마다 `COST` 를 더해 센다. 중계가 10초에 나르는 만큼이다 */
const QUEUE_MAX = 8 * 1024 * 1024;
const COST = 1_024;

export type Over =
  /** 짝지은 PC 가 아니다. 저절로 다시 잇지 않는다 */
  | { why: "other" }
  | { why: "broken" | "late" }
  /** PC 가 자리를 떴거나 바뀌었다. 감싼 것을 보내지 않기로 해도 이것이다. 방이 없다는 말은 아니다 */
  | { why: "left" }
  /** 중계가 닫았거나 붙지 못했다 */
  | { why: "closed"; code: number };

/** 그런 방이 없다(중계의 번호) */
export const NO_DESK = 4404;

export class Connection {
  private readonly line: RelayLine;
  private waiting: PhoneWaiting | null = null;
  private deskHello: Uint8Array | null = null;
  private session: PhoneSession | null = null;
  private turn: Promise<void> = Promise.resolve();
  private isOver = false;
  private queued = 0;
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
      peer: (isHere) => this.arrived(0, () => this.peer(isHere)),
      frame: (data) => this.arrived(data.length, () => this.frame(data)),
      closed: (code) => void this.inTurn(async () => this.end({ why: "closed", code })),
    });
  }

  /**
   * 온 것을 다 다룬 뒤에 보낸다. 그때도 보낼 것인지 `isStill` 로 다시 본다 — 그 사이에 잠겼을 수 있다.
   * 감싼 뒤 내보내기 바로 앞에서도 본다. 감싸며 번호를 이미 썼으므로, 그때 보내지 않으면 이 연결은 더 쓸 수 없다.
   */
  tell(message: ToDesk, isStill: () => boolean): Promise<void> {
    return this.inTurn(async () => {
      if (isStill()) await this.say(message, isStill);
    });
  }

  /** 바로 보낸다. `said` 안에서만 부른다. 내보냈으면 참이다 */
  async say(message: ToDesk, isStill = () => true): Promise<boolean> {
    const sealed = await this.session?.tell(message);
    if (!sealed || this.isOver) return false;
    if (!isStill()) {
      this.end({ why: "left" });
      return false;
    }
    this.line.send(sealed);
    return true;
  }

  /** 이쪽에서 그만둔다. `over` 를 부르지 않는다 */
  close(): void {
    this.isOver = true;
    clearTimeout(this.clock);
    this.waiting?.close();
    this.session?.close();
    this.line.close();
  }

  /** 온 것을 줄에 세운다. 다루는 것보다 빨리 쌓여 상한을 넘으면 끝낸다 */
  private arrived(size: number, work: () => Promise<void>): void {
    this.queued += size + COST;
    if (this.queued > QUEUE_MAX) return this.end({ why: "broken" });
    void this.inTurn(work).finally(() => { this.queued -= size + COST; });
  }

  private inTurn(work: () => Promise<void>): Promise<void> {
    this.turn = this.turn.then(async () => {
      if (!this.isOver) await work();
    }).catch((e: unknown) => this.end({ why: e instanceof RemoteError && e.isOtherDesk ? "other" : "broken" }));
    return this.turn;
  }

  /** PC 가 떠나면 이 연결의 비밀은 쓸모가 없다. PC 가 바뀌어 앉았어도 새로 맺는다 */
  private async peer(isHere: boolean): Promise<void> {
    if (!isHere || this.waiting || this.session) return this.end({ why: "left" });
    this.limit(SHAKE_MS);
    const waiting = await this.start();
    if (this.isOver) return waiting.close();
    this.waiting = waiting;
    this.line.send(waiting.hello);
  }

  private async frame(data: Uint8Array): Promise<void> {
    if (this.session) {
      const said = await this.session.hear(data);
      return this.isOver ? undefined : this.on.said(said);
    }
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
