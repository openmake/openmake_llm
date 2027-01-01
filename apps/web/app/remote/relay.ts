/**
 * 중계 소켓 — 방에 앉고, 묶음을 나르고, 상대가 있는지와 닫힌 번호를 알린다(규격 6.1). 묶음의 속은 보지 않는다.
 *
 * 방의 값은 주소가 아니라 첫 묶음으로 보낸다. 이 소켓은 로그인과 상관이 없다 — 브라우저가 같은 출처의 쿠키를 붙이는 것은
 * 막을 수 없지만, 중계는 폰의 쿠키를 읽지 않는다.
 */
import { FRAME_MAX } from "@/lib/remote";

const PATH = "/api/remote/ws";
const HEAD = 6;
const JOIN = 0x80;
const PEER = 0x81;
/** 끊는 까닭은 상대에게 말하지 않는다(규격 3.8) */
const CLOSE = 4000;

export interface RelayLine {
  send(frame: Uint8Array): void;
  /** 그 뒤로는 아무것도 알리지 않는다 */
  close(): void;
}

export interface RelayEvents {
  peer(isHere: boolean): void;
  frame(data: Uint8Array): void;
  /** 이쪽에서 `close` 하지 않았는데 닫혔다. 붙지도 못했으면 1006 */
  closed(code: number): void;
}

export type Dial = (room: Uint8Array, on: RelayEvents) => RelayLine;

export const dial: Dial = (room, on) => {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${scheme}://${location.host}${PATH}`);
  ws.binaryType = "arraybuffer";
  const join = new Uint8Array([1, JOIN, 0, 0, 0, room.length, ...room]);
  let isOver = false;
  const end = (code: number) => {
    if (isOver) return;
    isOver = true;
    on.closed(code);
  };

  ws.onopen = () => ws.send(join);
  ws.onclose = (e) => end(e.code);
  ws.onmessage = (e: MessageEvent<unknown>) => {
    if (isOver) return;
    const data = e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : null;
    const isFrame = data !== null && data.length >= HEAD && data.length <= FRAME_MAX && data[0] === 1;
    if (isFrame && data[1] !== PEER) return on.frame(data);
    if (isFrame && data.length === HEAD + 1 && data[HEAD] <= 1) return on.peer(data[HEAD] === 1);
    ws.close(CLOSE, "");
    end(CLOSE);
  };

  return {
    send: (frame) => {
      if (!isOver && ws.readyState === ws.OPEN) ws.send(frame as Uint8Array<ArrayBuffer>);
    },
    close: () => {
      isOver = true;
      ws.close(CLOSE, "");
    },
  };
};
