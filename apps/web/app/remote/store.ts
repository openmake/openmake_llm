/**
 * 짝지은 것의 보관(규격 2.5) — 이 출처의 IndexedDB. 신원의 비밀 열쇠는 꺼낼 수 없는 `CryptoKey` 그대로 넣는다.
 * 브라우저가 지울 수 있다(규격 9.2). 없으면 짝을 다시 지어야 한다.
 */
import type { Identity } from "@/lib/remote";
import { isSame } from "./same";

export interface Pair {
  readonly identity: Identity;
  /** PC 의 신원 공개 키 */
  readonly desk: Uint8Array;
  /** 패스키의 자격 ID */
  readonly credential: Uint8Array;
  /** 이어 쓸 방 */
  readonly room: Uint8Array;
}

export interface Store {
  load(): Promise<Pair | null>;
  /** 디스크에 다 적힌 뒤에 끝난다 */
  save(pair: Pair): Promise<void>;
  /** 이 방의 짝이면 지운다. 그 뒤에 적은 다른 짝은 그대로 둔다 */
  clear(room: Uint8Array): Promise<void>;
}

const DB = "omk-remote";
const TABLE = "pair";
const KEY = "now";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const asked = indexedDB.open(DB, 1);
    asked.onupgradeneeded = () => asked.result.createObjectStore(TABLE);
    asked.onsuccess = () => resolve(asked.result);
    asked.onerror = () => reject(asked.error);
    asked.onblocked = () => reject(new Error("막힘"));
  });
}

async function run<T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const all = db.transaction(TABLE, mode);
      const asked = work(all.objectStore(TABLE));
      all.oncomplete = () => resolve(asked.result);
      all.onabort = () => reject(all.error);
    });
  } finally {
    db.close();
  }
}

const isBytes = (x: unknown, size?: number): boolean => x instanceof Uint8Array && (size === undefined || x.length === size);

/** 적어 둔 것이 온전한가. 아니면 없는 것과 같다 */
function isPair(x: Pair | undefined): x is Pair {
  return !!x && !!x.identity?.secret && isBytes(x.identity.publicKey, 65) && isBytes(x.desk, 65)
    && isBytes(x.credential) && isBytes(x.room, 16);
}

export const store: Store = {
  load: async () => {
    const got = await run<Pair | undefined>("readonly", (table) => table.get(KEY));
    return isPair(got) ? got : null;
  },
  save: async (pair) => {
    await run("readwrite", (table) => table.put(pair, KEY));
  },
  clear: async (room) => {
    await run<Pair | undefined>("readwrite", (table) => {
      const asked = table.get(KEY);
      asked.onsuccess = () => {
        if (isPair(asked.result) && isSame(asked.result.room, room)) table.delete(KEY);
      };
      return asked;
    });
  },
};
