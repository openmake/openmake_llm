/**
 * 맺은 뒤에 오가는 JSON — PC 쪽(openmake_code 의 crates/omk-link/src/talk.rs)과 같은 꼴이다.
 * 두 저장소의 시험이 같은 예시(tests/web/remote-talk/)를 쓴다.
 *
 * 바깥의 꼴이 다르면 읽지 않은 것이고, 부르는 쪽은 연결을 끊는다. 대화의 조각 하나가 모르는 꼴이면 그 조각만 그리지 않고
 * "PC 에서 보세요"(`long`)로 바꾼다 — 짐작해서 그리지 않는다.
 */

export interface Run { s: string; bold?: boolean; code?: boolean }

export type Part =
  | { t: "p" | "quote"; runs: Run[] }
  | { t: "h"; level: number; runs: Run[] }
  | { t: "li"; depth: number; mark: string; runs: Run[] }
  | { t: "code"; lang: string; text: string }
  | { t: "rule" }
  | { t: "table"; align: ("none" | "left" | "center" | "right")[]; head: Run[][]; rows: { cells: Run[][]; whole?: boolean }[] };

export const OPS = ["read", "list", "find", "edit", "make", "delete", "cmd", "server", "check", "agent", "todo", "skill", "mcp", "other"] as const;
export const TOOL_STATES = ["running", "done", "failed", "denied", "stopped", "unknown"] as const;
export const HELD = ["stopped", "failed", "cut", "unknown"] as const;
export const UNDONE = ["done", "removed", "skipped"] as const;
export const COUNTED = ["lines", "places", "items"] as const;

/** PC 가 하는 말과, 제 칸에 보일 것 */
interface Told { text: string; given?: { from?: string; text: string }[] }

export type Block =
  | { kind: "question"; id: number; text: string; filled?: string; skill?: string }
  /** `open` 이면 차례가 도는 중이라 글이 없다. `held` 면 그 글은 PC 에서만 본다 */
  | { kind: "answer"; id: number; open: boolean; parts: Part[]; held?: (typeof HELD)[number] }
  | {
      kind: "tool"; id: number; depth: number; name: string; shown: string; result: string | null;
      count?: { of: (typeof COUNTED)[number]; n: number };
      state: (typeof TOOL_STATES)[number]; op: (typeof OPS)[number];
      mcp?: { server: string; tool: string }; ms?: number; code?: number;
      change?: { path: string; added: number; removed: number };
    }
  | { kind: "changed"; id: number; files: { path: string; added: number; removed: number; new: boolean; deleted: boolean }[]; commands: boolean }
  | {
      kind: "undone"; id: number; redo: boolean; text: string | null;
      files: { path: string; state: (typeof UNDONE)[number]; why?: string; kept?: string[] }[];
    }
  | ({ kind: "note" | "error"; id: number; depth: number } & Told)
  /** 너무 크거나 모르는 꼴이라 번호만 있다 */
  | { kind: "long"; id: number };

const STATES = ["none", "opening", "idle", "running", "asking", "stopping"] as const;

export interface Talk {
  seq: number;
  from: number;
  state: (typeof STATES)[number];
  /** 폴더의 끝 이름 */
  title: string | null;
  blocks: Block[];
  changedFiles: number;
  canStop: boolean;
}

export type FromDesk =
  | {
      type: "now"; session: string | null;
      /** 살아 있는 물음. 여기 없는 것은 끝났다 */
      asks: number[];
      /** PC 에서만 답하는 물음 */
      deskOnly: { id: number; title: string }[];
      /** 글을 가리지 못해 수만 알린 것 */
      untold: number;
    }
  | { type: "changed"; parts: string[] }
  /** 열려 있지 않은 대화면 `chat` 이 null 이다 */
  | { type: "chat"; session: string; chat: Talk | null };

export type ToDeskTalk =
  /** `since` 는 앞서 받은 `seq`, 처음이면 0 */
  | { type: "chat"; session: string; since: number }
  | { type: "stop"; session: string };

type Is = (x: unknown) => boolean;
const str: Is = (x) => typeof x === "string";
const bool: Is = (x) => typeof x === "boolean";
const num: Is = (x) => typeof x === "number";
const or = (is: Is, rest: unknown): Is => (x) => x === rest || is(x);
const many = (is: Is): Is => (x) => Array.isArray(x) && x.every(is);
const one = (all: readonly string[]): Is => (x) => all.includes(x as string);
/** 적은 칸이 모두 맞는 객체. 모르는 칸은 보지 않는다 */
const shape = (fields: Record<string, Is>): Is => (x) =>
  typeof x === "object" && x !== null && !Array.isArray(x)
  && Object.entries(fields).every(([name, is]) => is((x as Record<string, unknown>)[name]));
const maybe = (is: Is): Is => or(is, undefined);

const runs = many(shape({ s: str, bold: maybe(bool), code: maybe(bool) }));
const PARTS: Record<string, Is> = {
  p: shape({ runs }), quote: shape({ runs }), h: shape({ level: num, runs }), li: shape({ depth: num, mark: str, runs }),
  code: shape({ lang: str, text: str }), rule: () => true,
  table: shape({
    align: many(one(["none", "left", "center", "right"])), head: many(runs), rows: many(shape({ cells: many(runs), whole: maybe(bool) })),
  }),
};
const told = { text: str, given: maybe(many(shape({ from: maybe(str), text: str }))), depth: num };
const BLOCKS: Record<string, Is> = {
  question: shape({ text: str, filled: maybe(str), skill: maybe(str) }),
  answer: shape({
    open: bool, held: maybe(one(HELD)),
    parts: many((x) => shape({ t: str })(x) && !!own(PARTS, (x as Part).t)?.(x)),
  }),
  tool: shape({
    depth: num, name: str, shown: str, result: or(str, null), state: one(TOOL_STATES), op: one(OPS),
    count: maybe(shape({ of: one(COUNTED), n: num })), mcp: maybe(shape({ server: str, tool: str })), ms: maybe(num), code: maybe(num),
    change: maybe(shape({ path: str, added: num, removed: num })),
  }),
  changed: shape({ commands: bool, files: many(shape({ path: str, added: num, removed: num, new: bool, deleted: bool })) }),
  undone: shape({
    redo: bool, text: or(str, null),
    files: many(shape({ path: str, state: one(UNDONE), why: maybe(str), kept: maybe(many(str)) })),
  }),
  note: shape(told), error: shape(told), long: () => true,
};
function own<T>(from: Record<string, T>, name: string): T | undefined {
  return Object.hasOwn(from, name) ? from[name] : undefined;
}

const isTalk = shape({
  seq: num, from: num, state: one(STATES), title: or(str, null), blocks: many(shape({ kind: str, id: num })), changedFiles: num, canStop: bool,
});
const MESSAGES: Record<string, Is> = {
  now: shape({ session: or(str, null), asks: many(num), deskOnly: many(shape({ id: num, title: str })), untold: num }),
  changed: shape({ parts: many(str) }),
  chat: shape({ session: str, chat: or(isTalk, null) }),
};

/** PC 의 JSON 하나. 모르는 종류이거나 칸이 다르면 null */
export function readTalk(value: unknown): FromDesk | null {
  if (!shape({ type: str })(value)) return null;
  const said = value as FromDesk;
  if (!own(MESSAGES, said.type)?.(said)) return null;
  // 물음의 번호는 두 목록을 통틀어 하나뿐이다 — 겹치면 폰에서 답할 것인지 PC 에서만 답할 것인지 알 수 없다
  if (said.type === "now") {
    const ids = [...said.asks, ...said.deskOnly.map((d) => d.id)];
    if (new Set(ids).size < ids.length) return null;
  }
  if (said.type !== "chat" || !said.chat) return said;
  const blocks = said.chat.blocks.map((b): Block => (own(BLOCKS, b.kind)?.(b) ? b : { kind: "long", id: b.id }));
  return { ...said, chat: { ...said.chat, blocks } };
}

/** 쥐고 있는 대화의 상한. 넘으면 오래된 조각부터 놓는다 */
export const KEEP = { BLOCKS: 2_000, CHARS: 4_000_000 } as const;
/** 조각은 바뀌지 않으므로 글자 수는 한 번만 센다 */
const sizes = new WeakMap<Block, number>();
function sizeOf(block: Block): number {
  const size = sizes.get(block) ?? JSON.stringify(block).length;
  sizes.set(block, size);
  return size;
}

/** 쥐고 있는 대화. `cut` 은 놓은 조각 가운데 마지막 것의 번호 */
export type Kept = Talk & { readonly cut: number | null };

/** 가진 대화에 받은 것을 잇는다. 번호가 `from` 이상인 것은 새것으로 바뀐다 */
export function join(have: Kept | null, got: Talk): Kept {
  const all = [...(have?.blocks ?? []).filter((b) => b.id < got.from), ...got.blocks];
  let first = all.length;
  let chars = 0;
  while (first > 0 && all.length - first < KEEP.BLOCKS) {
    chars += sizeOf(all[first - 1]);
    if (chars > KEEP.CHARS) break;
    first--;
  }
  const before = have?.cut ?? null;
  const cut = first > 0 ? all[first - 1].id : before !== null && before < got.from ? before : null;
  return { ...got, blocks: all.slice(first), cut };
}
