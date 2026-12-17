/**
 * 넘겨받은 브라우저의 입력 줄 — 키·클릭·스크롤을 한 줄로 세워 앞 요청이 끝난 뒤 다음을 보낸다.
 * 키마다 POST 를 동시에 보내면 서버에 닿는 순서가 바뀔 수 있다(빠르게 친 "ab" 가 "ba" 로).
 *
 * - 기다리는 동안 이어 들어온 입력은 줄 끝의 것과 합칠 수 있으면 합친다(merge — 보내는 중인 것과는 합치지 않는다).
 * - 실패·409 가 나면 줄에 남은 입력을 버린다(앞 입력이 안 들어갔는데 뒤 입력만 들어가면 엉뚱한 곳에 친다).
 * - `drop()` — 세대가 바뀌었거나 창이 닫혔다. 남은 입력을 버리고, 보내는 중이던 요청의 결과는 무시한다.
 * - `flush()` — 지금 줄에 있는(보내는 중 포함) 입력이 모두 끝날 때까지 기다린다. 돌려주기 전에 부른다
 *   (마지막에 친 글자가 빠지지 않게). 기다리는 동안 실패해 입력이 버려졌으면 그 결과를 돌려준다.
 * 순수 클래스(React 없음) — 화면은 components/agent-tasks/browser-takeover-screen.
 */

export type InputSendResult = { kind: "ok" } | { kind: "failed"; message: string } | { kind: "conflict" };
export type InputFlushResult = InputSendResult["kind"] | "dropped";

export class SerialInputQueue<T> {
  private items: T[] = [];
  private running = false;
  /** drop() 마다 오른다 — 보내는 중이던 요청이 돌아왔을 때 이미 버린 줄인지 가린다 */
  private generation = 0;
  private waiters: Array<(result: InputFlushResult) => void> = [];

  constructor(
    private readonly send: (item: T) => Promise<InputSendResult>,
    /** 줄 끝 입력과 새 입력을 하나로 — 합칠 수 없으면 null */
    private readonly merge: (last: T, next: T) => T | null,
    /** 지금 세대의 줄이 멈췄다 — 다 보냈거나(ok) 실패·409 로 남은 것을 버렸다(dropped = 버린 입력 수) */
    private readonly onSettled: (result: InputSendResult, dropped: number) => void,
  ) {}

  get pending(): number {
    return this.items.length + (this.running ? 1 : 0);
  }

  push(item: T): void {
    const last = this.items.length > 0 ? this.items[this.items.length - 1] : undefined;
    const merged = last === undefined ? null : this.merge(last, item);
    if (merged !== null) this.items[this.items.length - 1] = merged;
    else this.items.push(item);
    void this.pump();
  }

  drop(): void {
    this.generation += 1;
    this.items = [];
    this.resolveWaiters("dropped");
  }

  flush(): Promise<InputFlushResult> {
    if (this.pending === 0) return Promise.resolve("ok");
    return new Promise((resolve) => { this.waiters.push(resolve); });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.items.length > 0) {
        const generation = this.generation;
        const item = this.items.shift() as T;
        let result: InputSendResult;
        try {
          result = await this.send(item);
        } catch {
          // send 는 실패를 결과로 돌려줘야 한다 — 그래도 던지면 사유를 모르는 실패(문구는 화면이 정한다)
          result = { kind: "failed", message: "" };
        }
        // 기다리는 동안 버린 줄이다 — 결과를 무시하고, 그 뒤에 새로 들어온 입력이 있으면 이어서 보낸다
        if (generation !== this.generation) continue;
        if (result.kind !== "ok") {
          const dropped = this.items.length;
          this.items = [];
          this.running = false;
          this.onSettled(result, dropped);
          this.resolveWaiters(result.kind);
          return;
        }
      }
      this.running = false;
      this.onSettled({ kind: "ok" }, 0);
      this.resolveWaiters("ok");
    } finally {
      this.running = false;
    }
  }

  private resolveWaiters(result: InputFlushResult): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve(result);
  }
}
